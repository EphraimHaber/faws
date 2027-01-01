import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";

import type { ImagePush } from "@faws/contracts";
import { setDestructiveAllowed, setReadOnly } from "@faws/kit/guard";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { discardAllArchives, receiveArchive } from "./archives.ts";
import { inspectImage, listRepositories, listTags } from "./browse.ts";
import { closeRegistryPushes, listPushes, startPush } from "./pushes.ts";
import { registryRouter } from "./registry.router.ts";
import { createMemoryRegistryStores, registerRegistryStores } from "./stores.ts";
import {
  type FakeImageRegistry,
  type FakeImageRegistryOptions,
  startFakeImageRegistry,
} from "./testing/fakeImageRegistry.ts";
import { dockerArchive, ociArchive } from "./testing/files.ts";

const caller = registryRouter.createCaller({});
const savedDir = process.env["FAWS_DATA_DIR"];
let dir = "";
let fake: FakeImageRegistry | null = null;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "faws-registry-"));
  process.env["FAWS_DATA_DIR"] = dir;
});
afterAll(async () => {
  if (savedDir === undefined) delete process.env["FAWS_DATA_DIR"];
  else process.env["FAWS_DATA_DIR"] = savedDir;
  await fs.rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  registerRegistryStores(createMemoryRegistryStores());
  setReadOnly(false);
});
afterEach(async () => {
  setReadOnly(true);
  await closeRegistryPushes();
  await discardAllArchives();
  await fake?.close();
  fake = null;
});

const AMY = { username: "amy", password: "secret" };

/** A registry, and the saved connection to it. */
async function open(
  options: FakeImageRegistryOptions = {},
  login: { username?: string; password?: string; apiToken?: string } = {},
): Promise<{ fake: FakeImageRegistry; id: string }> {
  fake = await startFakeImageRegistry(options);
  const saved = await caller.save({ name: "Test", host: fake.host, plainHttp: true, ...login });
  return { fake, id: saved.id };
}

const drop = (body: Buffer, name = "image.tar") => receiveArchive(Readable.from([body]), name);

async function push(
  archive: Awaited<ReturnType<typeof drop>>,
  connection: string,
  repository: string,
  tag = "1",
  overwrite = false,
): Promise<ImagePush> {
  const image = archive.images[0]?.id ?? "";
  const { id } = await startPush({
    archive: archive.id,
    image,
    connection,
    repository,
    tag,
    overwrite,
  });
  return vi.waitFor(() => {
    const view = listPushes().find((entry) => entry.id === id);
    if (!view?.finishedAt) throw new Error("still going");
    return view;
  }, 8000);
}

describe("reading a dropped archive", () => {
  it("finds every image docker save put in one, compressed or not", async () => {
    const body = dockerArchive([
      { names: ["quay.io/org/app:1.2", "org/app:latest"], layers: ["one", "two"] },
      { names: [], layers: ["three"] },
    ]);
    const archive = await drop(body, "folder/images.tar");
    expect(archive).toMatchObject({ format: "docker", fileName: "folder/images.tar" });
    expect(
      archive.images.map(({ names, layers, platforms }) => [names, layers, platforms]),
    ).toEqual([
      [["quay.io/org/app:1.2", "org/app:latest"], 2, ["linux/amd64"]],
      [[], 1, ["linux/amd64"]],
    ]);
    expect((await drop(gzipSync(body), "images.tar.gz")).images).toHaveLength(2);
  });

  it("reads every platform of an OCI image, and says which are not in it", async () => {
    const whole = await drop(ociArchive("example.com/app:1", ["linux/amd64", "linux/arm64"]));
    expect(whole.images[0]).toMatchObject({
      names: ["example.com/app:1"],
      platforms: ["linux/amd64", "linux/arm64"],
      missingPlatforms: [],
    });
    const partial = await drop(ociArchive("example.com/app:1", ["linux/amd64"], ["linux/arm64"]));
    expect(partial.images[0]).toMatchObject({
      platforms: ["linux/amd64"],
      missingPlatforms: ["linux/arm64"],
    });
  });

  it("says so when a file is not an image", async () => {
    await expect(drop(Buffer.from("hello"), "notes.txt")).rejects.toMatchObject({
      name: "ImageArchiveError",
    });
  });
});

