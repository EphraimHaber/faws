/**
 * The terminals' tabs, and the sockets behind them.
 *
 * The dock and the connections page show the same tabs; which of the two is on
 * screen changes nothing about them.
 *
 * State here is plain data, reduced by lib/terminal/sessions-model. The live
 * objects - the socket per tab - sit in a module-level map alongside it, for
 * the same reason the xterm instances do: nothing that can hold a secret or a
 * DOM node belongs in something devtools will serialise.
 *
 * A socket here does not reconnect by itself; `connect` does it, because
 * coming back means asking for the same shell with a handshake that says so.
 * The server holds a shell for a while after its socket is gone, which covers a
 * reload, a laptop that slept and a network that blinked.
 *
 * The dock's height and its record-by-default toggle are not here either:
 * they are preferences, so they live in the settings store with the rest and
 * follow the person between the browser and the desktop app.
 */
import type { ExecPromptResponse } from "@faws/contracts";

import { create } from "zustand";

import { readStored, writeStored } from "~/lib/stored";
import { createExecSocket, toUint8, type ExecSocket } from "~/lib/socket";
import { settingsSnapshot } from "~/stores/settings";
import {
  addSession,
  arrangeSessions,
  applyStatus,
  closeSession as closeInModel,
  displayTabs,
  EMPTY_SESSIONS,
  markUnread,
  movePane,
  type Placement,
  replaceSession,
  resizePanes,
  setActive as setActiveInModel,
  setRecordingPath,
  type SessionsState,
  tabOf,
  type TerminalSession,
} from "~/lib/terminal/sessions-model";
import { buildHandshake, describeTarget, type ExecTarget, scopeOf } from "~/lib/terminal/handshake";
import { paneBeside, type Side } from "~/lib/terminal/layout";
import {
  OPEN_TABS_KEY,
  storedOpenTabs,
  storedTabLayout,
  TAB_LAYOUT_KEY,
} from "~/lib/terminal/open-tabs";
import {
  createTerminal,
  disposeTerminal,
  focusTerminal,
  replayIntoTerminal,
  freezeTerminal,
  safeFit,
  writeToTerminal,
} from "~/lib/terminal/xterm";

/** Sockets, kept out of state for the same reason terminals are. */
const sockets = new Map<string, ExecSocket>();

/** Output drawn and not yet reported to the server, which waits when a terminal is behind. */
const ACK_BYTES = 64 * 1024;

/** How long to wait before each attempt to get back to a shell; then it is given up. */
const RETURN_DELAYS_MS = [300, 1000, 2000, 4000, 8000, 10_000, 10_000, 10_000, 10_000];

/** What each tab is connected to, so a retry can rebuild the same handshake. */
const targets = new Map<string, ExecTarget>();

/**
 * Which tabs were open, so a reload can ask for them back.
 *
 * This note stays in the window's own storage rather than moving to the settings file
 * with the dock's other state, because it is not a preference: it describes
 * what *this* window was doing a moment ago. The server only holds a session
 * for its grace window, so the note is worthless to a later launch, and worse
 * than that to another window, which would take these shells from this one. Its shape lives in `lib/terminal/open-tabs`,
 * where the reason it is parsed so carefully is written down.
 */
function rememberOpenTabs(): void {
  const entries = [...targets.entries()].map(([id, target]) => {
    const { title, subtitle } = describeTarget(target);
    return { id, target, kind: target.kind, title, subtitle };
  });
  writeStored(OPEN_TABS_KEY, JSON.stringify(entries), "window");
}

function newSession(id: string, target: ExecTarget) {
  const { title, subtitle } = describeTarget(target);
  return {
    id,
    kind: target.kind,
    title,
    subtitle,
    scope: scopeOf(target),
    recordingPath: null,
    statusMessage: null,
  };
}

interface SessionsStore extends SessionsState {
  readonly dockOpen: boolean;
  readonly fullscreen: boolean;
  /** True while a terminal's textarea actually has DOM focus. */
  readonly focused: boolean;

