import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { setReadOnly } from "@faws/kit/guard";
import { loadYaml } from "@kubernetes/client-node";
import { afterEach, describe, expect, it } from "vitest";

import { forgetKubeBinaries } from "./binaries.ts";
import { forgetKubeContexts } from "./kubeconfig.ts";
import { mergeLogin, updateKubeconfig } from "./kubeconfigWriter.ts";
import {
  buildLog,
  cancelBuild,
  listBuildConfigs,
  listBuilds,
  listImageStreams,
  startBuild,
  toImageStream,
} from "./openshift.ts";
import { listNamespaces, openShiftVersionFrom, probeCapabilities } from "./resources.ts";
import { LOCALHOST_CERT, LOCALHOST_KEY, TEST_CA } from "./testing/certificates.ts";
import {
  type FakeOpenShift,
  type FakeOpenShiftOptions,
  startFakeOpenShift,
} from "./testing/fakeOpenShift.ts";
import { writeStubKubectl } from "./testing/stubKubectl.ts";
import { actOnVirtualMachine, listVirtualMachines } from "./virtualMachines.ts";

const saved = { KUBECONFIG: process.env["KUBECONFIG"], FAWS_KUBECTL: process.env["FAWS_KUBECTL"] };
const closing: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  setReadOnly(true);
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  forgetKubeBinaries();
  forgetKubeContexts();
  for (const close of closing.splice(0)) await close();
});

/** A server holding `shop`, and a kubeconfig logged in to it with each namespace given. */
async function open(
  options: FakeOpenShiftOptions = {},
  namespaces: readonly string[] = ["shop"],
): Promise<{
  fake: FakeOpenShift;
  context: string;
  scope: { context: string; namespace: string };
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "faws-openshift-"));
  const fake = await startFakeOpenShift({
    tls: { key: LOCALHOST_KEY, cert: LOCALHOST_CERT },
    workspace: "shop",
    ...options,
  });
  closing.push(fake.close, () => fs.rm(dir, { recursive: true, force: true }));
  const token = fake.issueToken("alice");
  const file = path.join(dir, "config");
  process.env["KUBECONFIG"] = file;
  process.env["FAWS_KUBECTL"] = await writeStubKubectl(dir, { url: fake.url, token, ca: TEST_CA });
  forgetKubeBinaries();
  let context = "";
  for (const namespace of namespaces) {
    const written = await updateKubeconfig(file, (doc) =>
      mergeLogin(doc, {
        server: fake.url,
        username: "alice",
        token,
        namespace,
        certificateAuthority: TEST_CA,
      }),
    );
    context = written.context;
  }
  // JSON is YAML too, and then the stub has nothing to convert.
  await fs.writeFile(file, JSON.stringify(loadYaml(await fs.readFile(file, "utf8"))));
  return { fake, context, scope: { context, namespace: "shop" } };
}

describe("what a context has", () => {
  it("names the OpenShift release and its add-ons", async () => {
    const { context } = await open({ clusterVersion: "4.20.3", kubernetesVersion: "1.33.5" });
    expect(await probeCapabilities(context)).toEqual({
      openShift: true,
      kubeVirt: true,
      builds: true,
      imageStreams: true,
      kubernetesVersion: "1.33.5",
      openShiftVersion: "4.20.3",
    });
  });

  it("works the release out from Kubernetes' for a login that may not read it", async () => {
    const { context } = await open({ onlyNamespace: "shop", kubernetesVersion: "1.33.5" });
    expect((await probeCapabilities(context)).openShiftVersion).toBe("4.20");
    expect(openShiftVersionFrom("1.27.3")).toBe("4.14");
    expect(openShiftVersionFrom(null)).toBeNull();
  });
});

describe("namespaces for a login with a role in only one", () => {
  it("lists them all when it may", async () => {
    const { context } = await open({ projects: ["a", "b"] });
    const answer = await listNamespaces(context);
    expect(answer.source).toBe("namespaces");
    expect(answer.namespaces.map((entry) => entry.name)).toEqual(["a", "b"]);
  });

  it("asks for its projects when it may not", async () => {
    const { context } = await open({ onlyNamespace: "shop", projects: ["shop"] });
    const answer = await listNamespaces(context);
    expect(answer.source).toBe("projects");
    expect(answer.namespaces.map((entry) => entry.name)).toEqual(["shop"]);
  });

  it("falls back to the namespaces its kubeconfig names", async () => {
    const { context } = await open({ onlyNamespace: "shop", projectsForbidden: true }, [
      "shop-test",
      "shop",
    ]);
    const answer = await listNamespaces(context);
    expect(answer.source).toBe("kubeconfig");
    expect(answer.namespaces.map((entry) => entry.name)).toEqual(["shop", "shop-test"]);
  });

  it("reads everything in its own namespace, and is told no in another", async () => {
    const { scope } = await open({ onlyNamespace: "shop", projectsForbidden: true });
    expect(await listBuilds(scope)).toHaveLength(3);
    expect(await listImageStreams(scope)).toHaveLength(3);
    expect(await listVirtualMachines(scope)).toHaveLength(2);
    await expect(listBuilds({ ...scope, namespace: "other" })).rejects.toMatchObject({
      code: "KubeForbidden",
    });
  });
});

