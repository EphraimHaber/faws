import { MIN_DOCK_HEIGHT } from "@faws/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AppWindow, Maximize2, Minimize2, X } from "lucide-react";
import * as React from "react";

import { Button } from "~/components/ui/button";
import { ResizeHandle } from "~/components/ui/resize-handle";
import { cn } from "~/lib/utils";
import { useSessions } from "~/stores/sessions";
import { updateSettings, useSettings } from "~/stores/settings";
import { TerminalSlot } from "./TerminalHost";
import { TerminalTabs } from "./TerminalTabs";

/**
 * The terminal dock: the terminals in a drawer under whatever page is open.
 *
 * It only shows them. They live in TerminalHost, so hiding the dock, or going
 * to the page that shows the same tabs, does not touch a running shell.
 */
export function TerminalDock() {
  const navigate = useNavigate();
  const empty = useSessions((state) => state.sessions.length === 0);
  const onPage = useSessions((state) => state.onPage);
  const height = useSettings((state) => state.settings.terminal.dockHeight);
  const dockOpen = useSessions((state) => state.dockOpen);
  const fullscreen = useSessions((state) => state.fullscreen);
  // Clamped here as well as in the schema: the handle reports fractional
  // pixels, and a value the schema would reject comes back as the default
  // rather than as the shortest allowed dock.
  const setHeight = React.useCallback(
    (next: number) =>
      updateSettings({
        terminal: { dockHeight: Math.max(MIN_DOCK_HEIGHT, Math.round(next)) },
      }),
    [],
  );
  const toggleDock = useSessions((state) => state.toggleDock);
  const toggleFullscreen = useSessions((state) => state.toggleFullscreen);
  if (empty || onPage || !dockOpen) return null;

  return (
    <section
      aria-label="Terminals"
      className={cn(
        "flex shrink-0 flex-col border-t border-border bg-background",
        // Fullscreen is a CSS mode rather than the Fullscreen API, which would
        // take over the window chrome and steal Escape - which the terminal
        // needs. z-40 keeps the command palette and help overlay above it.
        fullscreen && "fixed inset-x-0 bottom-0 top-[var(--header-height,44px)] z-40",
      )}
      style={fullscreen ? undefined : { height }}
    >
      {!fullscreen ? (
        <ResizeHandle
          label="the terminal dock"
          orientation="horizontal"
          size={height}
          onResize={setHeight}
          min={MIN_DOCK_HEIGHT}
          // The dock is anchored to the bottom, so it grows as the pointer
          // moves up - the opposite of a column's trailing edge.
          direction={-1}
          className="relative -mt-1 h-2"
        />
      ) : null}

      <TerminalTabs>
        <Button
          variant="ghost"
          onClick={() => void navigate({ to: "/ssh/connections" })}
          title="Show as a page"
          aria-label="Show as a page"
        >
          <AppWindow className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          onClick={toggleFullscreen}
          title={fullscreen ? "Restore the dock" : "Fill the window"}
          aria-label={fullscreen ? "Restore the dock" : "Fill the window"}
        >
          {fullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
        <Button
          variant="ghost"
          onClick={() => toggleDock(false)}
          title="Hide the dock (the sessions keep running)"
          aria-label="Hide the dock"
        >
          <X className="size-3.5" />
        </Button>
      </TerminalTabs>
      <TerminalSlot />
    </section>
  );
}
