/**
 * A small stand in for an OpenShift API server and its OAuth server on one
 * loopback port, enough to drive every login flow end to end: discovery, the
 * challenging client, the browser client with PKCE, token checks, expiry
 * lookups, revocation, projects, and a pod list.
 */
import { createHash, randomBytes } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { createWebSocketStream, WebSocketServer } from "ws";

import { type FakeScreenInput, serveFakeScreen } from "./fakeScreen.ts";
import { FakeWorkspace, groupList, resourceList } from "./fakeWorkspace.ts";

export interface FakeOpenShiftOptions {
  readonly users?: Readonly<Record<string, string>>;
  readonly pkce?: boolean;
  /** Seconds a token lasts. */
  readonly tokenLifetime?: number;
  readonly projects?: readonly string[];
  /** Answer 404 at discovery, as a plain Kubernetes API server does. */
  readonly plainKubernetes?: boolean;
  readonly pods?: number;
  /** Serve builds, image streams and virtual machines in this namespace. */
  readonly workspace?: string;
  /**
   * What a login with a role in one namespace meets: listing namespaces, cluster
   * versions and everything in another namespace is refused.
   */
  readonly onlyNamespace?: string;
  /** Refuse the projects list as well, which OpenShift can be set up to do. */
  readonly projectsForbidden?: boolean;
  readonly kubernetesVersion?: string;
  readonly clusterVersion?: string;
  /** Serves a machine's screen in place of the built in picture. */
  readonly screen?: (stream: Duplex) => void;
  /** A fixed port, for a server that must keep its address across restarts; any free one otherwise. */
  readonly port?: number;
  /** Serve https with this key and certificate instead of plain http. */
  readonly tls?: { readonly key: string; readonly cert: string };
}

export interface FakeOpenShift {
  readonly url: string;
  /** Tokens the server currently honours, by token. */
  readonly tokens: Map<string, { user: string; created: string }>;
  readonly revoked: string[];
  /** Every request's method and path, for asserting what was asked. */
  readonly requests: string[];
  readonly workspace: FakeWorkspace | null;
  /** What was typed and clicked on the machines' screens. */
  readonly input: FakeScreenInput;
  issueToken(user: string): string;
  close(): Promise<void>;
}

