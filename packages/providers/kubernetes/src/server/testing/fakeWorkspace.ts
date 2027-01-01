/**
 * What an OpenShift namespace holds for the fake server: a build config and its
 * builds, image streams, and KubeVirt machines, shaped as an OpenShift 4.20
 * answers them, with the few changes faws makes to them.
 */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

export const WORKSPACE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  "build.openshift.io": ["buildconfigs", "builds"],
  "image.openshift.io": ["imagestreams"],
  "kubevirt.io": ["virtualmachines", "virtualmachineinstances"],
};

const KINDS: Readonly<Record<string, string>> = {
  buildconfigs: "BuildConfig",
  builds: "Build",
  imagestreams: "ImageStream",
  virtualmachines: "VirtualMachine",
  virtualmachineinstances: "VirtualMachineInstance",
  secrets: "Secret",
};

/** The `/apis` group list, as the API server's discovery gives it. */
export function groupList(): unknown {
  return [
    ...Object.keys(WORKSPACE_GROUPS),
    "project.openshift.io",
    "config.openshift.io",
    "subresources.kubevirt.io",
  ].map((name) => {
    const version = { groupVersion: `${name}/v1`, version: "v1" };
    return { name, versions: [version], preferredVersion: version };
  });
}

/** `/apis/<group>/v1`, which kubectl reads before it touches anything in the group. */
export function resourceList(group: string): unknown {
  const named = (name: string, kind: string, namespaced: boolean) => ({
    name,
    singularName: kind.toLowerCase(),
    namespaced,
    kind,
    verbs: ["get", "list", "patch", "create", "update"],
  });
  const resources =
    group === "project.openshift.io"
      ? [named("projects", "Project", false)]
      : group === "config.openshift.io"
        ? [named("clusterversions", "ClusterVersion", false)]
        : (WORKSPACE_GROUPS[group] ?? []).map((plural) => named(plural, KINDS[plural] ?? "", true));
  return { kind: "APIResourceList", apiVersion: "v1", groupVersion: `${group}/v1`, resources };
}

/** What kubectl needs to see to repeat the message rather than one of its own. */
const FAILURE = { kind: "Status", apiVersion: "v1", metadata: {}, status: "Failure" };

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const INTERNAL = "image-registry.openshift-image-registry.svc:5000";
const PUBLIC = "default-route-openshift-image-registry.apps.example.com";

interface FakeObject {
  kind: string;
  metadata: { name: string } & Record<string, unknown>;
  // The shapes differ per kind, and this is a fake.
  spec?: any;
  status?: any;
  data?: Record<string, string>;
}

export class FakeWorkspace {
  readonly objects = new Map<string, FakeObject[]>();

  readonly namespace: string;

