/**
 * What a context can be asked about, flattened for the tables that read it.
 *
 * A context whose credentials faws can present itself (a bearer token or a
 * client certificate) is read in process through `nativeReads.ts`, which
 * saves a process spawn and a CLI start per list. Every other context, the
 * ones that run an exec plugin or an auth provider, is read with
 * `kubectl get ... -o json` (or `oc`), so a context is only ever listed by
 * something that supports exactly how it authenticates. Both paths produce
 * the same raw JSON and the same errors.
 *
 * The flattening happens here rather than in the components, matching `s3.ts`
 * and `ExecInstanceTarget`: a pod's readiness lives in three places at once -
 * the phase, the container statuses, and whether a status belongs to an init
 * container - and two screens deriving "can I press Shell" separately would
 * eventually derive it differently.
 */
import type {
  KubeContainerInfo,
  KubeContextInfo,
  KubeDiagnostics,
  KubeNamespaceInfo,
  KubeNamespaces,
  KubePodInfo,
} from "@faws/contracts";

import type { ClusterVersion } from "./api/openshift.gen.ts";
import { resolveKubeBinary } from "./binaries.ts";
import { KubeCliError, runKubeJson } from "./cli.ts";
import { ExecSessionError, isExecSessionError } from "@faws/kit/server";
import { KubeUnauthorizedError } from "./errors.ts";
import { kubeScopeFlags } from "./exec/argv.ts";
import { isUnauthorizedOutput, translateKubeError } from "./exec/translate.ts";
import { assertKnownContext, listKubeContexts, pinnedKubeconfig } from "./kubeconfig.ts";
import { type NativeList, type NativeReader, nativeReaderFor } from "./nativeReads.ts";

export interface KubeScope {
  readonly context: string;
  readonly namespace: string;
}

/** What this cluster has, so the UI can hide what it does not. */
export type KubeCapabilities = Pick<
  KubeDiagnostics,
  "openShift" | "kubeVirt" | "builds" | "imageStreams" | "kubernetesVersion" | "openShiftVersion"
>;

export const NO_CAPABILITIES: KubeCapabilities = {
  openShift: false,
  kubeVirt: false,
  builds: false,
  imageStreams: false,
  kubernetesVersion: null,
  openShiftVersion: null,
};

/**
 * The reading tool, and the flags that aim it.
 *
 * `kubectl` is preferred over `oc` even on OpenShift, since `oc get` is
 * `kubectl get` with extra subcommands - and falling back to `oc` means a
 * machine with only the OpenShift CLI installed still gets every list.
 */
function reader(): { file: string; kubeconfig: string | null } {
  const kubectl = resolveKubeBinary("kubectl");
  const oc = resolveKubeBinary("oc");
  const found = kubectl.path ?? oc.path;
  if (!found) {
    throw new ExecSessionError(
      "KubeBinaryMissing",
      kubectl.problem ?? "Neither kubectl nor oc was found on this machine.",
    );
  }
  return { file: found, kubeconfig: pinnedKubeconfig() };
}

/**
 * Every read goes through here, so a context name is checked against our own
 * kubeconfig before it becomes a flag - the same guarantee the driver gets, for
 * the same reason.
 */
export async function args(
  context: string,
  namespace: string | null,
  signal: AbortSignal | undefined,
): Promise<ReadScope> {
  const { file, kubeconfig } = reader();
  const target = await assertKnownContext(context, signal ? { signal } : {});
  return {
    file,
    prefix: kubeScopeFlags({ kubeconfig, context, namespace }),
    target,
    native: nativeReaderFor(target),
    ...(signal ? { signal } : {}),
  };
}

export interface ReadScope {
  readonly file: string;
  readonly prefix: string[];
  readonly target: KubeContextInfo;
  /** Set when the context's credentials can be presented in process; the CLI reads otherwise. */
  readonly native: NativeReader | null;
  readonly signal?: AbortSignal;
}

/** One list, in process when the context allows it and through the CLI otherwise. */
export async function read<T>(
  scope: ReadScope,
  native: NativeList,
  argv: readonly string[],
): Promise<T> {
  if (scope.native) return (await scope.native.list(native, scope.signal)) as T;
  return get<T>(scope.target, scope.file, [...scope.prefix, ...argv], scope.signal);
}

export interface ListOf<T> {
  readonly items?: ReadonlyArray<T>;
}

interface RawNamespace {
  readonly metadata?: { readonly name?: string; readonly creationTimestamp?: string };
  readonly status?: { readonly phase?: string };
}

