/**
 * An image registry in memory. It is as strict as Quay about what matters: a
 * blob has to match its digest, and a manifest is refused while anything it
 * names is missing. It can sign people in the way Quay does and answer for the
 * parts of Quay's own API that faws reads.
 */
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import { digestOf } from "./files.ts";

export interface FakeImageRegistry {
  readonly host: string;
  readonly blobs: ReadonlyMap<string, Buffer>;
  /** By `repository:tag` and `repository@digest`. */
  readonly manifests: ReadonlyMap<string, { body: Buffer; type: string }>;
  readonly requests: string[];
  close(): Promise<void>;
}

export interface FakeImageRegistryOptions {
  /** Behave as Quay, with one account: its name and password. */
  readonly quay?: {
    readonly username: string;
    readonly password: string;
    readonly apiToken?: string;
  };
  /** Answer the repository list with a refusal, as Docker Hub does. */
  readonly noCatalog?: boolean;
  /** Refuse this many uploads with a 503 before taking any. */
  readonly stumbles?: number;
  readonly port?: number;
}

export async function startFakeImageRegistry(
  options: FakeImageRegistryOptions = {},
): Promise<FakeImageRegistry> {
  const blobs = new Map<string, Buffer>();
  const manifests = new Map<string, { body: Buffer; type: string }>();
  const uploads = new Map<string, Buffer>();
  const requests: string[] = [];
  let stumbles = options.stumbles ?? 0;
  let origin = "";
  const { quay } = options;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => answer(req, res, Buffer.concat(chunks)));
  });

  function answer(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
    const url = new URL(req.url ?? "/", origin);
    const path = url.pathname;
    const method = req.method ?? "GET";
    requests.push(`${method} ${path}`);
    const reply = (status: number, content?: unknown, headers: http.OutgoingHttpHeaders = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(
        Buffer.isBuffer(content) ? content : content === undefined ? "" : JSON.stringify(content),
      );
    };
    const problem = (status: number, code: string, message: string, headers = {}) =>
      reply(status, { errors: [{ code, message }] }, headers);

    if (quay && path === "/v2/auth") {
      const basic = Buffer.from(`${quay.username}:${quay.password}`).toString("base64");
      if (req.headers.authorization && req.headers.authorization !== `Basic ${basic}`) {
        return problem(401, "UNAUTHORIZED", "Invalid Username or Password");
      }
      const scope = url.searchParams.get("scope") ?? "";
      const push = req.headers.authorization !== undefined && scope.includes("push");
      return reply(200, { token: push ? "push" : "pull" });
    }
    if (quay && path.startsWith("/api/v1/")) return quayApi(req, url, reply);
    if (quay && !req.headers.authorization) {
      return problem(401, "UNAUTHORIZED", "access to the requested resource is not authorized", {
        "www-authenticate": `Bearer realm="${origin}/v2/auth",service="${url.host}"`,
      });
    }
    const writes = method !== "GET" && method !== "HEAD";
    if (quay && writes && req.headers.authorization !== "Bearer push") {
      return problem(403, "DENIED", "you may not push here");
    }

    if (path === "/v2/") return reply(200, {});
    if (path === "/v2/_catalog") {
      if (options.noCatalog) return problem(401, "UNAUTHORIZED", "no catalog");
      const names = [...new Set([...manifests.keys()].map((key) => key.split(/[:@]/)[0]))];
      return reply(200, { repositories: names.toSorted() });
    }
    const tags = /^\/v2\/(.+)\/tags\/list$/.exec(path);
    if (tags) {
      const prefix = `${tags[1]}:`;
      const names = [...manifests.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
      return names.length > 0
        ? reply(200, { name: tags[1], tags: names })
        : problem(404, "NAME_UNKNOWN", "repository not known");
    }

    const upload = /^\/v2\/(.+)\/blobs\/uploads\/(.*)$/.exec(path);
    if (upload) {
      if (method === "POST") {
        if (stumbles > 0) {
          stumbles -= 1;
          return problem(503, "UNAVAILABLE", "try again");
        }
        const id = crypto.randomUUID();
        uploads.set(id, Buffer.alloc(0));
        return reply(202, undefined, { location: `/v2/${upload[1]}/blobs/uploads/${id}?state=1` });
      }
      const id = upload[2] ?? "";
      const so = uploads.get(id);
      if (!so) return problem(404, "BLOB_UPLOAD_UNKNOWN", "no such upload");
      const content = Buffer.concat([so, body]);
      if (method === "PATCH") {
        uploads.set(id, content);
        return reply(202, undefined, { location: req.url });
      }
      const digest = url.searchParams.get("digest") ?? "";
      if (digestOf(content) !== digest) return problem(400, "DIGEST_INVALID", "digest mismatch");
      blobs.set(digest, content);
      uploads.delete(id);
      return reply(201, undefined, { location: `/v2/${upload[1]}/blobs/${digest}` });
    }

    const blob = /^\/v2\/.+\/blobs\/(sha256:[0-9a-f]+)$/.exec(path);
    if (blob) {
      const content = blobs.get(blob[1] ?? "");
      return content ? reply(200, content) : problem(404, "BLOB_UNKNOWN", "blob unknown");
    }

    const manifest = /^\/v2\/(.+)\/manifests\/([^/]+)$/.exec(path);
    if (manifest) {
      const [, repository = "", reference = ""] = manifest;
      const key = (name: string) => `${repository}${name.includes(":") ? "@" : ":"}${name}`;
      if (method === "PUT") {
        const parsed = JSON.parse(body.toString()) as {
          config?: { digest: string };
          layers?: Array<{ digest: string }>;
          manifests?: Array<{ digest: string }>;
        };
        const needs = [...(parsed.config ? [parsed.config] : []), ...(parsed.layers ?? [])];
        if (
          needs.some(({ digest }) => !blobs.has(digest)) ||
          parsed.manifests?.some(({ digest }) => !manifests.has(key(digest)))
        ) {
          return problem(400, "MANIFEST_BLOB_UNKNOWN", "blob unknown to registry");
        }
        const stored = { body, type: req.headers["content-type"] ?? "" };
        const digest = digestOf(body);
        manifests.set(key(reference), stored).set(key(digest), stored);
        return reply(201, undefined, { "docker-content-digest": digest });
      }
      const stored = manifests.get(key(reference));
      if (!stored) return problem(404, "MANIFEST_UNKNOWN", "manifest unknown");
      return reply(200, stored.body, {
        "content-type": stored.type,
        "docker-content-digest": digestOf(stored.body),
      });
    }
    problem(404, "NOT_FOUND", "no such page");
  }

  function quayApi(
    req: http.IncomingMessage,
    url: URL,
    reply: (status: number, content?: unknown) => void,
  ): void {
    const withToken =
      quay?.apiToken !== undefined && req.headers.authorization === `Bearer ${quay.apiToken}`;
    if (req.headers.authorization && !withToken) return reply(401, { message: "Invalid token" });
    if (url.pathname === "/api/v1/user/") {
      return reply(200, { username: "amy", organizations: [{ name: "quayorg" }] });
    }
    if (url.pathname === "/api/v1/repository") {
      if (!withToken && url.searchParams.get("public") !== "true") return reply(401, {});
      const namespace = url.searchParams.get("namespace") ?? "";
      const names = new Set(
        [...manifests.keys()]
          .map((key) => key.split(/[:@]/)[0] ?? "")
          .filter((name) => name.startsWith(`${namespace}/`)),
      );
      return reply(200, {
        repositories: [...names].map((name) => ({
          namespace,
          name: name.slice(namespace.length + 1),
          description: "# Made by faws",
          is_public: true,
          last_modified: 1_767_225_600,
        })),
      });
    }
    const repository = /^\/api\/v1\/repository\/(.+)\/tag\/$/.exec(url.pathname)?.[1];
    if (repository) {
      const tags = [...manifests]
        .filter(([key]) => key.startsWith(`${repository}:`))
        .map(([key, { body }]) => ({
          name: key.slice(repository.length + 1),
          manifest_digest: digestOf(body),
          size: 1234,
          last_modified: "Thu, 01 Jan 2026 00:00:00 -0000",
          start_ts: 1_767_225_600,
          is_manifest_list: false,
        }));
      return reply(200, { tags, page: 1, has_additional: false });
    }
    return reply(404, {});
  }

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  origin = `http://${host}`;
  return {
    host,
    blobs,
    manifests,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
