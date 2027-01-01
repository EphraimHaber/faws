import * as fs from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";

import type { PackageEcosystem } from "@faws/contracts";
import { setReadOnly } from "@faws/kit/guard";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryRegistryStores, registerRegistryStores } from "../stores.ts";
import { startFakeCargoRegistry } from "../testing/fakeCargoRegistry.ts";
import { crate, type Entry, npmPackage, tar, tgz, wheel, zip } from "../testing/files.ts";
import { indexPath, publishMetadata } from "./cargo.ts";
import { tagFor } from "./npm.ts";
import { packagesRouter } from "./packages.router.ts";
import { closePackagePublishes, inOrder } from "./publishes.ts";
import { anchors, normalized, uploadAddress, versionOf } from "./pypi.ts";
import { findStaged, listStaged, receivePackages } from "./staging.ts";
import { compareVersions, newestFirst } from "./versions.ts";

const caller = packagesRouter.createCaller({});
const savedDir = process.env["FAWS_DATA_DIR"];
const closing: Array<() => Promise<unknown>> = [];
let dir = "";

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "faws-packages-"));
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
  await closePackagePublishes();
  for (const close of closing.splice(0)) await close();
});

const drop = (body: Buffer, name: string) => receivePackages(Readable.from([body]), name);
const named = (list: ReadonlyArray<{ name: string; version: string }>) =>
  list.map(({ name, version }) => `${name}@${version}`);

