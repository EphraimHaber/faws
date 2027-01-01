/**
 * Tab bookkeeping for the terminals, as plain data.
 *
 * Split out from the zustand store so the parts with actual rules - which tab
 * becomes active when you close one, which status changes are legal - can be
 * tested without a browser, a socket or a terminal.
 *
 * Nothing here holds a socket, an xterm instance or a secret. Those live in a
 * module-level map in the store, which is what keeps them out of devtools, out
 * of anything serialisable, and out of this file's way.
 */
import { EXEC_KINDS, type ExecErrorCode, type ExecKind, type ExecPrompt } from "@faws/contracts";

import {
  insertBeside,
  type Layout,
  panesOf,
  removePane,
  replacePane,
  resizeSplit,
  type Side,
} from "./layout.ts";

export type SessionStatus =
  | "connecting"
  /** Blocked on a question only the person can answer. */
  | "awaiting-prompt"
  | "ready"
  | "exited"
  | "errored";

export interface TerminalSession {
  readonly id: string;
  readonly kind: ExecKind;
  /** Short label for the tab: a container name, an instance id, a host. */
  readonly title: string;
  /** The scope or address, shown under the title so two tabs can be told apart. */
  readonly subtitle: string;
  /**
   * The environment alone - a cluster, an account and region, a host, a
   * context and namespace - which is what tabs of one kind are ordered by.
   */
  readonly scope: string;
  readonly status: SessionStatus;
  readonly error: { code: ExecErrorCode | string; userMessage: string } | null;
  readonly exit: { code: number | null; reason: string | null } | null;
  readonly prompt: ExecPrompt | null;
  readonly recordingPath: string | null;
  /** Last connect-progress line, shown while a slow transport comes up. */
  readonly statusMessage: string | null;
  readonly createdAt: number;
  /** Output arrived while this tab was not the active one. */
  readonly unread: boolean;
}

/** One tab: the sessions in it, and how they share it. */
export interface TerminalTab {
  readonly layout: Layout;
  /** The pane that had the keyboard last, which is the one to come back to. */
  readonly focus: string;
}

export interface SessionsState {
  readonly sessions: ReadonlyArray<TerminalSession>;
  /** In the order they were opened. Every session is in exactly one. */
  readonly tabs: ReadonlyArray<TerminalTab>;
  /** The session that has the keyboard; its tab is the one on screen. */
  readonly activeId: string | null;
}

export const EMPTY_SESSIONS: SessionsState = { sessions: [], tabs: [], activeId: null };

/** Where a session goes: on one side of another, instead of in a tab of its own. */
export interface Placement {
  readonly beside: string;
  readonly side: Side;
}

export function tabOf(
  tabs: ReadonlyArray<TerminalTab>,
  id: string | null,
): TerminalTab | undefined {
  return id === null ? undefined : tabs.find((tab) => panesOf(tab.layout).includes(id));
}

/** The tabs with one pane taken out, and its tab too when it was the only one. */
function without(tabs: ReadonlyArray<TerminalTab>, id: string): TerminalTab[] {
  return tabs.flatMap((tab) => {
    const layout = removePane(tab.layout, id);
    if (layout === tab.layout) return [tab];
    if (layout === null) return [];
    return [{ layout, focus: tab.focus === id ? (panesOf(layout)[0] ?? "") : tab.focus }];
  });
}

/** The tabs with something put in: beside a pane, or as the last tab. */
function withPanes(
  tabs: ReadonlyArray<TerminalTab>,
  added: TerminalTab,
  place?: Placement,
): TerminalTab[] {
  if (!place || !tabOf(tabs, place.beside)) return [...tabs, added];
  return tabs.map((tab) =>
    panesOf(tab.layout).includes(place.beside)
      ? {
          layout: insertBeside(tab.layout, place.beside, added.layout, place.side),
          focus: added.focus,
        }
      : tab,
  );
}

/** A session that has stopped: no input will reach anything. */
export function isFinished(session: TerminalSession): boolean {
  return session.status === "exited" || session.status === "errored";
}

export function addSession(
  state: SessionsState,
  session: Omit<TerminalSession, "status" | "error" | "exit" | "prompt" | "unread" | "createdAt"> &
    Partial<Pick<TerminalSession, "createdAt">>,
  place?: Placement,
): SessionsState {
  const created: TerminalSession = {
    status: "connecting",
    error: null,
    exit: null,
    prompt: null,
    unread: false,
    createdAt: session.createdAt ?? Date.now(),
    ...session,
  };
  return {
    sessions: [...state.sessions, created],
    tabs: withPanes(state.tabs, { layout: created.id, focus: created.id }, place),
    activeId: created.id,
  };
}

function update(
  state: SessionsState,
  id: string,
  patch: (session: TerminalSession) => TerminalSession,
): SessionsState {
  let changed = false;
  const sessions = state.sessions.map((session) => {
    if (session.id !== id) return session;
    const next = patch(session);
    if (next !== session) changed = true;
    return next;
  });
  return changed ? { ...state, sessions } : state;
}