export async function listNamespaces(
  context: string,
  options: { signal?: AbortSignal } = {},
): Promise<KubeNamespaces> {
  const scope = await args(context, null, options.signal);
  try {
    const list = await read<ListOf<RawNamespace>>(scope, { kind: "namespaces" }, [
      "get",
      "namespaces",
      "--output=json",
    ]);
    return { namespaces: toNamespaces(list), source: "namespaces" };
  } catch (err) {
    if (!isExecSessionError(err) || err.code !== "KubeForbidden") throw err;
  }

  // Listing namespaces takes a grant across all of them. OpenShift answers the
  // same question per person: its projects are the ones this login may enter.
  try {
    const projects = await read<ListOf<RawNamespace>>(
      scope,
      { kind: "customCluster", group: "project.openshift.io", version: "v1", plural: "projects" },
      ["get", "projects.project.openshift.io", "--output=json"],
    );
    return { namespaces: toNamespaces(projects), source: "projects" };
  } catch {
    // Not OpenShift, or refused as well.
  }

  // `oc project` leaves a context behind for every project it has visited.
  const contexts = await listKubeContexts(options.signal ? { signal: options.signal } : {});
  const names = new Set(
    contexts
      .filter(
        (entry) =>
          entry.clusterName === scope.target.clusterName &&
          entry.userName === scope.target.userName,
      )
      .flatMap((entry) => entry.namespace ?? []),
  );
  return {
    namespaces: [...names].toSorted().map((name) => ({ name, phase: null, createdAt: null })),
    source: "kubeconfig",
  };
}

function toNamespaces(list: ListOf<RawNamespace>): KubeNamespaceInfo[] {
  return (list.items ?? [])
    .filter((item) => typeof item.metadata?.name === "string")
    .map<KubeNamespaceInfo>((item) => ({
      name: item.metadata?.name ?? "",
      phase: item.status?.phase ?? "Unknown",
      createdAt: item.metadata?.creationTimestamp ?? null,
    }));
}

interface RawContainerStatus {
  readonly name?: string;
  readonly image?: string;
  readonly ready?: boolean;
  readonly restartCount?: number;
  readonly state?: Readonly<Record<string, { readonly reason?: string } | undefined>>;
}

interface RawPod {
  readonly metadata?: {
    readonly name?: string;
    readonly namespace?: string;
    readonly creationTimestamp?: string;
  };
  readonly spec?: {
    readonly nodeName?: string;
    readonly containers?: ReadonlyArray<{ readonly name?: string }>;
  };
  readonly status?: {
    readonly phase?: string;
    readonly podIP?: string;
    readonly containerStatuses?: ReadonlyArray<RawContainerStatus>;
    readonly initContainerStatuses?: ReadonlyArray<RawContainerStatus>;
  };
}

export async function listPods(
  scope: KubeScope,
  options: { signal?: AbortSignal } = {},
): Promise<readonly KubePodInfo[]> {
  const reading = await args(scope.context, scope.namespace, options.signal);
  const list = await read<ListOf<RawPod>>(reading, { kind: "pods", namespace: scope.namespace }, [
    "get",
    "pods",
    "--output=json",
  ]);
  return (list.items ?? [])
    .filter((item) => typeof item.metadata?.name === "string")
    .map((item) => toPod(item, scope.namespace));
}

function toPod(raw: RawPod, fallbackNamespace: string): KubePodInfo {
  const containers = [
    ...(raw.status?.initContainerStatuses ?? []).map((status) => toContainer(status, true)),
    ...(raw.status?.containerStatuses ?? []).map((status) => toContainer(status, false)),
  ];
  const app = containers.filter((container) => !container.init);
  const phase = raw.status?.phase ?? "Unknown";

  return {
    name: raw.metadata?.name ?? "",
    namespace: raw.metadata?.namespace ?? fallbackNamespace,
    phase,
    readyContainers: app.filter((container) => container.ready).length,
    // From the spec rather than from the statuses: a container that has not
    // been scheduled yet has no status at all, and "1/1" on a pod that is
    // really 1 of 3 is the one number here nobody would check twice.
    totalContainers: raw.spec?.containers?.length ?? app.length,
    restarts: app.reduce((total, container) => total + container.restarts, 0),
    nodeName: raw.spec?.nodeName ?? null,
    podIp: raw.status?.podIP ?? null,
    createdAt: raw.metadata?.creationTimestamp ?? null,
    containers,
    // Nothing can be exec'd into an init container, so a pod whose only ready
    // container is an init one still has no shell in it.
    execReady: phase === "Running" && app.some((container) => container.ready),
  };
}

function toContainer(raw: RawContainerStatus, init: boolean): KubeContainerInfo {
  const state = Object.keys(raw.state ?? {})[0] ?? "unknown";
  return {
    name: raw.name ?? "",
    image: raw.image ?? "",
    ready: raw.ready ?? false,
    restarts: raw.restartCount ?? 0,
    state,
    // `CrashLoopBackOff` and `ImagePullBackOff` are the two that explain an
    // absent shell, and both arrive as the reason of whichever state is set.
    reason: raw.state?.[state]?.reason ?? null,
    init,
  };
}