describe("pushing", () => {
  it("sends layers, config and manifest, and sends nothing twice", async () => {
    const { fake, id } = await open();
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: ["one", "two"] }]));
    const first = await push(archive, id, "org/base/app");
    expect(first).toMatchObject({ status: "done", progress: 1, blobs: 3, blobsExisting: 0 });
    expect(fake.manifests.has("org/base/app:1")).toBe(true);
    const second = await push(archive, id, "org/base/app", "2");
    expect(second).toMatchObject({ status: "done", blobsExisting: 3, digest: first.digest });
  });

  it("pushes every platform it has", async () => {
    const { fake, id } = await open();
    const body = ociArchive("x/app:1", ["linux/amd64", "linux/arm64"], ["linux/s390x"]);
    expect(await push(await drop(body), id, "x/app")).toMatchObject({ status: "done" });
    const index = JSON.parse(fake.manifests.get("x/app:1")?.body.toString() ?? "{}") as {
      manifests: unknown[];
    };
    expect(index.manifests).toHaveLength(2);
  });

  it("signs in the way Quay asks", async () => {
    const { id } = await open({ quay: AMY }, AMY);
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }]));
    expect(await push(archive, id, "quayorg/app")).toMatchObject({ status: "done" });
  });

  it("says a wrong password is wrong before anything is sent", async () => {
    const { fake, id } = await open({ quay: AMY }, { ...AMY, password: "nope" });
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }]));
    await expect(push(archive, id, "quayorg/app")).rejects.toMatchObject({
      name: "RegistryAuthError",
      message: expect.stringContaining("Invalid Username or Password"),
    });
    expect(fake.blobs.size).toBe(0);
  });

  it("tries again when the registry stumbles", async () => {
    const { id } = await open({ stumbles: 1 });
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: [] }]));
    expect(await push(archive, id, "app")).toMatchObject({ status: "done" });
  }, 10_000);

  it("takes a tag that is in use only when replacing is armed and asked for", async () => {
    const { fake, id } = await open();
    const one = await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }]));
    const two = await drop(dockerArchive([{ names: ["app:1"], layers: ["two"] }]));
    await push(one, id, "app");
    const before = fake.manifests.get("app:1");
    await expect(push(two, id, "app")).rejects.toMatchObject({ name: "TagExistsError" });
    await expect(push(two, id, "app", "1", true)).rejects.toMatchObject({
      name: "ReadOnlyModeError",
    });
    setDestructiveAllowed(true);
    expect(await push(two, id, "app", "1", true)).toMatchObject({ status: "done" });
    expect(fake.manifests.get("app:1")).not.toBe(before);
  });

  it("sends nothing in read-only mode", async () => {
    const { fake, id } = await open();
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }]));
    setReadOnly(true);
    await expect(push(archive, id, "app")).rejects.toMatchObject({ name: "ReadOnlyModeError" });
    expect(fake.requests).toEqual([]);
  });
});

describe("looking around a registry", () => {
  it("lists repositories and tags from any registry, and opens an image", async () => {
    const { id } = await open();
    const archive = await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }]));
    await push(archive, id, "base/app");
    await push(archive, id, "tools/app");
    const all = await listRepositories({ connection: id, namespace: "" });
    expect(all.repositories.map(({ name }) => name)).toEqual(["base/app", "tools/app"]);
    const some = await listRepositories({ connection: id, namespace: "base" });
    expect(some.repositories.map(({ name }) => name)).toEqual(["base/app"]);
    const tags = await listTags({ connection: id, repository: "base/app" });
    expect(tags).toMatchObject({ detailed: false, tags: [{ name: "1" }] });
    const image = await inspectImage({ connection: id, repository: "base/app", reference: "1" });
    expect(image.platforms).toHaveLength(1);
    expect(image.platforms[0]).toMatchObject({
      platform: "linux/amd64",
      command: ["sh"],
      env: ["A=1"],
    });
  });

  it("adds what Quay's own API knows", async () => {
    const login = { ...AMY, apiToken: "oauth" };
    const { id } = await open({ quay: login }, login);
    await push(
      await drop(dockerArchive([{ names: ["app:1"], layers: ["one"] }])),
      id,
      "quayorg/app",
    );
    const list = await listRepositories({ connection: id, namespace: "" });
    expect(list.namespaces).toEqual(["amy", "quayorg"]);
    expect(list.repositories).toEqual([
      {
        name: "quayorg/app",
        description: "# Made by faws",
        isPublic: true,
        modifiedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    const tags = await listTags({ connection: id, repository: "quayorg/app" });
    expect(tags).toMatchObject({ detailed: true, tags: [{ name: "1", size: 1234 }] });
  });

  it("explains a registry that keeps no list", async () => {
    const { id } = await open({ noCatalog: true });
    const list = await listRepositories({ connection: id, namespace: "" });
    expect(list.repositories).toEqual([]);
    expect(list.note).toMatch(/Open one by its name/);
  });
});

describe("saving a registry", () => {
  it("keeps the password out of what is returned, and forgets it with the registry", async () => {
    const { id } = await open({}, AMY);
    expect(await caller.credentials()).toEqual([{ id, hasPassword: true, hasApiToken: false }]);
    const again = await caller.save({ id, name: "Renamed", host: "quay.io", username: "amy" });
    expect(JSON.stringify(again)).not.toContain("secret");
    expect((await caller.credentials())[0]?.hasPassword).toBe(true);
    await caller.remove({ id });
    expect(await caller.credentials()).toEqual([]);
  });
});