/**
 * Which status changes are allowed.
 *
 * A finished session never goes back to running. Without this a late
 * `exec:data` or a racing `exec:ready` can resurrect a tab whose shell is gone,
 * leaving a terminal that accepts typing nothing will ever read.
 */
const ALLOWED: Record<SessionStatus, ReadonlyArray<SessionStatus>> = {
  connecting: ["awaiting-prompt", "ready", "exited", "errored"],
  "awaiting-prompt": ["connecting", "ready", "exited", "errored"],
  // Back to connecting when the socket drops: the shell is still there to return to.
  ready: ["connecting", "awaiting-prompt", "exited", "errored"],
  exited: [],
  errored: [],
};

export function applyStatus(
  state: SessionsState,
  id: string,
  status: SessionStatus,
  detail?: Partial<Pick<TerminalSession, "error" | "exit" | "prompt" | "statusMessage">>,
): SessionsState {
  return update(state, id, (session) => {
    if (session.status === status && !detail) return session;
    // A self-transition carrying detail is an update, not a transition: it is
    // how connect progress reaches a tab that is still connecting. Sending it
    // through the edge table would drop it, and a slow transport would sit
    // behind a blank pane with nothing to say for itself.
    const isSelfUpdate = session.status === status;
    if (!isSelfUpdate && !ALLOWED[session.status].includes(status)) return session;
    return {
      ...session,
      status,
      // A prompt is cleared by moving off awaiting-prompt unless a new one came
      // with the change, so an answered question cannot linger on screen.
      prompt: detail?.prompt ?? (status === "awaiting-prompt" ? session.prompt : null),
      ...(detail?.error === undefined ? {} : { error: detail.error }),
      ...(detail?.exit === undefined ? {} : { exit: detail.exit }),
      ...(detail?.statusMessage === undefined ? {} : { statusMessage: detail.statusMessage }),
    };
  });
}

export function setRecordingPath(
  state: SessionsState,
  id: string,
  recordingPath: string | null,
): SessionsState {
  return update(state, id, (session) => ({ ...session, recordingPath }));
}

/** Output in a pane nobody is looking at; every pane of the tab on screen is being looked at. */
export function markUnread(state: SessionsState, id: string): SessionsState {
  const visible = tabOf(state.tabs, state.activeId);
  if (visible && panesOf(visible.layout).includes(id)) return state;
  return update(state, id, (session) => (session.unread ? session : { ...session, unread: true }));
}

export function setActive(state: SessionsState, id: string): SessionsState {
  const shown = tabOf(state.tabs, id);
  if (!shown || (state.activeId === id && shown.focus === id)) return state;
  const seen = new Set(panesOf(shown.layout));
  return {
    activeId: id,
    tabs: state.tabs.map((tab) => (tab === shown ? { ...tab, focus: id } : tab)),
    sessions: state.sessions.map((session) =>
      session.unread && seen.has(session.id) ? { ...session, unread: false } : session,
    ),
  };
}

/**
 * Moves a pane, or with `whole` everything in its tab, to one side of another
 * pane. With nowhere named it gets a tab of its own.
 */
export function movePane(
  state: SessionsState,
  id: string,
  { whole = false, place }: { readonly whole?: boolean; readonly place?: Placement },
): SessionsState {
  const from = tabOf(state.tabs, id);
  if (!from) return state;
  const panes = panesOf(from.layout);
  const moving = whole ? panes : [id];
  if (place ? moving.includes(place.beside) : moving.length === panes.length) return state;
  const moved: TerminalTab = whole ? from : { layout: id, focus: id };
  const rest = whole ? state.tabs.filter((tab) => tab !== from) : without(state.tabs, id);
  return setActive({ ...state, tabs: withPanes(rest, moved, place) }, moved.focus);
}

export function resizePanes(
  state: SessionsState,
  id: string,
  path: string,
  ratio: number,
): SessionsState {
  const resized = tabOf(state.tabs, id);
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab === resized ? { ...tab, layout: resizeSplit(tab.layout, path, ratio) } : tab,
    ),
  };
}

/** Puts a new session where a finished one was, for connecting again. */
export function replaceSession(
  state: SessionsState,
  id: string,
  session: Parameters<typeof addSession>[1],
): SessionsState {
  const added = addSession({ ...state, tabs: [] }, session);
  return {
    activeId: state.activeId === id ? session.id : state.activeId,
    sessions: added.sessions.filter((entry) => entry.id !== id),
    tabs: state.tabs.map((tab) => ({
      layout: replacePane(tab.layout, id, session.id),
      focus: tab.focus === id ? session.id : tab.focus,
    })),
  };
}

/**
 * The arrangement a window had before a reload, as far as its sessions are
 * here. One it does not mention gets a tab of its own.
 */