function objectName(token: string): string {
  return `sha256~${createHash("sha256").update(token.slice("sha256~".length)).digest("base64url")}`;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function startFakeOpenShift(
  options: FakeOpenShiftOptions = {},
): Promise<FakeOpenShift> {
  const users = options.users ?? { alice: "wonderland" };
  const tokens = new Map<string, { user: string; created: string }>();
  const codes = new Map<
    string,
    { user: string; client: string; challenge: string | null; redirect: string }
  >();
  const revoked: string[] = [];
  const requests: string[] = [];
  let base = "";

  const issueToken = (user: string) => {
    const token = `sha256~${randomBytes(24).toString("base64url")}`;
    tokens.set(token, { user, created: new Date().toISOString() });
    return token;
  };
  const bearerUser = (req: http.IncomingMessage) => {
    const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    return match?.[1]
      ? tokens.get(match[1])
        ? { token: match[1], ...tokens.get(match[1])! }
        : null
      : null;
  };
  const unauthorized = (res: http.ServerResponse) =>
    json(res, 401, { kind: "Status", status: "Failure", reason: "Unauthorized", code: 401 });

  const forbidden = (res: http.ServerResponse, path: string) =>
    json(res, 403, {
      kind: "Status",
      apiVersion: "v1",
      status: "Failure",
      reason: "Forbidden",
      message: `User cannot ask for ${path}`,
      code: 403,
    });
  const workspace = options.workspace ? new FakeWorkspace(options.workspace) : null;

  const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", base);
    requests.push(`${req.method} ${url.pathname}`);
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      route(req, res, url, body);
    });
  };
  const server = options.tls ? https.createServer(options.tls, handle) : http.createServer(handle);

  const input: FakeScreenInput = { keys: [], clicks: [] };
  const screens = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => (offered.has("plain.kubevirt.io") ? "plain.kubevirt.io" : false),
  });
  server.on("upgrade", (req, socket, head) => {
    const { pathname } = new URL(req.url ?? "/", base);
    requests.push(`SCREEN ${pathname}`);
    const refuse = (code: number, message: string) => {
      const body = JSON.stringify({ kind: "Status", status: "Failure", code, message });
      socket.end(
        `HTTP/1.1 ${code} No\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
    };
    const [, namespace, name = ""] =
      /^\/apis\/subresources\.kubevirt\.io\/v1\/namespaces\/([^/]+)\/virtualmachineinstances\/([^/]+)\/vnc$/.exec(
        pathname,
      ) ?? [];
    if (!bearerUser(req)) return refuse(401, "Unauthorized");
    if (namespace !== options.workspace) return refuse(403, `User cannot ask for ${pathname}`);
    if (!workspace?.runs(name)) {
      return refuse(404, `virtualmachineinstance.kubevirt.io "${name}" not found`);
    }
    screens.handleUpgrade(req, socket, head, (client) =>
      (options.screen ?? ((stream) => serveFakeScreen(stream, input)))(
        createWebSocketStream(client),
      ),
    );
  });

  function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: string) {
    const path = url.pathname;

    if (path === "/version")
      return json(res, 200, { gitVersion: `v${options.kubernetesVersion ?? "1.31.4"}` });

    // Everything under the API needs a live token, as on a cluster with anonymous access off.
    if (
      (path === "/api" || path.startsWith("/api/") || path.startsWith("/apis")) &&
      !bearerUser(req)
    ) {
      return unauthorized(res);
    }
    if (path === "/api") return json(res, 200, { kind: "APIVersions", versions: ["v1"] });
    if (path === "/apis")
      return json(res, 200, {
        kind: "APIGroupList",
        apiVersion: "v1",
        groups: workspace ? groupList() : [],
      });
    const discovery = workspace && /^\/apis\/([^/]+)\/v1$/.exec(path)?.[1];
    if (discovery) return json(res, 200, resourceList(discovery));

    const wanted = /\/namespaces\/([^/]+)\//.exec(path)?.[1];
    if (
      options.onlyNamespace &&
      (path === "/api/v1/namespaces" ||
        path.startsWith("/apis/config.openshift.io/") ||
        (wanted && wanted !== options.onlyNamespace))
    ) {
      return forbidden(res, path);
    }
    const inWorkspace =
      /^\/apis\/([^/]+)\/v1\/namespaces\/([^/]+)\/(.+)$/.exec(path) ??
      /^\/api\/()v1\/namespaces\/([^/]+)\/(secrets(?:\/.+)?)$/.exec(path);
    if (workspace && inWorkspace) {
      const [, group = "", namespace, rest = ""] = inWorkspace;
      if (namespace !== workspace.namespace) {
        return json(res, 200, { kind: "List", apiVersion: "v1", items: [] });
      }
      const answer = workspace.handle(req.method ?? "GET", group, rest, body);
      if (typeof answer === "string") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        return res.end(answer);
      }
      if (answer) return json(res, answer.status, answer.body);
    }
    if (workspace && path === "/apis/config.openshift.io/v1/clusterversions") {
      const version = options.clusterVersion ?? "4.20.3";
      return json(res, 200, {
        kind: "ClusterVersionList",
        apiVersion: "config.openshift.io/v1",
        items: [
          {
            kind: "ClusterVersion",
            apiVersion: "config.openshift.io/v1",
            metadata: { name: "version" },
            status: { desired: { version }, history: [{ state: "Completed", version }] },
          },
        ],
      });
    }
    if (path === "/api/v1") {
      return json(res, 200, {
        kind: "APIResourceList",
        groupVersion: "v1",
        resources: [
          {
            name: "namespaces",
            singularName: "namespace",
            namespaced: false,
            kind: "Namespace",
            verbs: ["get", "list"],
          },
          {
            name: "pods",
            singularName: "pod",
            namespaced: true,
            kind: "Pod",
            verbs: ["get", "list"],
            shortNames: ["po"],
          },
          {
            name: "secrets",
            singularName: "secret",
            namespaced: true,
            kind: "Secret",
            verbs: ["get", "list", "create", "patch"],
          },
        ],
      });
    }

    if (path === "/.well-known/oauth-authorization-server") {
      if (options.plainKubernetes) return json(res, 404, {});
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        code_challenge_methods_supported: options.pkce === false ? [] : ["plain", "S256"],
      });
    }

    if (path === "/oauth/authorize") {
      const client = url.searchParams.get("client_id") ?? "";
      const challenge = url.searchParams.get("code_challenge");
      if (client === "openshift-challenging-client") {
        if (req.headers["x-csrf-token"] !== "1") return json(res, 400, { error: "csrf" });
        const match = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
        const [user, password] = match?.[1]
          ? Buffer.from(match[1], "base64").toString().split(":")
          : [];
        if (!user || users[user] === undefined || users[user] !== password) {
          res.writeHead(401, { "WWW-Authenticate": 'Basic realm="openshift"' });
          return res.end();
        }
        const code = randomBytes(12).toString("hex");
        const redirect = `${base}/oauth/token/implicit`;
        codes.set(code, { user, client, challenge, redirect });
        res.writeHead(302, { Location: `${redirect}?code=${code}&state=` });
        return res.end();
      }
      if (client === "openshift-cli-client") {
        // A real server shows a login page here; the fake signs in as the first user.
        const redirect = url.searchParams.get("redirect_uri") ?? "";
        if (!/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect)) {
          return json(res, 400, { error: "invalid_redirect" });
        }
        const user = Object.keys(users)[0] ?? "alice";
        const code = randomBytes(12).toString("hex");
        codes.set(code, { user, client, challenge, redirect });
        const target = new URL(redirect);
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state") ?? "");
        res.writeHead(302, { Location: target.toString() });
        return res.end();
      }
      return json(res, 400, { error: "unauthorized_client" });
    }

    if (path === "/oauth/token" && req.method === "POST") {
      const form = new URLSearchParams(body);
      const entry = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const clientAuth = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
      const clientId = clientAuth?.[1]
        ? Buffer.from(clientAuth[1], "base64").toString().split(":")[0]
        : form.get("client_id");
      if (!entry || entry.client !== clientId || entry.redirect !== form.get("redirect_uri")) {
        return json(res, 400, { error: "invalid_grant" });
      }
      if (entry.challenge) {
        const verifier = form.get("code_verifier") ?? "";
        const expected = createHash("sha256").update(verifier).digest("base64url");
        if (expected !== entry.challenge)
          return json(res, 400, { error: "invalid_grant", error_description: "PKCE" });
      }
      return json(res, 200, {
        access_token: issueToken(entry.user),
        token_type: "Bearer",
        expires_in: options.tokenLifetime ?? 86400,
      });
    }

    if (path === "/oauth/token/request") return json(res, 200, { page: "token request" });

    if (path === "/apis/user.openshift.io/v1/users/~") {
      const who = bearerUser(req);
      return who ? json(res, 200, { metadata: { name: who.user } }) : unauthorized(res);
    }

    if (path === "/apis/project.openshift.io/v1/projects") {
      if (!bearerUser(req)) return unauthorized(res);
      if (options.projectsForbidden) return forbidden(res, path);
      return json(res, 200, {
        kind: "ProjectList",
        apiVersion: "project.openshift.io/v1",
        items: (options.projects ?? ["payments", "default"]).map((name) => ({
          kind: "Project",
          apiVersion: "project.openshift.io/v1",
          metadata: { name },
          status: { phase: "Active" },
        })),
      });
    }

    const tokenObject =
      /^\/apis\/oauth\.openshift\.io\/v1\/(useroauthaccesstokens|oauthaccesstokens)\/(.+)$/.exec(
        path,
      );
    if (tokenObject) {
      const who = bearerUser(req);
      if (!who) return unauthorized(res);
      const name = decodeURIComponent(tokenObject[2] ?? "");
      if (name !== objectName(who.token)) return json(res, 404, {});
      if (req.method === "DELETE") {
        tokens.delete(who.token);
        revoked.push(who.token);
        return json(res, 200, { kind: "Status", status: "Success" });
      }
      return json(res, 200, {
        metadata: { name, creationTimestamp: who.created },
        expiresIn: options.tokenLifetime ?? 86400,
        userName: who.user,
      });
    }

    if (path === "/apis/authentication.k8s.io/v1/selfsubjectreviews" && req.method === "POST") {
      const who = bearerUser(req);
      return who
        ? json(res, 201, { status: { userInfo: { username: who.user } } })
        : unauthorized(res);
    }

    if (path === "/api/v1/namespaces") {
      if (!bearerUser(req)) return unauthorized(res);
      return json(res, 200, {
        apiVersion: "v1",
        kind: "NamespaceList",
        items: (options.projects ?? ["payments", "default"]).map((name) => ({
          apiVersion: "v1",
          kind: "Namespace",
          metadata: { name, creationTimestamp: "2026-01-01T00:00:00Z" },
          status: { phase: "Active" },
        })),
      });
    }

    const pods = /^\/api\/v1\/namespaces\/([^/]+)\/pods$/.exec(path);
    if (pods) {
      if (!bearerUser(req)) return unauthorized(res);
      return json(res, 200, {
        apiVersion: "v1",
        kind: "PodList",
        items: Array.from({ length: options.pods ?? 3 }, (_, index) => ({
          apiVersion: "v1",
          kind: "Pod",
          metadata: {
            name: `api-${index}`,
            namespace: pods[1],
            creationTimestamp: "2026-01-01T00:00:00Z",
          },
          spec: { nodeName: "node-1", containers: [{ name: "app" }] },
          status: {
            phase: "Running",
            podIP: `10.0.0.${index + 1}`,
            containerStatuses: [
              { name: "app", image: "app:1", ready: true, restartCount: 0, state: { running: {} } },
            ],
          },
        })),
      });
    }

    return json(res, 404, { kind: "Status", code: 404 });
  }

  await new Promise<void>((resolve) =>
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve()),
  );
  base = `${options.tls ? "https" : "http"}://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base,
    tokens,
    revoked,
    requests,
    workspace,
    input,
    issueToken,
    close: () =>
      new Promise((resolve) => {
        for (const client of screens.clients) client.terminate();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
