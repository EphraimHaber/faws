import { Columns2, Rows2, SquareArrowOutUpRight, X } from "lucide-react";
import * as React from "react";

import { ResizeHandle } from "~/components/ui/resize-handle";
import { StatusDot } from "~/components/ui/status-dot";
import {
  arrange,
  type Divider,
  panesOf,
  type Rect,
  type Side,
  sideAt,
} from "~/lib/terminal/layout";
import { statusTone, tabOf, type TerminalSession } from "~/lib/terminal/sessions-model";
import { focusTerminal } from "~/lib/terminal/xterm";
import { cn } from "~/lib/utils";
import { useSessions } from "~/stores/sessions";
import { PANE_DRAG_TYPE, readPaneDrag, startPaneDrag } from "./pane-drag";
import { SessionPane } from "./SessionPane";

/** Small enough for a log tail, large enough to still find the divider. */
const MIN_PANE = 90;

/**
 * Every session's terminal, each over its own part of its tab.
 *
 * All of them are siblings, placed by the rectangles `arrange` works out, so
 * splitting, moving and closing panes only ever changes a style. Tabs in the
 * background are hidden with `visibility`: `display: none` measures 0x0, which
 * makes the fit addon propose nonsense.
 */
export function TerminalPanes() {
  const sessions = useSessions((state) => state.sessions);
  const tabs = useSessions((state) => state.tabs);
  const activeId = useSessions((state) => state.activeId);
  const active = tabOf(tabs, activeId);
  const arranged = new Map(tabs.map((tab) => [tab, arrange(tab.layout)]));

  const ref = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  React.useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className="absolute inset-0">
      {sessions.map((session) => {
        const tab = tabOf(tabs, session.id);
        const rect = tab && arranged.get(tab)?.panes.get(session.id);
        return tab && rect ? (
          <PaneFrame
            key={session.id}
            session={session}
            rect={rect}
            shown={tab === active}
            active={session.id === activeId}
            split={panesOf(tab.layout).length > 1}
          />
        ) : null;
      })}
      {activeId && active
        ? arranged
            .get(active)
            ?.dividers.map((divider) => (
              <PaneDivider key={divider.path} divider={divider} within={size} paneId={activeId} />
            ))
        : null}
    </div>
  );
}

function PaneDivider({
  divider: { path, direction, ratio, area },
  within,
  paneId,
}: {
  divider: Divider;
  within: { readonly width: number; readonly height: number };
  /** Any pane of the tab. */
  paneId: string;
}) {
  const resize = useSessions((state) => state.resize);
  const row = direction === "row";
  const length = ((row ? area.width : area.height) / 100) * (row ? within.width : within.height);
  return (
    <ResizeHandle
      label="the panes"
      orientation={row ? "vertical" : "horizontal"}
      size={Math.round(length * ratio)}
      min={Math.min(MIN_PANE, length / 2)}
      max={Math.max(length - MIN_PANE, length / 2)}
      onResize={(next) => resize(paneId, path, next / length)}
      style={
        row
          ? {
              left: `calc(${area.x + area.width * ratio}% - 4px)`,
              top: `${area.y}%`,
              bottom: `${100 - area.y - area.height}%`,
            }
          : {
              top: `calc(${area.y + area.height * ratio}% - 4px)`,
              left: `${area.x}%`,
              right: `${100 - area.x - area.width}%`,
            }
      }
    />
  );
}

/** What a dragged pane would take up, for each side it can be dropped on. */
const HALVES: Record<Side, string> = {
  left: "inset-y-0 left-0 w-1/2",
  right: "inset-y-0 right-0 w-1/2",
  top: "inset-x-0 top-0 h-1/2",
  bottom: "inset-x-0 bottom-0 h-1/2",
};

function PaneFrame({
  session,
  rect,
  shown,
  active,
  split,
}: {
  session: TerminalSession;
  rect: Rect;
  shown: boolean;
  active: boolean;
  /** Shares its tab, so it says which one it is. */
  split: boolean;
}) {
  const setActive = useSessions((state) => state.setActive);
  const splitPane = useSessions((state) => state.split);
  const move = useSessions((state) => state.move);
  const close = useSessions((state) => state.close);
  const [drop, setDrop] = React.useState<Side | null>(null);

  const sideOf = (event: React.DragEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return sideAt(event.clientX - box.left, event.clientY - box.top, box.width, box.height);
  };
  const button =
    "grid size-5 cursor-pointer place-items-center rounded-sm hover:bg-muted hover:text-foreground";

  return (
    <section
      aria-label={`${session.title} terminal`}
      data-pane={session.id}
      aria-hidden={!shown}
      style={{
        left: `${rect.x}%`,
        top: `${rect.y}%`,
        width: `${rect.width}%`,
        height: `${rect.height}%`,
      }}
      className={cn(
        "absolute flex flex-col overflow-hidden border-border",
        !shown && "invisible",
        rect.x > 0 && "border-l",
        rect.y > 0 && "border-t",
      )}
      onFocusCapture={() => setActive(session.id)}
      onPointerDownCapture={() => setActive(session.id)}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(PANE_DRAG_TYPE)) return;
        event.preventDefault();
        setDrop(sideOf(event));
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(event) => {
        setDrop(null);
        const dragged = readPaneDrag(event);
        if (!dragged) return;
        event.preventDefault();
        move(dragged.id, {
          whole: dragged.whole,
          place: { beside: session.id, side: sideOf(event) },
        });
      }}
    >
      {split ? (
        <header
          draggable
          onDragStart={(event) => startPaneDrag(event, { id: session.id, whole: false })}
          onClick={() => focusTerminal(session.id)}
          className={cn(
            "flex h-6 shrink-0 cursor-grab items-center gap-1.5 border-b border-border px-2 text-[11px] text-muted-foreground",
            active ? "bg-accent/60 text-foreground" : "bg-muted/30",
          )}
        >
          <StatusDot tone={statusTone(session)} />
          <span className="truncate font-medium">{session.title}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground">
            {session.subtitle}
          </span>
          <button
            type="button"
            className={button}
            title="Split right"
            aria-label={`Split ${session.title} right`}
            onClick={() => splitPane(session.id, "right")}
          >
            <Columns2 className="size-3" />
          </button>
          <button
            type="button"
            className={button}
            title="Split down"
            aria-label={`Split ${session.title} down`}
            onClick={() => splitPane(session.id, "bottom")}
          >
            <Rows2 className="size-3" />
          </button>
          <button
            type="button"
            className={button}
            title="Move to its own tab"
            aria-label={`Move ${session.title} to its own tab`}
            onClick={() => move(session.id, {})}
          >
            <SquareArrowOutUpRight className="size-3" />
          </button>
          <button
            type="button"
            className={button}
            title="Close"
            aria-label={`Close ${session.title}`}
            onClick={() => close(session.id)}
          >
            <X className="size-3" />
          </button>
        </header>
      ) : null}
      <SessionPane session={session} shown={shown} />
      {drop ? (
        <div
          className={cn(
            "pointer-events-none absolute z-10 border-2 border-primary/70 bg-primary/15",
            HALVES[drop],
          )}
        />
      ) : null}
    </section>
  );
}
