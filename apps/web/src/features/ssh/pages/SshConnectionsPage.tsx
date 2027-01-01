import { useNavigate } from "@tanstack/react-router";
import { Maximize2, Minimize2, PanelBottom, Server, TerminalSquare } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { useSshPlaces } from "~/features/ssh/places";
import { TerminalSlot } from "~/features/terminal/components/TerminalHost";
import { TerminalTabs } from "~/features/terminal/components/TerminalTabs";
import { cn } from "~/lib/utils";
import { recentActions } from "~/stores/recents";
import { useSessions } from "~/stores/sessions";

/**
 * The terminals with the whole page to themselves. SSH opens here; the dock
 * shows the same tabs for when they are wanted under another page.
 */
export function SshConnectionsPage() {
  const navigate = useNavigate();
  const empty = useSessions((state) => state.sessions.length === 0);
  const fullscreen = useSessions((state) => state.fullscreen);
  const toggleFullscreen = useSessions((state) => state.toggleFullscreen);
  const toggleDock = useSessions((state) => state.toggleDock);
  const setOnPage = useSessions((state) => state.setOnPage);

  React.useEffect(() => {
    setOnPage(true);
    return () => setOnPage(false);
  }, [setOnPage]);

  return (
    <section
      aria-label="Terminals"
      className={cn(
        "flex min-h-0 flex-col bg-background",
        fullscreen
          ? "fixed inset-x-0 top-[var(--header-height,44px)] bottom-0 z-40"
          : // Out to the edges of the page's padding.
            "-m-3 flex-1",
      )}
    >
      <TerminalTabs>
        <Button
          variant="ghost"
          disabled={empty}
          onClick={() => {
            toggleDock(true);
            void navigate({ to: "/ssh/machines" });
          }}
          title="Show in the drawer, under the other pages"
          aria-label="Show in the drawer"
        >
          <PanelBottom className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          onClick={toggleFullscreen}
          title={fullscreen ? "Back to the page" : "Fill the window"}
          aria-label={fullscreen ? "Back to the page" : "Fill the window"}
        >
          {fullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </Button>
      </TerminalTabs>
      {empty ? <Places /> : <TerminalSlot />}
    </section>
  );
}

/** With nothing open, what could be. */
function Places() {
  const places = useSshPlaces();
  const open = useSessions((state) => state.open);
  if (places.length === 0) {
    return (
      <EmptyState
        icon={TerminalSquare}
        title="No connections open"
        hint="Press + to save a machine and connect to it. Hosts in ~/.ssh/config are listed there too."
      />
    );
  }
  return (
    <ul className="mx-auto mt-10 flex max-h-full w-full max-w-xl flex-col divide-y divide-border overflow-auto rounded-md border border-border">
      {places.map((place) => (
        <li key={place.key}>
          <EntityRow
            icon={<Server className="size-3.5 text-muted-foreground" strokeWidth={1.7} />}
            label={place.name}
            detail={place.address}
            actions={
              <Button
                onClick={() => {
                  open(place.target);
                  recentActions.record(place.ref);
                }}
              >
                Connect
              </Button>
            }
          />
        </li>
      ))}
    </ul>
  );
}
