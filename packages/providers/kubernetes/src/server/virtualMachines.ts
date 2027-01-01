/**
 * KubeVirt machines, which is what OpenShift Virtualization runs.
 *
 * `kubevirt.io/v1` has been the served version since KubeVirt 1.0 (OpenShift
 * 4.14) and before; fields added since are optional in `api/kubevirt.gen.ts`
 * and simply absent here on an older cluster.
 */
import type { KubeVirtualDisk, KubeVirtualMachineInfo, KubeVmAction } from "@faws/contracts";
import { assertMutable } from "@faws/kit/guard";

import type {
  VirtualMachine,
  VirtualMachineInstance,
  VirtualMachineInstanceSpec,
  Volume,
} from "./api/kubevirt.gen.ts";
import { apiPath, kubeRequest } from "./request.ts";
import { keySourcesOf, loginOf } from "./sshKeys.ts";
import { args, type KubeScope, type ListOf, read } from "./resources.ts";

/**
 * The machines, joined with the instances that are actually running.
 *
 * Two objects because KubeVirt keeps them apart: a `VirtualMachine` is the
 * definition and survives being stopped, while a `VirtualMachineInstance`
 * exists only while it runs and is the one that knows which node it landed on
 * and whether its guest agent is answering. `virtctl ssh` needs the second.
 */
export async function listVirtualMachines(
  scope: KubeScope,
  options: { signal?: AbortSignal } = {},
): Promise<readonly KubeVirtualMachineInfo[]> {
  const reading = await args(scope.context, scope.namespace, options.signal);
  const list = <T>(plural: string) =>
    read<ListOf<T>>(
      reading,
      { kind: "custom", group: "kubevirt.io", version: "v1", namespace: scope.namespace, plural },
      ["get", `${plural}.kubevirt.io`, "--output=json"],
    );
  const [machines, instances] = await Promise.all([
    list<VirtualMachine>("virtualmachines"),
    list<VirtualMachineInstance>("virtualmachineinstances"),
  ]);

  const running = new Map(
    (instances.items ?? []).map((item) => [item.metadata?.name ?? "", item] as const),
  );
  return (machines.items ?? [])
    .filter((item) => typeof item.metadata?.name === "string")
    .map((item) => toVirtualMachine(item, running.get(item.metadata?.name ?? ""), scope.namespace));
}

export function toVirtualMachine(
  machine: VirtualMachine,
  instance: VirtualMachineInstance | undefined,
  namespace: string,
): KubeVirtualMachineInfo {
  const conditions = instance?.status?.conditions ?? [];
  const holds = (type: string) =>
    conditions.some((condition) => condition.type === type && condition.status === "True");
  // An instance type's sizes are only filled in on the running instance.
  const spec = instance?.spec ?? machine.spec?.template?.spec;
  const migratable = conditions.find((condition) => condition.type === "LiveMigratable");
  const guest = instance?.status?.guestOSInfo;
  const keys = conditions.find((condition) => condition.type === "AccessCredentialsSynchronized");
  const restart = (machine.status?.conditions ?? []).find(
    (condition) => condition.type === "RestartRequired" && condition.status === "True",
  );
  const template = machine.spec?.template?.spec;

  return {
    name: machine.metadata?.name ?? "",
    namespace,
    status: machine.status?.printableStatus ?? "Unknown",
    running: instance !== undefined,
    ready: instance?.status?.phase === "Running" && holds("Ready"),
    nodeName: instance?.status?.nodeName ?? null,
    createdAt: stringOrNull(machine.metadata?.creationTimestamp),
    paused: holds("Paused"),
    agentConnected: holds("AgentConnected"),
    runStrategy:
      machine.spec?.runStrategy ??
      (machine.spec?.running === undefined ? null : machine.spec.running ? "Always" : "Halted"),
    instanceType: machine.spec?.instancetype?.name ?? null,
    cpus: cpusOf(instance, spec),
    memory: memoryOf(instance, spec),
    guestOs: guest?.prettyName || guest?.name || null,
    addresses: [
      ...new Set(
        (instance?.status?.interfaces ?? []).flatMap((nic) =>
          nic.ipAddresses?.length ? nic.ipAddresses : nic.ipAddress ? [nic.ipAddress] : [],
        ),
      ),
    ],
    disks: (spec?.volumes ?? []).map((volume) => toDisk(volume, instance)),
    notMigratable:
      migratable?.status === "False"
        ? String(migratable.message ?? migratable.reason ?? "KubeVirt does not say why.")
        : null,
    problems: [
      ...(machine.status?.conditions ?? [])
        .filter((condition) => condition.type === "Failure" && condition.status === "True")
        .flatMap((condition) => condition.message ?? condition.reason ?? []),
      ...(instance?.status?.volumeStatus ?? [])
        .filter((volume) => /fail|error/i.test(volume.reason ?? ""))
        .map((volume) => `${volume.name}: ${volume.message ?? volume.reason}`),
    ],
    graphics: spec?.domain?.devices?.autoattachGraphicsDevice !== false,
    sshKeys: keySourcesOf(template),
    sshLogin: loginOf(template),
    sshKeyProblem:
      keys?.status === "False" ? (keys.message ?? keys.reason ?? "no reason given") : null,
    restartRequired: restart ? (restart.message ?? restart.reason ?? "its settings changed") : null,
  };
}

/** The schema leaves a list item's metadata untyped. */
function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function cpusOf(
  instance: VirtualMachineInstance | undefined,
  spec: VirtualMachineInstanceSpec | undefined,
): number | null {
  const topology = instance?.status?.currentCPUTopology ?? spec?.domain?.cpu;
  if (topology && (topology.cores || topology.sockets || topology.threads)) {
    return (topology.cores || 1) * (topology.sockets || 1) * (topology.threads || 1);
  }
  const requested = Number(spec?.domain?.resources?.requests?.["cpu"] ?? Number.NaN);
  return Number.isFinite(requested) ? requested : null;
}

function memoryOf(
  instance: VirtualMachineInstance | undefined,
  spec: VirtualMachineInstanceSpec | undefined,
): string | null {
  const size =
    instance?.status?.memory?.guestCurrent ??
    spec?.domain?.memory?.guest ??
    spec?.domain?.resources?.requests?.["memory"];
  return typeof size === "string" ? size : null;
}

function toDisk(volume: Volume, instance: VirtualMachineInstance | undefined): KubeVirtualDisk {
  const { name = "", ...sources } = volume;
  const kind = Object.keys(sources)[0] ?? "unknown";
  const status = instance?.status?.volumeStatus?.find((entry) => entry.name === name);
  const size = status?.persistentVolumeClaimInfo?.capacity?.["storage"];
  return {
    name,
    kind,
    source:
      volume.dataVolume?.name ??
      volume.persistentVolumeClaim?.claimName ??
      volume.containerDisk?.image ??
      volume.configMap?.name ??
      volume.secret?.secretName ??
      null,
    size: typeof size === "string" ? size : null,
  };
}

/** What `virtctl start` and its siblings do, without needing `virtctl`. */
export async function actOnVirtualMachine(
  scope: KubeScope,
  name: string,
  action: KubeVmAction,
): Promise<{ ok: true }> {
  assertMutable(`kubevirt:${action}`);
  // Pausing is something done to the running instance; the rest to the machine.
  const plural =
    action === "pause" || action === "unpause" ? "virtualmachineinstances" : "virtualmachines";
  await kubeRequest(scope, {
    verb: "replace",
    path: apiPath("subresources.kubevirt.io/v1", scope.namespace, plural, name, action),
    body: {},
  });
  return { ok: true };
}
