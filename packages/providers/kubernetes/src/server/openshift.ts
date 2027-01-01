/**
 * OpenShift builds, build configs and image streams.
 *
 * These API groups are `v1` on every OpenShift 4 and their shapes barely move
 * between releases (`api/openshift.gen.ts` says where they do), so one reader
 * serves them all. What does differ is whether a cluster has them: builds and
 * the image registry can be left out of an install, which is asked of the
 * server in `probeCapabilities` rather than read off a version number.
 */
import type {
  KubeBuildConfigInfo,
  KubeBuildInfo,
  KubeImageStreamInfo,
  KubeImageStreamTagInfo,
} from "@faws/contracts";
import { assertMutable } from "@faws/kit/guard";

import type {
  Build,
  BuildConfig,
  BuildRequest,
  BuildSource,
  BuildStrategy,
  ImageStream,
  ObjectReference,
} from "./api/openshift.gen.ts";
import { apiPath, kubeRequest } from "./request.ts";
import { args, type KubeScope, type ListOf, read } from "./resources.ts";

const BUILD_API = "build.openshift.io/v1";
const FINISHED = new Set(["Complete", "Failed", "Error", "Cancelled"]);
/** Enough to hold a long build's end, which is where it says what went wrong. */
const LOG_LINES = 5000;

interface ListOptions {
  readonly signal?: AbortSignal;
}

async function list<T extends { readonly metadata?: { readonly name?: string } }>(
  scope: KubeScope,
  group: string,
  plural: string,
  options: ListOptions,
): Promise<T[]> {
  const reading = await args(scope.context, scope.namespace, options.signal);
  const answer = await read<ListOf<T>>(
    reading,
    { kind: "custom", group, version: "v1", plural, namespace: scope.namespace },
    ["get", `${plural}.${group}`, "--output=json"],
  );
  return (answer.items ?? []).filter((item) => typeof item.metadata?.name === "string");
}

/** `app:latest`, or `other/app:latest` when it is in another namespace. */
function referenceName(reference: ObjectReference | undefined, namespace: string): string | null {
  if (!reference?.name) return null;
  return reference.namespace && reference.namespace !== namespace
    ? `${reference.namespace}/${reference.name}`
    : reference.name;
}

function strategyName(strategy: BuildStrategy | undefined): string {
  return strategy?.type ?? "Unknown";
}

function sourceType(source: BuildSource | undefined): string {
  if (source?.type) return source.type;
  if (source?.git) return "Git";
  if (source?.dockerfile !== undefined) return "Dockerfile";
  if (source?.binary) return "Binary";
  return source?.images?.length ? "Image" : "None";
}

export async function listBuildConfigs(
  scope: KubeScope,
  options: ListOptions = {},
): Promise<readonly KubeBuildConfigInfo[]> {
  const items = await list<BuildConfig>(scope, "build.openshift.io", "buildconfigs", options);
  return items.map((item) => {
    const { source, strategy, output, triggers, runPolicy } = item.spec ?? {};
    const builder =
      strategy?.sourceStrategy?.from ??
      strategy?.dockerStrategy?.from ??
      strategy?.customStrategy?.from;
    return {
      name: item.metadata?.name ?? "",
      namespace: scope.namespace,
      strategy: strategyName(strategy),
      builderImage: referenceName(builder, scope.namespace),
      sourceType: sourceType(source),
      gitUri: source?.git?.uri ?? null,
      gitRef: source?.git?.ref ?? null,
      contextDir: source?.contextDir ?? null,
      output: referenceName(output?.to, scope.namespace),
      triggers: [...new Set((triggers ?? []).flatMap((trigger) => trigger.type ?? []))],
      runPolicy: runPolicy ?? null,
      lastVersion: item.status?.lastVersion ?? 0,
      createdAt: item.metadata?.creationTimestamp ?? null,
    };
  });
}