/** A server answering with what `reply` returns, and everything it was sent. */
async function serve(
  reply: (request: { method: string; path: string; body: Buffer; auth: string }) => {
    status?: number;
    body?: unknown;
  },
) {
  const requests: Array<{ method: string; path: string; body: Buffer; auth: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const request = {
        method: req.method ?? "",
        path: req.url ?? "",
        body: Buffer.concat(chunks),
        auth: req.headers.authorization ?? "",
      };
      requests.push(request);
      const { status = 200, body = {} } = reply(request);
      const html = typeof body === "string";
      res.writeHead(status, { "content-type": html ? "text/html" : "application/json" });
      res.end(html ? body : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

async function publishAll(ecosystem: PackageEcosystem, url: string, token?: string) {
  const { id } = await caller.save({
    name: "Test",
    ecosystem,
    url,
    ...(token ? { token } : {}),
  });
  await caller.publish({ items: listStaged().map((item) => ({ package: item.id, registry: id })) });
  await vi.waitFor(async () => {
    if ((await caller.publishes()).some((entry) => !entry.finishedAt)) throw new Error("going");
  });
  return { id, results: await caller.publishes() };
}

describe("finding packages in what was dropped", () => {
  it("tells npm, Cargo and Python packages apart", async () => {
    await drop(npmPackage("@shop/ui", "1.0.0"), "ui.tgz");
    await drop(crate("prices", "0.2.0"), "prices-0.2.0.crate");
    await drop(wheel("shop", "3.1"), "shop-3.1-py3-none-any.whl");
    await drop(
      tgz([["shop-3.1/PKG-INFO", "Metadata-Version: 2.1\nName: shop\nVersion: 3.1\n\n"]]),
      "shop-3.1.tar.gz",
    );
    expect(listStaged().map(({ ecosystem, kind, name }) => [ecosystem, kind, name])).toEqual([
      ["npm", expect.any(String), "@shop/ui"],
      ["cargo", expect.any(String), "prices"],
      ["pypi", "wheel", "shop"],
      ["pypi", "sdist", "shop"],
    ]);
  });

  it("looks inside zips, and zips in zips", async () => {
    const inner = zip([
      ["npm/a-1.0.0.tgz", npmPackage("a", "1.0.0")],
      ["cargo/b-1.0.0.crate", crate("b", "1.0.0")],
    ]);
    const answer = await drop(
      zip([
        ["all/inner.zip", inner],
        ["all/more.tar", tar([["c-2.0.0.tgz", npmPackage("c", "2.0.0")]])],
        ["all/README.md", "hello"],
      ]),
      "drop/everything.zip",
    );
    expect(named(answer.packages).toSorted()).toEqual(["a@1.0.0", "b@1.0.0", "c@2.0.0"]);
    expect(answer.packages[0]?.path).toContain("everything.zip");
    expect(answer.skipped).toEqual([]);
  });

  it("carries on past a broken one, and says what was wrong with it", async () => {
    const entries: Entry[] = [
      ["bad.tgz", "not a tar"],
      ["good.tgz", npmPackage("good", "1.0.0")],
    ];
    const answer = await drop(zip(entries), "mixed.zip");
    expect(named(answer.packages)).toEqual(["good@1.0.0"]);
    expect(answer.skipped).toHaveLength(1);
    expect(answer.skipped[0]?.path).toContain("bad.tgz");
  });

  it("explains a source folder that was never packed", async () => {
    const answer = await drop(zip([["app/package.json", "{}"]]), "app.zip");
    expect(answer.packages).toEqual([]);
    expect(answer.skipped[0]?.reason).toContain("npm pack");
  });
});

describe("publishing", () => {
  it("sends npm what npm publish would, once", async () => {
    const stored = new Map<string, unknown>();
    const npm = await serve(({ method, path: url, body }) => {
      if (method === "PUT") {
        stored.set(url, JSON.parse(body.toString()));
        return { status: 201 };
      }
      const doc = stored.get(url);
      return doc ? { body: doc } : { status: 404 };
    });
    await drop(npmPackage("@shop/ui", "1.0.0", { description: "Buttons" }), "ui.tgz");
    const { results, id } = await publishAll("npm", npm.url, "token");
    expect(results.map((entry) => entry.status)).toEqual(["done"]);
    const put = npm.requests.find((request) => request.method === "PUT");
    expect(put).toMatchObject({ path: "/@shop%2Fui", auth: "Bearer token" });
    expect(JSON.parse(put?.body.toString() ?? "")).toMatchObject({
      name: "@shop/ui",
      "dist-tags": { latest: "1.0.0" },
      versions: { "1.0.0": { description: "Buttons", dist: { shasum: expect.any(String) } } },
      _attachments: { "@shop/ui-1.0.0.tgz": { content_type: "application/octet-stream" } },
    });

    await caller.publish({ items: [{ package: listStaged()[0]?.id ?? "", registry: id }] });
    await vi.waitFor(async () =>
      expect((await caller.publishes()).map((entry) => entry.status)).toEqual(["exists"]),
    );
  });

  it("publishes crates after the ones they need", async () => {
    const cargo = await startFakeCargoRegistry({ token: "tok" });
    closing.push(cargo.close);
    await drop(crate("app", "1.0.0", ["middle", "serde"]), "app-1.0.0.crate");
    await drop(crate("middle", "1.0.0", ["base"]), "middle-1.0.0.crate");
    await drop(crate("base", "1.1.0"), "base-1.1.0.crate");
    await drop(crate("base", "1.0.0"), "base-1.0.0.crate");
    const { results } = await publishAll("cargo", cargo.url, "tok");
    expect(results.every((entry) => entry.status === "done")).toBe(true);
    expect(cargo.published).toEqual(["base@1.0.0", "base@1.1.0", "middle@1.0.0", "app@1.0.0"]);
  });

  it("stops at the first refused sign in instead of trying it for every package", async () => {
    const pypi = await serve(({ method }) =>
      method === "POST" ? { status: 401, body: "Invalid token" } : { status: 404 },
    );
    for (let index = 0; index < 30; index += 1) {
      await drop(wheel(`p${index}`, "1.0"), `p${index}-1.0-py3-none-any.whl`);
    }
    const { results } = await publishAll("pypi", `${pypi.url}/simple/`, "bad");
    expect(results.every((entry) => entry.status === "failed")).toBe(true);
    expect(pypi.requests.filter(({ method }) => method === "POST").length).toBeLessThan(30);
  });

  it("sends nothing in read-only mode, or to a registry for something else", async () => {
    await drop(npmPackage("a", "1.0.0"), "a.tgz");
    const { id } = await caller.save({ name: "C", ecosystem: "cargo", url: "http://127.0.0.1:9" });
    const items = [{ package: listStaged()[0]?.id ?? "", registry: id }];
    await expect(caller.publish({ items })).rejects.toThrow(/cannot go to C/);
    setReadOnly(true);
    await expect(caller.publish({ items })).rejects.toThrow(/read-only/i);
  });
});

describe("the order things are published in", () => {
  it("survives crates that need each other", async () => {
    await drop(crate("a", "1.0.0", ["b"]), "a-1.0.0.crate");
    await drop(crate("b", "1.0.0", ["a"]), "b-1.0.0.crate");
    const [chain] = inOrder(listStaged().map((item) => findStaged(item.id)));
    expect(chain).toHaveLength(2);
  });
});

describe("npm's tags", () => {
  it("only ever moves latest forward", () => {
    expect(tagFor("1.0.0", undefined)).toBe("latest");
    expect(tagFor("2.0.0", "1.9.0")).toBe("latest");
    expect(tagFor("1.9.0", "2.0.0")).toBe("release-1.9");
    expect(tagFor("2.0.0-beta.1", "1.0.0")).toBe("beta");
    expect(tagFor("2.0.0-1", undefined)).toBe("next");
    expect(tagFor("1.0.0", "2.0.0-rc.1")).toBe("latest");
  });
});

describe("Cargo's index", () => {
  it("files crates the way cargo looks for them", () => {
    expect(["a", "io", "syn", "Serde"].map(indexPath)).toEqual([
      "1/a",
      "2/io",
      "3/s/syn",
      "se/rd/serde",
    ]);
  });

  it("names a dependency's registry only when it is another one", () => {
    const manifest = {
      package: { name: "app", version: "1.0.0" },
      dependencies: {
        serde: "1",
        mine: { version: "1", "registry-index": "sparse+https://crates.example.com/index/" },
      },
    };
    const registries = (holdsCratesIo: boolean) =>
      (
        publishMetadata(manifest, null, {
          registry: "https://crates.example.com/index",
          holdsCratesIo,
        }) as { deps: Array<{ name: string; registry: string | null }> }
      ).deps.map((dep) => [dep.name, dep.registry === null]);
    expect(registries(false)).toEqual([
      ["serde", false],
      ["mine", true],
    ]);
    expect(registries(true)).toEqual([
      ["serde", true],
      ["mine", true],
    ]);
  });
});

describe("PyPI's simple pages", () => {
  it("compares names as PyPI does", () => {
    expect(normalized("Zope.Interface__x")).toBe("zope-interface-x");
    expect(versionOf("zope.interface-5.0.1-cp39-cp39-linux_x86_64.whl", "zope-interface")).toBe(
      "5.0.1",
    );
    expect(versionOf("my-pkg-2.0.tar.gz", "my-pkg")).toBe("2.0");
  });

  it("reads links, with their entities and attributes", () => {
    const [link] = anchors(
      `<a href="../a-1.0.tar.gz#sha256=ab" data-requires-python="&gt;=3.8" data-yanked="">a-1.0.tar.gz</a>`,
    );
    expect(link).toMatchObject({ href: "../a-1.0.tar.gz#sha256=ab", text: "a-1.0.tar.gz" });
    expect(link?.attributes.get("data-requires-python")).toBe(">=3.8");
    expect(link?.attributes.has("data-yanked")).toBe(true);
  });

  it("finds where to upload", () => {
    expect(uploadsTo("https://pypi.org/simple/")).toBe("https://upload.pypi.org/legacy/");
    expect(uploadsTo("https://x.example/simple/", "https://up.example/")).toBe(
      "https://up.example/",
    );
  });
});

const uploadsTo = (url: string, uploadUrl = "") => uploadAddress({ url, uploadUrl });

describe("versions", () => {
  it("puts them in order, prereleases before their release", () => {
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(newestFirst(["1.0.0-rc.1", "2.0", "1.0.0", "1.0.0-beta"], (item) => item)).toEqual([
      "2.0",
      "1.0.0",
      "1.0.0-rc.1",
      "1.0.0-beta",
    ]);
  });
});
