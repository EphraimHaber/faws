/**
 * A virtual machine's screen: the VNC stream KubeVirt serves for each running
 * instance, over a websocket on the Kubernetes API.
 *
 * `kubectl proxy` carries it, so it signs in exactly as every list does, exec
 * plugins and client certificates included, and `virtctl` is not needed. The
 * proxy serves this one path only and lives as long as the screen. Its socket
 * is in a folder only this user can enter; Node cannot dial one on Windows, so
 * there it is a loopback port.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { createLogger } from "@faws/kit/server";
import { WebSocket } from "ws";

import { KubeRequestError, KubeUnauthorizedError } from "./errors.ts";
import { apiPath } from "./request.ts";
import { args, type KubeScope } from "./resources.ts";

const log = createLogger("kube-screen");

/** KubeVirt's name for "the bytes as they are". */
const PROTOCOL = "plain.kubevirt.io";
const PROXY_START_MS = 15_000;
const CONNECT_MS = 30_000;
/** A still screen sends nothing, and the load balancers on the way drop what is idle. */
const KEEPALIVE_MS = 25_000;

export interface VmScreen {
  readonly socket: WebSocket;
  close(): void;
}

export async function openVmScreen(
  scope: KubeScope,
  name: string,
  signal: AbortSignal,
): Promise<VmScreen> {
  const { file, prefix, target } = await args(scope.context, scope.namespace, signal);
  const screenPath = apiPath(
    "subresources.kubevirt.io/v1",
    scope.namespace,
    "virtualmachineinstances",
    name,
    "vnc",
  );
  const proxy = await startProxy(file, prefix, screenPath, signal);
  try {
    const socket = await connect(proxy.address + screenPath, signal, (status, message) =>
      status === 401
        ? new KubeUnauthorizedError({
            context: target.name,
            server: target.server,
            user: target.userName,
          })
        : new KubeRequestError(message),
    );
    const keepalive = setInterval(() => socket.ping(), KEEPALIVE_MS);
    socket.once("close", () => {
      clearInterval(keepalive);
      proxy.stop();
    });
    return { socket, close: () => socket.terminate() };
  } catch (err) {
    proxy.stop();
    throw err;
  }
}

interface Proxy {
  /** What a path is appended to. */
  readonly address: string;
  stop(): void;
}

async function startProxy(
  file: string,
  prefix: readonly string[],
  screenPath: string,
  signal: AbortSignal,
): Promise<Proxy> {
  const dir =
    process.platform === "win32" ? null : await fs.mkdtemp(path.join(os.tmpdir(), "faws-vm-"));
  const socketPath = dir && path.join(dir, "s");
  const child = spawn(
    file,
    [
      ...prefix,
      "proxy",
      socketPath ? `--unix-socket=${socketPath}` : "--port=0",
      `--accept-paths=^${screenPath.replaceAll(".", "\\.")}$`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  const stop = () => {
    child.kill();
    if (dir) void fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    const said = await new Promise<string>((resolve, reject) => {
      let out = "";
      let problem = "";
      const fail = (message: string) => reject(new KubeRequestError(message));
      const timer = setTimeout(() => fail("kubectl proxy did not start in time."), PROXY_START_MS);
      const settle = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        settle();
        reject(new KubeRequestError("The screen was closed before it opened."));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (!out.includes("\n")) return;
        settle();
        resolve(out);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        problem = (problem + chunk.toString()).slice(-4096);
        log.debug({ said: chunk.toString().trim() }, "kubectl proxy");
      });
      child.once("error", (err) => {
        settle();
        fail(err.message);
      });
      child.once("exit", () => {
        settle();
        fail(problem.trim() || "kubectl proxy stopped before it was ready.");
      });
      if (signal.aborted) onAbort();
    });
    if (socketPath) return { address: `ws+unix://${socketPath}:`, stop };
    const port = /:(\d+)\s*$/.exec(said.trim())?.[1];
    if (!port) throw new KubeRequestError(`kubectl proxy did not say where it listens: ${said}`);
    return { address: `ws://127.0.0.1:${port}`, stop };
  } catch (err) {
    stop();
    throw err;
  }
}

function connect(
  address: string,
  signal: AbortSignal,
  refusal: (status: number, message: string) => Error,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address, [PROTOCOL], {
      perMessageDeflate: false,
      handshakeTimeout: CONNECT_MS,
      signal,
    });
    socket.once("open", () => {
      // From here an error is followed by `close`, which is what is acted on.
      socket.on("error", (err) => log.debug({ err }, "screen connection failed"));
      // Nothing is read until the other side is ready for it.
      socket.pause();
      resolve(socket);
    });
    socket.once("error", (err) => reject(new KubeRequestError(err.message)));
    socket.once("unexpected-response", (request, response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => {
        body = (body + chunk.toString()).slice(0, 8192);
      });
      response.on("end", () => {
        request.destroy();
        reject(refusal(response.statusCode ?? 0, statusMessage(body, response.statusCode ?? 0)));
      });
    });
  });
}

/** The API server's own sentence, out of the `Status` object it refuses with. */
function statusMessage(body: string, status: number): string {
  try {
    const { message } = JSON.parse(body) as { message?: unknown };
    if (typeof message === "string" && message) return message;
  } catch {
    // Something on the way answered, not the API server.
  }
  return body.trim().slice(0, 400) || `The server answered ${status} instead of a screen.`;
}
