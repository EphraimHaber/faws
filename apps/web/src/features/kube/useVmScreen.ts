import { KUBE_SCREEN_PATH, type KubeScreenGreeting } from "@faws/contracts";
import type NoVncClient from "@novnc/novnc";
import * as React from "react";

import { resolveServerOrigin } from "~/lib/apiUrl";

export type ScreenState =
  | { readonly status: "connecting" }
  | { readonly status: "open" }
  /** It was on, and is no longer: the machine stopped, or someone else opened it. */
  | { readonly status: "ended" }
  /** Shaped as a refused query is, so `ErrorState` explains it the same way. */
  | { readonly status: "failed"; readonly error: Error };

/**
 * Connects an element to a machine's screen for as long as it is shown.
 *
 * It does not reconnect on its own: KubeVirt gives the screen to whoever asked
 * last, and two windows that both insisted would take it from each other
 * forever.
 */
export function useVmScreen(
  where: { readonly context: string; readonly namespace: string; readonly vm: string },
  ready: boolean,
  /** Scaled to the room there is, rather than at its own size. */
  fit: boolean,
) {
  const { context, namespace, vm } = where;
  const holder = React.useRef<HTMLDivElement>(null);
  const client = React.useRef<NoVncClient | null>(null);
  const [state, setState] = React.useState<ScreenState>({ status: "connecting" });
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    const element = holder.current;
    if (!ready || !element) return;
    let left = false;
    let settled = false;
    setState({ status: "connecting" });
    const finish = (next: ScreenState) => {
      if (left || settled) return;
      settled = true;
      client.current = null;
      setState(next);
    };
    const fail = (message: string, cause?: unknown) =>
      finish({
        status: "failed",
        error: Object.assign(new Error(message), cause ? { data: { cause } } : {}),
      });

    const url = new URL(KUBE_SCREEN_PATH, resolveServerOrigin());
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = new URLSearchParams({ context, namespace, vm }).toString();
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    // Loaded before the greeting is acted on: the display's first bytes follow
    // it at once, and only the client can take them.
    const library = import("@novnc/novnc");
    library.catch(() => fail("The screen viewer could not be loaded."));
    const early: MessageEvent[] = [];
    const lost = () => fail("The connection to faws was lost.");
    socket.addEventListener("close", lost);
    socket.addEventListener("message", function greeted(event: MessageEvent<unknown>) {
      if (typeof event.data !== "string") {
        early.push(event);
        return;
      }
      const greeting = JSON.parse(event.data) as KubeScreenGreeting;
      if (!greeting.ok) return fail(greeting.message, greeting.cause);
      void library.then(({ default: Client }) => {
        socket.removeEventListener("message", greeted);
        if (left) return;
        // From here the client reports the end of it.
        socket.removeEventListener("close", lost);
        const screen = new Client(element, socket);
        screen.background = "transparent";
        screen.addEventListener("connect", () => {
          if (left) return;
          client.current = screen;
          setState({ status: "open" });
        });
        screen.addEventListener("disconnect", () => finish({ status: "ended" }));
        screen.addEventListener("securityfailure", (failure) =>
          fail(failure.detail.reason ?? "The display refused the connection."),
        );
        for (const message of early) socket.onmessage?.(message);
      });
    });

    return () => {
      left = true;
      client.current?.disconnect();
      client.current = null;
      socket.close();
      element.replaceChildren();
    };
    // `attempt` is not read: a new one is what asks for another connection.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [context, namespace, vm, ready, attempt]);

  const open = state.status === "open";
  React.useEffect(() => {
    if (open && client.current) client.current.scaleViewport = fit;
  }, [fit, open]);

  const reconnect = React.useCallback(() => setAttempt((count) => count + 1), []);
  return { holder, client, state, reconnect };
}
