/**
 * A Cargo registry in memory: a sparse index, publishing and downloads, strict
 * about the protocol so that cargo itself can use what was published to it.
 */
import { createHash } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeCargoRegistry {
  readonly url: string;
  readonly crates: ReadonlyMap<string, readonly PublishedCrate[]>;
  /** Names and versions in the order they arrived. */
  readonly published: string[];
  close(): Promise<void>;
}

export interface PublishedCrate {
  readonly meta: Record<string, unknown>;
  readonly file: Buffer;
}

export async function startFakeCargoRegistry(
  options: { token?: string; authRequired?: boolean; port?: number } = {},
): Promise<FakeCargoRegistry> {
  const crates = new Map<string, PublishedCrate[]>();
  const published: string[] = [];
  let base = "";

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const { pathname } = new URL(req.url ?? "/", base);
      const allowed = options.token === undefined || req.headers.authorization === options.token;

      if (req.method === "PUT" && pathname === "/api/v1/crates/new") {
        if (!allowed) return json(403, { errors: [{ detail: "must be logged in" }] });
        const body = Buffer.concat(chunks);
        const metaLength = body.readUInt32LE(0);
        const meta = JSON.parse(body.toString("utf8", 4, 4 + metaLength)) as Record<
          string,
          unknown
        >;
        const fileLength = body.readUInt32LE(4 + metaLength);
        const file = body.subarray(8 + metaLength);
        if (file.length !== fileLength) return json(400, { errors: [{ detail: "bad length" }] });
        const name = String(meta["name"]);
        crates.set(name, [...(crates.get(name) ?? []), { meta, file }]);
        published.push(`${name}@${String(meta["vers"])}`);
        return json(200, { warnings: { invalid_categories: [], invalid_badges: [], other: [] } });
      }
      if (options.authRequired && !allowed) return json(401, { errors: [{ detail: "sign in" }] });
      if (pathname === "/config.json") {
        return json(200, {
          dl: `${base}/dl/{crate}/{version}`,
          api: base,
          ...(options.authRequired ? { "auth-required": true } : {}),
        });
      }
      const download = /^\/dl\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (download) {
        const found = crates.get(download[1] ?? "")?.find((c) => c.meta["vers"] === download[2]);
        if (!found) return json(404, {});
        res.writeHead(200);
        return res.end(found.file);
      }
      const name = pathname.split("/").at(-1) ?? "";
      const all = crates.get(name);
      if (!all) return json(404, {});
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(all.map((crate) => `${JSON.stringify(indexLine(crate))}\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    crates,
    published,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The index says `req` and `package` where the publish API said `version_req` and an alias. */
function indexLine({ meta, file }: PublishedCrate) {
  return {
    name: meta["name"],
    vers: meta["vers"],
    deps: (meta["deps"] as Array<Record<string, unknown>>).map((dep) => ({
      name: dep["explicit_name_in_toml"] ?? dep["name"],
      req: dep["version_req"],
      features: dep["features"],
      optional: dep["optional"],
      default_features: dep["default_features"],
      target: dep["target"],
      kind: dep["kind"],
      registry: dep["registry"],
      package: dep["explicit_name_in_toml"] ? dep["name"] : null,
    })),
    cksum: createHash("sha256").update(file).digest("hex"),
    features: meta["features"],
    yanked: false,
  };
}