  constructor(namespace: string) {
    this.namespace = namespace;
    const meta = (name: string, minutes: number, annotations?: Record<string, string>) => ({
      name,
      namespace,
      creationTimestamp: at(minutes),
      ...(annotations ? { annotations } : {}),
    });
    this.objects.set("buildconfigs", [
      {
        kind: "BuildConfig",
        metadata: meta("api", 9000),
        spec: {
          source: {
            type: "Git",
            git: { uri: "https://git.example.com/shop/api.git", ref: "main" },
            contextDir: "service",
          },
          strategy: {
            type: "Source",
            sourceStrategy: {
              from: { kind: "ImageStreamTag", namespace: "openshift", name: "nodejs:20-ubi9" },
            },
          },
          output: { to: { kind: "ImageStreamTag", name: "api:latest" } },
          triggers: [
            { type: "ConfigChange" },
            { type: "ImageChange", imageChange: {} },
            { type: "GitHub", github: {} },
          ],
          runPolicy: "Serial",
        },
        status: { lastVersion: 3 },
      },
    ]);
    const build = (number: number, minutes: number, phase: string, status: object) => ({
      kind: "Build",
      metadata: meta(`api-${number}`, minutes, {
        "openshift.io/build.number": String(number),
        "openshift.io/build-config.name": "api",
      }),
      spec: {
        strategy: { type: "Source", sourceStrategy: { from: { name: "nodejs:20-ubi9" } } },
        triggeredBy: [{ message: "GitHub WebHook" }],
        revision: {
          type: "Git",
          git: {
            commit: digest(String(number)).slice(7, 47),
            author: { name: "Sam" },
            message: "Serve prices from the cache",
          },
        },
      },
      status: {
        phase,
        config: { kind: "BuildConfig", name: "api", namespace },
        outputDockerImageReference: `${INTERNAL}/${namespace}/api:latest`,
        ...status,
      },
    });
    this.objects.set("builds", [
      build(1, 7200, "Complete", {
        startTimestamp: at(7199),
        completionTimestamp: at(7196),
        output: { to: { imageDigest: digest("a") } },
      }),
      build(2, 1440, "Failed", {
        startTimestamp: at(1439),
        completionTimestamp: at(1438),
        reason: "AssembleFailed",
        message: "Assemble script failed.",
      }),
      build(3, 2, "Running", { startTimestamp: at(1.5) }),
    ]);
    this.objects.set("imagestreams", [
      {
        kind: "ImageStream",
        metadata: meta("api", 9000),
        spec: { lookupPolicy: { local: false } },
        status: {
          dockerImageRepository: `${INTERNAL}/${namespace}/api`,
          publicDockerImageRepository: `${PUBLIC}/${namespace}/api`,
          tags: [
            {
              tag: "latest",
              items: ["a", "b"].map((letter, index) => ({
                created: at(7196 + index * 3000),
                dockerImageReference: `${INTERNAL}/${namespace}/api@${digest(letter)}`,
                image: digest(letter),
                generation: 1,
              })),
            },
          ],
        },
      },
      {
        kind: "ImageStream",
        metadata: meta("redis", 9000),
        spec: {
          tags: [
            {
              name: "7",
              from: { kind: "DockerImage", name: "quay.io/example/redis:7" },
              importPolicy: { scheduled: true },
            },
          ],
        },
        status: {
          dockerImageRepository: `${INTERNAL}/${namespace}/redis`,
          tags: [
            {
              tag: "7",
              items: null,
              conditions: [
                {
                  type: "ImportSuccess",
                  status: "False",
                  reason: "Unauthorized",
                  message: "you may not have access to the container image quay.io/example/redis:7",
                },
              ],
            },
          ],
        },
      },
      { kind: "ImageStream", metadata: meta("worker", 30), spec: {}, status: {} },
    ]);
    const volumes = [
      { name: "root", dataVolume: { name: "db-root" } },
      { name: "cloudinit", cloudInitNoCloud: { userData: "" } },
    ];
    const domain = { cpu: { cores: 2, sockets: 2, threads: 1 }, memory: { guest: "8Gi" } };
    this.objects.set("secrets", []);
    this.objects.set("virtualmachines", [
      {
        kind: "VirtualMachine",
        metadata: meta("db", 20000),
        spec: { runStrategy: "Always", template: { spec: { domain, volumes } } },
        status: { printableStatus: "Running", ready: true, conditions: [] },
      },
      {
        kind: "VirtualMachine",
        metadata: meta("legacy", 20000),
        spec: { runStrategy: "Manual", template: { spec: { domain, volumes: [] } } },
        status: {
          printableStatus: "Stopped",
          conditions: [
            {
              type: "Failure",
              status: "True",
              reason: "FailedCreate",
              message: "0/3 nodes have enough memory",
            },
          ],
        },
      },
    ]);
    this.objects.set("virtualmachineinstances", [
      {
        kind: "VirtualMachineInstance",
        metadata: meta("db", 300),
        spec: { domain, volumes },
        status: {
          phase: "Running",
          nodeName: "worker-2",
          conditions: [
            { type: "Ready", status: "True" },
            { type: "AgentConnected", status: "True" },
            {
              type: "LiveMigratable",
              status: "False",
              reason: "DisksNotLiveMigratable",
              message: "cannot migrate VMI: PVC db-root is not shared",
            },
          ],
          guestOSInfo: { prettyName: "Red Hat Enterprise Linux 9.6 (Plow)" },
          interfaces: [{ name: "default", ipAddress: "10.128.2.14", ipAddresses: ["10.128.2.14"] }],
          volumeStatus: [
            {
              name: "root",
              target: "vda",
              persistentVolumeClaimInfo: { capacity: { storage: "60Gi" } },
            },
          ],
        },
      },
    ]);
  }

  runs(name: string): boolean {
    return this.find("virtualmachineinstances", name) !== undefined;
  }

  private find(plural: string, name: string): FakeObject | undefined {
    return this.objects.get(plural)?.find((item) => item.metadata.name === name);
  }