describe("builds", () => {
  it("reads a build config and its builds, newest first", async () => {
    const { scope } = await open();
    const [config] = await listBuildConfigs(scope);
    expect(config).toMatchObject({
      name: "api",
      strategy: "Source",
      builderImage: "openshift/nodejs:20-ubi9",
      gitUri: "https://git.example.com/shop/api.git",
      output: "api:latest",
      triggers: ["ConfigChange", "ImageChange", "GitHub"],
      lastVersion: 3,
    });
    const builds = await listBuilds(scope);
    expect(builds.map(({ name, phase, finished }) => [name, phase, finished])).toEqual([
      ["api-3", "Running", false],
      ["api-2", "Failed", true],
      ["api-1", "Complete", true],
    ]);
    expect(builds[1]?.message).toBe("Assemble script failed.");
  });

  it("starts one, reads its log and cancels it", async () => {
    const { scope } = await open();
    setReadOnly(false);
    const build = await startBuild(scope, "api");
    expect(build).toMatchObject({ name: "api-4", phase: "New", triggeredBy: "Manually triggered" });
    expect((await buildLog(scope, "api-3")).text).toContain("Building api-3");
    await cancelBuild(scope, "api-4");
    expect((await listBuilds(scope)).find(({ name }) => name === "api-4")?.phase).toBe("Cancelled");
  });

  it("starts nothing in read-only mode", async () => {
    const { scope, fake } = await open();
    await expect(startBuild(scope, "api")).rejects.toThrow(/read-only/i);
    expect(fake.requests.some((request) => request.startsWith("POST"))).toBe(false);
  });
});

describe("image streams", () => {
  it("reads tags with their history, pull names and failed imports", async () => {
    const { scope } = await open();
    const [api, redis, worker] = await listImageStreams(scope);
    expect(api?.tags[0]).toMatchObject({ tag: "latest", from: null, problem: null });
    expect(api?.tags[0]?.publicName).toMatch(/^default-route.*\/shop\/api:latest$/);
    expect(api?.tags[0]?.history).toHaveLength(2);
    expect(redis?.tags[0]).toMatchObject({
      from: "quay.io/example/redis:7",
      scheduled: true,
      publicName: null,
      history: [],
    });
    expect(redis?.tags[0]?.problem).toContain("may not have access");
    expect(worker?.tags).toEqual([]);
  });

  it("reads one with nothing but a name", () => {
    expect(toImageStream({ metadata: { name: "bare" } }, "shop").tags).toEqual([]);
  });
});

describe("virtual machines", () => {
  it("joins a machine with its running instance", async () => {
    const { scope } = await open();
    const [db, legacy] = await listVirtualMachines(scope);
    expect(db).toMatchObject({
      name: "db",
      running: true,
      ready: true,
      agentConnected: true,
      nodeName: "worker-2",
      cpus: 4,
      memory: "8Gi",
      guestOs: "Red Hat Enterprise Linux 9.6 (Plow)",
      addresses: ["10.128.2.14"],
      notMigratable: "cannot migrate VMI: PVC db-root is not shared",
    });
    expect(db?.disks[0]).toEqual({
      name: "root",
      kind: "dataVolume",
      source: "db-root",
      size: "60Gi",
    });
    expect(legacy).toMatchObject({
      running: false,
      status: "Stopped",
      problems: ["0/3 nodes have enough memory"],
    });
  });

  it("starts, pauses and stops one, and passes on why the server would not", async () => {
    const { scope } = await open();
    setReadOnly(false);
    const status = async (name: string) =>
      (await listVirtualMachines(scope)).find((machine) => machine.name === name)?.status;
    await actOnVirtualMachine(scope, "legacy", "start");
    expect(await status("legacy")).toBe("Running");
    await expect(actOnVirtualMachine(scope, "legacy", "start")).rejects.toThrow(
      "VM is already running",
    );
    await actOnVirtualMachine(scope, "db", "pause");
    expect(await status("db")).toBe("Paused");
    await actOnVirtualMachine(scope, "db", "stop");
    expect(await status("db")).toBe("Stopped");
  });
});