  /** True while the connections page is on screen, which then shows the terminals. */
  readonly onPage: boolean;
  /** Counts the times something asked for that page; the router answers it. */
  readonly pageRequests: number;
  /** Which form of the dialog for starting a session is open. */
  readonly dialog: "closed" | "instance" | "ssh" | "kube";

  open(target: ExecTarget, place?: Placement): string;
  /** Another session to the same place, in half of this one's pane. */
  split(id: string, side: Side): void;
  move(id: string, options: { readonly whole?: boolean; readonly place?: Placement }): void;
  resize(id: string, path: string, ratio: number): void;
  /** Gives the keyboard to the pane on a side of the one that has it. */
  activateBeside(side: Side): void;
  /** Brings a session to the front, wherever its kind is shown. */
  reveal(id: string): void;
  setOnPage(onPage: boolean): void;
  setDialog(dialog: SessionsStore["dialog"]): void;
  close(id: string): void;
  setActive(id: string): void;
  activateRelative(delta: number): void;
  toggleDock(open?: boolean): void;
  toggleFullscreen(): void;
  setFocused(focused: boolean): void;
  answerPrompt(id: string, response: ExecPromptResponse): void;
  /** Reconnects a tab to the same target, reusing the tab. */
  retry(id: string): void;
  /** Re-asks the server for the tabs that were open before a reload. */
  restore(): void;
  byId(id: string): TerminalSession | undefined;
}