export async function listBuilds(
  scope: KubeScope,
  options: ListOptions = {},
): Promise<readonly KubeBuildInfo[]> {
  const items = await list<Build>(scope, "build.openshift.io", "builds", options);
  return items
    .map((item) => toBuild(item, scope.namespace))
    .toSorted((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

export function toBuild(item: Build, namespace: string): KubeBuildInfo {
  const { metadata, spec, status } = item;
  const phase = status?.phase ?? "New";
  const revision = spec?.revision?.git;
  const number = Number(metadata?.annotations?.["openshift.io/build.number"] ?? Number.NaN);
  return {
    name: metadata?.name ?? "",
    namespace,
    buildConfig:
      status?.config?.name ?? metadata?.annotations?.["openshift.io/build-config.name"] ?? null,
    number: Number.isInteger(number) ? number : null,
    phase,
    finished: FINISHED.has(phase),
    strategy: strategyName(spec?.strategy),
    message: status?.message ?? status?.reason ?? null,
    commit: revision?.commit ?? null,
    commitMessage: revision?.message ?? null,
    author: revision?.author?.name ?? null,
    triggeredBy: spec?.triggeredBy?.[0]?.message ?? null,
    output: status?.outputDockerImageReference ?? referenceName(spec?.output?.to, namespace),
    outputDigest: status?.output?.to?.imageDigest ?? null,
    createdAt: metadata?.creationTimestamp ?? null,
    startedAt: status?.startTimestamp ?? null,
    finishedAt: status?.completionTimestamp ?? null,
  };
}

/** The end of a build's log. `nowait`, because the server otherwise holds the request until there is one. */
export async function buildLog(
  scope: KubeScope,
  name: string,
  options: ListOptions = {},
): Promise<{ text: string; truncated: boolean }> {
  const path = apiPath(BUILD_API, scope.namespace, "builds", name, "log");
  const text = await kubeRequest(
    scope,
    { verb: "get", path: `${path}?tailLines=${LOG_LINES}&nowait=true` },
    options,
  );
  return { text, truncated: text.split("\n").length > LOG_LINES };
}

/** What `oc start-build` does; answers with the new build. */
export async function startBuild(scope: KubeScope, name: string): Promise<KubeBuildInfo> {
  assertMutable("openshift:start-build");
  const body: BuildRequest = {
    kind: "BuildRequest",
    apiVersion: BUILD_API,
    metadata: { name },
    triggeredBy: [{ message: "Manually triggered" }],
  };
  const answer = await kubeRequest(scope, {
    verb: "create",
    path: apiPath(BUILD_API, scope.namespace, "buildconfigs", name, "instantiate"),
    body,
  });
  return toBuild(JSON.parse(answer) as Build, scope.namespace);
}

/** What `oc cancel-build` does. */
export async function cancelBuild(scope: KubeScope, name: string): Promise<{ ok: true }> {
  assertMutable("openshift:cancel-build");
  await kubeRequest(scope, {
    verb: "patch",
    resource: `builds.build.openshift.io/${name}`,
    body: { status: { cancelled: true } },
  });
  return { ok: true };
}

export async function listImageStreams(
  scope: KubeScope,
  options: ListOptions = {},
): Promise<readonly KubeImageStreamInfo[]> {
  const items = await list<ImageStream>(scope, "image.openshift.io", "imagestreams", options);
  return items.map((item) => toImageStream(item, scope.namespace));
}

const named = (repository: string | undefined, tag: string) =>
  repository ? `${repository}:${tag}` : null;

export function toImageStream(item: ImageStream, namespace: string): KubeImageStreamInfo {
  const name = item.metadata?.name ?? "";
  const specs = new Map((item.spec?.tags ?? []).map((tag) => [tag.name ?? "", tag]));
  const statuses = new Map((item.status?.tags ?? []).map((tag) => [tag.tag ?? "", tag]));

  // A tag that was asked for and never imported is only in the spec, and one
  // that was pushed is only in the status.
  const tags = [...new Set([...specs.keys(), ...statuses.keys()])]
    .filter(Boolean)
    .toSorted()
    .map((tag): KubeImageStreamTagInfo => {
      const spec = specs.get(tag);
      const status = statuses.get(tag);
      const failed = status?.conditions?.find(
        (condition) => condition.type === "ImportSuccess" && condition.status === "False",
      );
      return {
        stream: name,
        namespace,
        tag,
        from: referenceName(spec?.from, namespace),
        scheduled: spec?.importPolicy?.scheduled ?? false,
        internalName: named(item.status?.dockerImageRepository, tag),
        publicName: named(item.status?.publicDockerImageRepository, tag),
        history: (status?.items ?? []).map((entry) => ({
          image: entry.image ?? "",
          pullSpec: entry.dockerImageReference ?? "",
          createdAt: entry.created ?? null,
        })),
        problem: failed ? (failed.message ?? failed.reason ?? "The import failed.") : null,
      };
    });
  return { name, namespace, createdAt: item.metadata?.creationTimestamp ?? null, tags };
}
