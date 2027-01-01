/**
 * The websocket a virtual machine's screen is shown over.
 *
 * A raw one beside Socket.IO, because it carries one unframed stream that the
 * VNC client in the page reads itself. The first message says whether the
 * screen could be opened (`KubeScreenGreeting`); everything after is passed on
 * untouched, each side held back when the other is slower.
 *
 * Read-only mode does not apply: like a shell, what is done in it is the
 * person's own doing rather than an operation of this app.
 */
import type { IncomingMessage, Server } from "node:http";
import { pipeline } from "node:stream";

import { KUBE_SCREEN_PATH, kubeScreenQuerySchema, type KubeScreenGreeting } from "@faws/contracts";
import { DomainError } from "@faws/kit";
import { providerDisabledError } from "@faws/kit/server";
import { openVmScreen } from "@faws/provider-kubernetes/server";
import { createWebSocketStream, type WebSocket, WebSocketServer } from "ws";

import { createLogger } from "../../shared/logger.ts";
import { isLocalOrigin } from "../../shared/localOrigin.ts";

const log = createLogger("vm-screen");

const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });

export function attachVmScreens(server: Server): void {
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== KUBE_SCREEN_PATH) return;
    // Browsers let any page open a websocket to any address; CORS does not
    // cover them, so this is what stops one that guesses the port.
    if (!allowed(request)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => {
      void serve(client, url.searchParams).catch((err: unknown) => {
        log.error({ err }, "a screen failed");
        client.terminate();
      });
    });
  });
}

/** A page of this app: on this machine, or wherever the server was told to listen. */
function allowed({ headers }: IncomingMessage): boolean {
  const { origin, host } = headers;
  if (origin === undefined) return false;
  if (isLocalOrigin(origin)) return true;
  const listening = process.env["FAWS_HOST"];
  return (
    listening !== undefined &&
    !isLocalOrigin(`http://${listening}`) &&
    URL.canParse(origin) &&
    new URL(origin).host === host
  );
}

async function serve(client: WebSocket, query: URLSearchParams): Promise<void> {
  const gone = new AbortController();
  client.once("close", () => gone.abort());
  client.on("error", (err) => log.debug({ err }, "the page's side failed"));
  const greet = (greeting: KubeScreenGreeting) => client.send(JSON.stringify(greeting));

  const asked = kubeScreenQuerySchema.safeParse(Object.fromEntries(query));
  try {
    const disabled = providerDisabledError("kubernetes");
    if (disabled) throw disabled;
    if (!asked.success) throw new Error("That does not name a virtual machine.");
    const { context, namespace, vm } = asked.data;
    const screen = await openVmScreen({ context, namespace }, vm, gone.signal);
    if (client.readyState !== client.OPEN) return screen.close();
    log.info({ context, namespace, vm }, "screen opened");
    greet({ ok: true });
    const near = createWebSocketStream(client);
    pipeline(near, createWebSocketStream(screen.socket), near, (err) => {
      log.info({ context, namespace, vm, why: err?.message }, "screen closed");
      screen.close();
      client.close();
    });
  } catch (err) {
    if (gone.signal.aborted) return;
    log.warn({ err }, "could not open a screen");
    greet({
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof DomainError ? { cause: err.toCause() } : {}),
    });
    client.close();
  }
}

/** An upgraded socket is no longer the HTTP server's to close. */
export function closeVmScreens(): void {
  for (const client of sockets.clients) client.terminate();
}