/**
 * Whether this is OpenShift, and whether KubeVirt is installed.
 *
 * Asked of the API server rather than guessed from the context name, because
 * both answers change what the UI offers rather than how it looks: `oc rsh` is
 * only worth naming where `oc` has something to talk to, and a Virtual machines
 * section on a cluster with no KubeVirt is a page that can only ever be empty.
 *
 * A cluster that cannot be reached answers "neither", which is the same shape
 * as a cluster that has neither: this is the question of what to show, not of
 * why a list is empty, and the list itself reports its own failure.
 */
export async function probeCapabilities(
  context: string,
  options: { signal?: AbortSignal } = {},
): Promise<KubeCapabilities> {
  try {
    const scope = await args(context, null, options.signal);
    const [groups, kubernetesVersion] = await Promise.all([
      apiGroups(scope),
      serverVersion(scope).catch(() => null),
    ]);
    const openShift = [...groups].some((group) => group.endsWith(".openshift.io"));
    return {
      openShift,
      kubeVirt: groups.has("kubevirt.io"),
      builds: groups.has("build.openshift.io"),
      imageStreams: groups.has("image.openshift.io"),
      kubernetesVersion,
      openShiftVersion: openShift ? await openShiftVersion(scope, kubernetesVersion) : null,
    };
  } catch {
    return NO_CAPABILITIES;
  }
}

async function apiGroups(scope: ReadScope): Promise<ReadonlySet<string>> {
  if (scope.native) return new Set(await scope.native.apiGroups(scope.signal));
  // Every login may read the group list. `api-resources` asks each group in turn
  // and fails outright when one of them is down.
  const list = await runKubeJson<{ groups?: ReadonlyArray<{ name?: string }> }>(
    scope.file,
    [...scope.prefix, "get", "--raw", "/apis"],
    scope.signal ? { signal: scope.signal } : {},
  );
  return new Set((list.groups ?? []).flatMap((group) => group.name ?? []));
}

async function serverVersion(scope: ReadScope): Promise<string | null> {
  const raw = scope.native
    ? await scope.native.version(scope.signal)
    : (
        await runKubeJson<{ gitVersion?: string }>(
          scope.file,
          [...scope.prefix, "get", "--raw", "/version"],
          scope.signal ? { signal: scope.signal } : {},
        )
      ).gitVersion;
  return /\d+\.\d+\.\d+/.exec(raw ?? "")?.[0] ?? null;
}

/**
 * The OpenShift release. An ordinary login may not read `ClusterVersion`, so
 * the Kubernetes version stands in: every 4.x release carries Kubernetes
 * 1.(x+13).
 */
async function openShiftVersion(
  scope: ReadScope,
  kubernetesVersion: string | null,
): Promise<string | null> {
  try {
    const list = await read<ListOf<ClusterVersion>>(
      scope,
      {
        kind: "customCluster",
        group: "config.openshift.io",
        version: "v1",
        plural: "clusterversions",
      },
      ["get", "clusterversions.config.openshift.io", "--output=json"],
    );
    const status = list.items?.[0]?.status;
    // The last completed update is what runs; `desired` may still be on its way.
    const completed = status?.history?.find((entry) => entry.state === "Completed")?.version;
    const version = completed ?? status?.desired?.version;
    if (version) return version;
  } catch {
    // Not allowed to read it; fall through.
  }
  return openShiftVersionFrom(kubernetesVersion);
}

export function openShiftVersionFrom(kubernetesVersion: string | null): string | null {
  const minor = Number(/^1\.(\d+)\./.exec(kubernetesVersion ?? "")?.[1] ?? Number.NaN) - 13;
  return minor >= 1 ? `4.${minor}` : null;
}

/** One read, with a Kubernetes failure turned into a coded one. */
async function get<T>(
  target: KubeContextInfo,
  file: string,
  argv: readonly string[],
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await runKubeJson<T>(file, argv, signal ? { signal } : {});
  } catch (err) {
    throw readFailure(err, target);
  }
}

/** An expired login becomes a `KubeUnauthorizedError` naming the context, so the page can offer to log in again. */
export function readFailure(err: unknown, target: KubeContextInfo): Error {
  if (err instanceof KubeCliError && isUnauthorizedOutput(err.stderr)) {
    return new KubeUnauthorizedError({
      context: target.name,
      server: target.server,
      user: target.userName,
    });
  }
  const translated = translateKubeError(err);
  // The general wording is about opening a shell; a refused list says it better itself.
  if (translated.code === "KubeForbidden" && err instanceof KubeCliError) {
    return new ExecSessionError("KubeForbidden", err.message);
  }
  return translated;
}
