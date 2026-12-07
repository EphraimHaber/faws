import { Cable, Upload } from "lucide-react";

import { EntityRow } from "~/components/entity-row";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { StatusDot } from "~/components/ui/status-dot";
import { describeStatus, isFinished, statusTone } from "~/lib/terminal/sessions-model";
import { useSessions } from "~/stores/sessions";

/**
 * The SSH connections open right now.
 *
 * The terminals themselves stay in the dock; this is the list of them with
 * each one's state written out, and the way to bring one forward or close it.
 */
export function SshConnectionsPage() {
  const sessions = useSessions((state) => state.sessions).filter(
    (session) => session.kind === "ssh",
  );
  const activeId = useSessions((state) => state.activeId);
  const dockOpen = useSessions((state) => state.dockOpen);
  const setActive = useSessions((state) => state.setActive);
  const toggleDock = useSessions((state) => state.toggleDock);
  const close = useSessions((state) => state.close);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <Panel className="shrink-0">
        <PanelHeader>
          <PanelTitle>Open SSH connections</PanelTitle>
          <span className="font-mono text-[11px] text-muted-foreground tabular">
            {sessions.length}
          </span>
        </PanelHeader>

        {sessions.length === 0 ? (
          <EmptyState
            icon={Cable}
            title="No SSH connections open"
            hint="Connect to a machine from SSH > Machines, or from the terminal button in the status bar."
          />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {sessions.map((session) => (
              <li key={session.id}>
                <EntityRow
                  icon={<StatusDot tone={statusTone(session)} />}
                  label={session.title}
                  detail={session.subtitle}
                  active={dockOpen && session.id === activeId}
                  actions={
                    <>
                      <span
                        className="max-w-[18rem] shrink-0 truncate font-mono text-[10.5px] text-muted-foreground"
                        title={describeStatus(session)}
                      >
                        {describeStatus(session)}
                      </span>
                      <Button
                        size="xs"
                        onClick={() => {
                          setActive(session.id);
                          toggleDock(true);
                        }}
                      >
                        Focus
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => close(session.id)}>
                        {isFinished(session) ? "Dismiss" : "Close"}
                      </Button>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        )}
        <p className="flex items-center gap-1.5 border-t border-border px-3.5 py-2 text-[11.5px] text-muted-foreground">
          <Upload className="size-3" /> Drop files or folders onto an SSH terminal to copy them to
          the machine.
        </p>
      </Panel>
    </div>
  );
}