  /** `rest` is what follows `/apis/<group>/v1/namespaces/<namespace>/`. */
  handle(method: string, group: string, rest: string, body: string): Answer | string | null {
    const [plural = "", name, sub] = rest.split("/");
    if (group === "subresources.kubevirt.io") return this.power(method, name ?? "", sub ?? "");
    const items = this.objects.get(plural);
    if (!items) return null;
    const apiVersion = group ? `${group}/v1` : "v1";
    if (!name && method === "POST") {
      items.push(JSON.parse(body) as FakeObject);
      return { status: 201, body: JSON.parse(body) };
    }
    if (!name) {
      return {
        status: 200,
        body: {
          apiVersion,
          kind: `${KINDS[plural]}List`,
          metadata: {},
          items: items.map((item) => ({ apiVersion, ...item })),
        },
      };
    }
    const item = this.find(plural, name);
    if (!item) {
      const message = `${plural} "${name}" not found`;
      return { status: 404, body: { ...FAILURE, code: 404, reason: "NotFound", message } };
    }
    if (sub === "log") return `Cloning the source ...\nBuilding ${name}\nPushed it\n`;
    if (sub === "instantiate" && method === "POST") return this.instantiate(item);
    if (method === "PATCH") {
      const patch = JSON.parse(body) as { status?: { cancelled?: boolean } } & Partial<FakeObject>;
      const version = patch.metadata?.["resourceVersion"];
      if (version !== undefined && version !== item.metadata["resourceVersion"]) {
        return {
          status: 409,
          body: {
            ...FAILURE,
            code: 409,
            reason: "Conflict",
            message: "the object has been modified",
          },
        };
      }
      merge(item, patch);
      item.metadata["resourceVersion"] = String(Number(item.metadata["resourceVersion"] ?? 0) + 1);
      if (patch.status?.cancelled) {
        item.status = { ...item.status, cancelled: true, phase: "Cancelled" };
        item.status.completionTimestamp = at(0);
      }
    }
    return { status: 200, body: { apiVersion, ...item } };
  }

  private instantiate(config: FakeObject): Answer {
    const number = config.status.lastVersion + 1;
    config.status.lastVersion = number;
    const build: FakeObject = {
      kind: "Build",
      metadata: {
        name: `${config.metadata.name}-${number}`,
        namespace: this.namespace,
        creationTimestamp: at(0),
        annotations: {
          "openshift.io/build.number": String(number),
          "openshift.io/build-config.name": config.metadata.name,
        },
      },
      spec: {
        strategy: config.spec.strategy,
        triggeredBy: [{ message: "Manually triggered" }],
        output: config.spec.output,
      },
      status: { phase: "New", config: { name: config.metadata.name } },
    };
    this.objects.get("builds")?.push(build);
    return { status: 201, body: { apiVersion: "build.openshift.io/v1", ...build } };
  }

  private power(method: string, name: string, action: string): Answer | null {
    const machine = this.find("virtualmachines", name);
    if (!machine || method !== "PUT") return null;
    const instances = this.objects.get("virtualmachineinstances") ?? [];
    const running = this.find("virtualmachineinstances", name);
    const conflict = (message: string): Answer => ({
      status: 409,
      body: { ...FAILURE, code: 409, reason: "Conflict", message },
    });
    if (action === "start") {
      if (running) return conflict("VM is already running");
      instances.push({
        kind: "VirtualMachineInstance",
        metadata: { ...machine.metadata },
        spec: structuredClone(machine.spec.template.spec),
        status: { phase: "Running", nodeName: "worker-1", conditions: [] },
      });
      machine.status = { printableStatus: "Running" };
      return { status: 202, body: {} };
    }
    if (!running) return conflict("VM is not running");
    if (action === "stop") {
      instances.splice(instances.indexOf(running), 1);
      machine.status = { printableStatus: "Stopped" };
    }
    if (action === "pause") {
      running.status.conditions.push({ type: "Paused", status: "True" });
      machine.status = { printableStatus: "Paused" };
    }
    if (action === "unpause") {
      running.status.conditions = running.status.conditions.filter(
        (condition: { type: string }) => condition.type !== "Paused",
      );
      machine.status = { printableStatus: "Running" };
    }
    return { status: 202, body: {} };
  }
}

/** JSON merge patch: objects are merged, anything else is replaced. */
function merge(into: Record<string, any>, patch: Record<string, any>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value))
      merge((into[key] ??= {}), value);
    else into[key] = value;
  }
}