export const useSessions = create<SessionsStore>((set, get) => {
  function patch(next: (state: SessionsState) => SessionsState): void {
    set((state) => {
      const changed = next(state);
      // Output asks this for every chunk, and nearly always changes nothing.
      return changed === state ? state : { ...state, ...changed };
    });
  }

  /** Hands the keyboard back after a button on a terminal took it. */
  function refocus(): void {
    requestAnimationFrame(() => {
      const { activeId } = get();
      if (activeId) focusTerminal(activeId);
    });
  }

  /** SSH has its page; everything else comes up in the dock, over the page it was opened from. */
  function show(kind: ExecTarget["kind"]): void {
    if (get().onPage) return;
    if (kind === "ssh") set((state) => ({ pageRequests: state.pageRequests + 1 }));
    else set({ dockOpen: true });
  }

  function connect(id: string, target: ExecTarget, attach = false, returns = 0): void {
    const runtime = createTerminal(id, {
      onData: (chunk) => sockets.get(id)?.emit("exec:input", { chunk }),
      onResize: (cols, rows) => sockets.get(id)?.emit("exec:resize", { cols, rows }),
      onFocusChange: (focused) => set({ focused }),
    });

    const socket = createExecSocket(
      buildHandshake(target, {
        sessionId: id,
        cols: runtime.term.cols,
        rows: runtime.term.rows,
        record: settingsSnapshot().terminal.recordByDefault,
        ssmBash: settingsSnapshot().terminal.ssmBash,
        attach,
      }),
    );
    sockets.set(id, socket);
    let drawn = 0;

    /** Asks for the same shell again, after a socket that was lost rather than closed. */
    const comeBack = () => {
      const delay = RETURN_DELAYS_MS[returns];
      if (delay === undefined) {
        freezeTerminal(id);
        patch((state) =>
          applyStatus(state, id, "exited", { exit: { code: null, reason: "connection closed" } }),
        );
        return;
      }
      patch((state) =>
        applyStatus(state, id, "connecting", {
          statusMessage: "The connection dropped. Getting back to the shell...",
        }),
      );
      setTimeout(() => {
        // Closed or restarted meanwhile, which has its own socket by now.
        if (sockets.get(id) === socket) connect(id, target, true, returns + 1);
      }, delay);
    };

    socket.on("exec:ready", ({ replay }) => {
      returns = 0;
      const shown = replay && toUint8(replay);
      if (shown && shown.length > 0) replayIntoTerminal(id, shown);
      patch((state) => applyStatus(state, id, "ready"));
      // Always re-sent, even though the handshake carried a size: the pane may
      // not have settled when it was measured, and the server may have spent
      // several seconds connecting. One emit removes a whole class of "why is
      // my prompt wrapping at column 80".
      const fitted = safeFit(id);
      if (fitted) socket.emit("exec:resize", fitted);
    });

    socket.on("exec:data", ({ chunk }) => {
      const bytes = toUint8(chunk);
      if (!bytes) return;
      writeToTerminal(id, bytes, () => {
        drawn += bytes.length;
        if (drawn < ACK_BYTES) return;
        socket.emit("exec:ack", { bytes: drawn });
        drawn = 0;
      });
      patch((state) => markUnread(state, id));
    });

    socket.on("exec:status", ({ message }) => {
      // The recording path arrives as a status line; lift it out so the dock
      // can show that recording is on rather than burying it in the scrollback.
      const recording = /^Recording to (.+)$/.exec(message);
      if (recording?.[1]) {
        patch((state) => setRecordingPath(state, id, recording[1] ?? null));
        return;
      }
      const current = get().byId(id)?.status ?? "connecting";
      patch((state) => applyStatus(state, id, current, { statusMessage: message }));
    });

    socket.on("exec:prompt", (prompt) => {
      patch((state) => applyStatus(state, id, "awaiting-prompt", { prompt }));
    });

    socket.on("exec:exit", ({ code, reason }) => {
      freezeTerminal(id);
      patch((state) => applyStatus(state, id, "exited", { exit: { code, reason } }));
    });

    socket.on("exec:error", ({ code, userMessage }) => {
      freezeTerminal(id);
      patch((state) => applyStatus(state, id, "errored", { error: { code, userMessage } }));
    });

    // A handshake that never completes - the server is down, the origin is
    // wrong, the payload was rejected - otherwise leaves a tab connecting
    // forever with nothing to say. Only a shell that was there before is worth
    // trying again for.
    socket.on("connect_error", (err: Error & { data?: { code?: string } }) => {
      if (returns > 0 && err.data?.code === undefined) {
        comeBack();
        return;
      }
      patch((state) =>
        applyStatus(state, id, "errored", {
          error: {
            code: err.data?.code ?? "ConnectFailed",
            userMessage: `Could not reach the faws server: ${err.message}`,
          },
        }),
      );
    });

    socket.on("disconnect", (reason) => {
      if (sockets.get(id) !== socket) return;
      const session = get().byId(id);
      if (!session || session.status === "exited" || session.status === "errored") return;
      // The server hangs up only on a session it has finished with.
      if (reason === "io server disconnect") {
        freezeTerminal(id);
        patch((state) =>
          applyStatus(state, id, "exited", { exit: { code: null, reason: "connection closed" } }),
        );
        return;
      }
      comeBack();
    });
  }

  return {
    ...EMPTY_SESSIONS,
    dockOpen: false,
    fullscreen: false,
    focused: false,
    onPage: false,
    pageRequests: 0,
    dialog: "closed",

    open(target, place) {
      const id = crypto.randomUUID();
      targets.set(id, target);
      rememberOpenTabs();
      patch((state) => addSession(state, newSession(id, target), place));
      if (!place) show(target.kind);
      connect(id, target);
      return id;
    },

    /**
     * Picks up tabs that were open before a reload.
     *
     * Each asks the server to resume, and a session whose grace window lapsed
     * comes back as SessionGone - which lands the tab in the same exited state
     * a finished session does, with the same Restart button. Reopening is
     * never automatic: it would mean a reload silently starting shells on
     * hosts nobody asked to be on again.
     */
    restore() {
      if (get().sessions.length > 0) return;
      const remembered = readStored(OPEN_TABS_KEY, storedOpenTabs, "window");
      if (remembered.length === 0) return;
      // Read first: adding the sessions writes a new one.
      const layout = readStored(TAB_LAYOUT_KEY, storedTabLayout, "window");

      for (const entry of remembered) {
        const target = entry.target as ExecTarget;
        targets.set(entry.id, target);
        patch((state) =>
          addSession(state, {
            id: entry.id,
            kind: entry.kind,
            title: entry.title,
            subtitle: entry.subtitle,
            scope: scopeOf(target),
            recordingPath: null,
            statusMessage: "Picking this session back up...",
          }),
        );
        connect(entry.id, target, true);
      }
      patch((state) => arrangeSessions(state, layout.tabs, layout.activeId));
      // SSH has a page of its own; coming back to another one is not asking for it.
      if (get().sessions.some((session) => session.kind !== "ssh")) set({ dockOpen: true });
    },

    close(id) {
      const socket = sockets.get(id);
      // Order matters: tell the server before dropping the socket, or the
      // driver only learns from the disconnect and the far end lingers.
      socket?.emit("exec:close");
      socket?.disconnect();
      sockets.delete(id);
      targets.delete(id);
      rememberOpenTabs();
      disposeTerminal(id);
      patch((state) => closeInModel(state, id));
      if (get().sessions.length === 0) set({ dockOpen: false, fullscreen: false });
    },

    setActive(id) {
      patch((state) => setActiveInModel(state, id));
    },

    activateRelative(delta) {
      const { activeId } = get();
      const tabs = displayTabs(get());
      if (tabs.length === 0) return;
      const current = tabOf(tabs, activeId);
      const index = current ? tabs.indexOf(current) : 0;
      const next = tabs[(index + delta + tabs.length) % tabs.length];
      if (next) patch((state) => setActiveInModel(state, next.focus));
    },

    split(id, side) {
      const target = targets.get(id);
      if (target) get().open(target, { beside: id, side });
    },

    move(id, options) {
      patch((state) => movePane(state, id, options));
      refocus();
    },

    resize(id, path, ratio) {
      patch((state) => resizePanes(state, id, path, ratio));
    },

    activateBeside(side) {
      const { activeId, tabs } = get();
      const tab = tabOf(tabs, activeId);
      const next = tab && activeId ? paneBeside(tab.layout, activeId, side) : null;
      if (next) patch((state) => setActiveInModel(state, next));
    },

    reveal(id) {
      const session = get().byId(id);
      if (!session) return;
      patch((state) => setActiveInModel(state, id));
      show(session.kind);
    },

    setOnPage(onPage) {
      // Filling the window belongs to the place it was asked for in.
      set({ onPage, fullscreen: false });
    },

    setDialog(dialog) {
      set({ dialog });
    },

    toggleDock(open) {
      set((state) => ({ dockOpen: open ?? !state.dockOpen }));
    },

    toggleFullscreen() {
      set((state) => ({ fullscreen: !state.fullscreen }));
      refocus();
    },

    setFocused(focused) {
      set({ focused });
    },

    answerPrompt(id, response) {
      sockets.get(id)?.emit("exec:prompt:response", response);
      patch((state) => applyStatus(state, id, "connecting"));
      refocus();
    },

    retry(id) {
      const target = targets.get(id);
      if (!target) return;
      sockets.get(id)?.disconnect();
      sockets.delete(id);
      disposeTerminal(id);
      targets.delete(id);
      const next = crypto.randomUUID();
      targets.set(next, target);
      rememberOpenTabs();
      patch((state) => replaceSession(state, id, newSession(next, target)));
      connect(next, target);
    },

    byId(id: string): TerminalSession | undefined {
      return get().sessions.find((session) => session.id === id);
    },
  };
});

useSessions.subscribe(({ tabs, activeId }, before) => {
  if (tabs === before.tabs && activeId === before.activeId) return;
  writeStored(TAB_LAYOUT_KEY, JSON.stringify({ tabs, activeId }), "window");
});

/** True while a terminal has focus, so page shortcuts can stand down. */
export function useTerminalFocused(): boolean {
  return useSessions((state) => state.focused);
}

/** The kube context a tab connects to, or null for any other kind of tab. */
export function kubeContextOf(id: string): string | null {
  const target = targets.get(id);
  return target?.kind === "kube" ? target.context : null;
}
