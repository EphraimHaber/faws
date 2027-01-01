import { Columns2, Dot, Rows2, X } from "lucide-react";
import * as React from "react";

import { Button } from "~/components/ui/button";
import { StatusDot } from "~/components/ui/status-dot";
import { panesOf } from "~/lib/terminal/layout";
import {
  groupTabs,
  KIND_LABELS,
  statusTone,
  tabOf,
  type TerminalSession,
  type TerminalTab,
} from "~/lib/terminal/sessions-model";
import { focusTerminal } from "~/lib/terminal/xterm";
import { cn } from "~/lib/utils";
import { useSessions } from "~/stores/sessions";
import { ConnectMenu } from "./ConnectMenu";
import { PANE_DRAG_TYPE, readPaneDrag, startPaneDrag } from "./pane-drag";

/**
 * The bar over the terminals: a tab each, one to add another, and splitting.
 *
 * Tabs are grouped by kind so that an ECS exec, an SSM shell and a pod shell
 * never sit interleaved by the order they were opened in, and ordered by scope
 * inside a group so shells on one environment sit together. The scope is in
 * each tab's tooltip, because two tabs open on the same container name in
 * different clusters are otherwise indistinguishable - and confusing which
 * environment a shell is on is the expensive mistake this whole feature can
 * cause.
 *
 * A tab can be dragged onto a pane to split it, and a pane onto this bar to
 * give it a tab again.
 */
export function TerminalTabs({ children }: { children?: React.ReactNode }) {
  const sessions = useSessions((state) => state.sessions);
  const tabs = useSessions((state) => state.tabs);
  const activeId = useSessions((state) => state.activeId);
  const split = useSessions((state) => state.split);
  const move = useSessions((state) => state.move);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const active = tabOf(tabs, activeId);
  const groups = groupTabs({ sessions, tabs });

  return (
    <div
      className="flex shrink-0 items-center gap-1 border-b border-border bg-background px-2 py-1.5"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(PANE_DRAG_TYPE)) event.preventDefault();
      }}
      onDrop={(event) => {
        const dragged = readPaneDrag(event);
        if (dragged && !dragged.whole) move(dragged.id, {});
      }}
    >
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {groups.map((group) => (
          <React.Fragment key={group.kind}>
            {groups.length > 1 ? (
              <span className="shrink-0 px-1 font-mono text-[9.5px] tracking-[0.2em] text-muted-foreground uppercase">
                {KIND_LABELS[group.kind]}
              </span>
            ) : null}
            {group.tabs.map((tab) => (
              <Tab
                key={panesOf(tab.layout)[0]}
                tab={tab}
                sessions={panesOf(tab.layout).flatMap((id) => byId.get(id) ?? [])}
                active={tab === active}
              />
            ))}
          </React.Fragment>
        ))}
      </div>
      <ConnectMenu />
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          disabled={!activeId}
          onClick={() => activeId && split(activeId, "right")}
          title="Split right, with another session to the same place"
          aria-label="Split right"
        >
          <Columns2 className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          disabled={!activeId}
          onClick={() => activeId && split(activeId, "bottom")}
          title="Split down, with another session to the same place"
          aria-label="Split down"
        >
          <Rows2 className="size-3.5" />
        </Button>
        {children}
      </div>
    </div>
  );
}

function Tab({
  tab,
  sessions,
  active,
}: {
  tab: TerminalTab;
  sessions: readonly TerminalSession[];
  active: boolean;
}) {
  const setActive = useSessions((state) => state.setActive);
  const close = useSessions((state) => state.close);
  const front = sessions.find((session) => session.id === tab.focus) ?? sessions[0];
  if (!front) return null;
  return (
    <div
      draggable
      onDragStart={(event) => startPaneDrag(event, { id: front.id, whole: true })}
      className={cn(
        "group flex h-7 max-w-64 shrink-0 items-center gap-1 rounded-md pr-1 pl-2.5 text-[12px] transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      <button
        type="button"
        aria-current={active}
        onClick={() => {
          setActive(front.id);
          // It may be the active one already, which alone moves nothing.
          focusTerminal(front.id);
        }}
        className="flex h-full min-w-0 cursor-pointer items-center gap-2"
        title={sessions.map((session) => `${session.title} - ${session.subtitle}`).join("\n")}
      >
        <StatusDot tone={statusTone(front)} />
        <span className="truncate font-medium">{front.title}</span>
        {sessions.length > 1 ? (
          <span
            className="rounded-sm bg-muted px-1 font-mono text-[10px] text-muted-foreground tabular"
            title={`${sessions.length} panes`}
          >
            {sessions.length}
          </span>
        ) : null}
        {!active && sessions.some((session) => session.unread) ? (
          <Dot className="size-3 text-primary" aria-label="new output" />
        ) : null}
      </button>
      <button
        type="button"
        onClick={() => sessions.forEach((session) => close(session.id))}
        aria-label={
          sessions.length > 1 ? `Close all ${sessions.length} panes` : `Close ${front.title}`
        }
        title={sessions.length > 1 ? `Close all ${sessions.length} panes` : "Close"}
        className="grid size-5 cursor-pointer place-items-center rounded-sm opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}