export function arrangeSessions(
  state: SessionsState,
  remembered: ReadonlyArray<TerminalTab>,
  activeId: string | null,
): SessionsState {
  const missing = new Set(state.sessions.map((session) => session.id));
  const tabs: TerminalTab[] = [];
  for (const tab of remembered) {
    let layout: Layout | null = tab.layout;
    for (const id of panesOf(tab.layout)) {
      if (layout !== null && !missing.delete(id)) layout = removePane(layout, id);
    }
    if (layout === null) continue;
    const panes = panesOf(layout);
    tabs.push({ layout, focus: panes.includes(tab.focus) ? tab.focus : (panes[0] ?? "") });
  }
  for (const id of missing) tabs.push({ layout: id, focus: id });
  const wanted = tabOf(tabs, activeId) ? activeId : (tabs.at(-1)?.focus ?? null);
  return { ...state, tabs, activeId: wanted };
}

/**
 * Which tab to activate after closing one.
 *
 * The right neighbour, falling back to the left - what every tabbed interface
 * does, and the reason is that closing a run of tabs from the middle should
 * keep the cursor moving in one direction instead of jumping to an end.
 */
export function nextActiveAfterClose(
  sessions: ReadonlyArray<{ readonly id: string }>,
  closingId: string,
  activeId: string | null,
): string | null {
  if (activeId !== closingId) return activeId;
  const index = sessions.findIndex((session) => session.id === closingId);
  if (index < 0) return activeId;
  return sessions[index + 1]?.id ?? sessions[index - 1]?.id ?? null;
}

export function closeSession(state: SessionsState, id: string): SessionsState {
  const closing = tabOf(state.tabs, id);
  if (!closing) return state;
  const tabs = without(state.tabs, id);
  let { activeId } = state;
  if (activeId === id) {
    const neighbours = panesOf(closing.layout).map((pane) => ({ id: pane }));
    activeId =
      nextActiveAfterClose(neighbours, id, id) ??
      nextActiveAfterClose(
        displayTabs(state).map((tab) => ({ id: tab.focus })),
        closing.focus,
        closing.focus,
      );
  }
  const next = {
    activeId,
    tabs,
    sessions: state.sessions.filter((session) => session.id !== id),
  };
  return activeId === null ? next : setActive(next, activeId);
}

export interface SessionGroup {
  readonly kind: ExecKind;
  readonly sessions: ReadonlyArray<TerminalSession>;
}

/**
 * The tabs as the dock draws them: one group per kind, in a fixed order.
 *
 * Kind rather than scope as the outer level, because there are at most four
 * kinds and a group per SSH host would be a row of one-tab groups. Scope is
 * the order inside a group, so two shells on the same cluster sit side by
 * side; ties keep the order they were opened in.
 */
export function groupSessions(sessions: ReadonlyArray<TerminalSession>): SessionGroup[] {
  return EXEC_KINDS.map((kind) => ({
    kind,
    sessions: sessions
      .filter((session) => session.kind === kind)
      .toSorted((a, b) => a.scope.localeCompare(b.scope) || a.createdAt - b.createdAt),
  })).filter((group) => group.sessions.length > 0);
}

/** Every session in the order the groups list them. */
export function displayOrder(sessions: ReadonlyArray<TerminalSession>): TerminalSession[] {
  return groupSessions(sessions).flatMap((group) => group.sessions);
}

export interface TabGroup {
  readonly kind: ExecKind;
  readonly tabs: ReadonlyArray<TerminalTab>;
}

/** The tabs in the same groups, each placed by its first pane. */
export function groupTabs({ sessions, tabs }: Omit<SessionsState, "activeId">): TabGroup[] {
  return groupSessions(sessions).flatMap(({ kind, sessions: ordered }) => {
    const grouped = ordered.flatMap(
      (session) => tabs.find((tab) => panesOf(tab.layout)[0] === session.id) ?? [],
    );
    return grouped.length > 0 ? [{ kind, tabs: grouped }] : [];
  });
}

/**
 * Every tab in the order it appears on screen.
 *
 * Closing a tab and cycling through them walk this rather than the order the
 * tabs were opened in; otherwise the tab that becomes active is not the one
 * beside the one that closed.
 */
export function displayTabs(state: Omit<SessionsState, "activeId">): TerminalTab[] {
  return groupTabs(state).flatMap((group) => group.tabs);
}

/** What a group of sessions is called, in the dock and on the Sessions page. */
export const KIND_LABELS: Record<ExecKind, string> = {
  ecs: "ECS",
  ssm: "SSM",
  ssh: "SSH",
  kube: "Kube",
};

/** The colour of a session's status dot, wherever one is drawn. */
export function statusTone(session: TerminalSession): "success" | "warning" | "danger" | "neutral" {
  switch (session.status) {
    case "ready":
      return "success";
    case "connecting":
    case "awaiting-prompt":
      return "warning";
    case "errored":
      return "danger";
    case "exited":
      return "neutral";
  }
}

/** What a session is doing, in the words a list of them shows. */
export function describeStatus(session: TerminalSession): string {
  switch (session.status) {
    case "connecting":
      return "connecting";
    case "awaiting-prompt":
      return "waiting for you";
    case "ready":
      return "open";
    case "exited":
      return session.exit?.code === null || session.exit?.code === undefined
        ? "exited"
        : `exited (${session.exit.code})`;
    case "errored":
      return session.error ? `failed: ${session.error.userMessage}` : "failed";
  }
}
