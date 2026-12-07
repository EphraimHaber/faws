import { useMutation, useQuery } from "@tanstack/react-query";
import { FileCode2, Plus, Server } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { MachineDialog, type MachineDraft } from "~/features/ssh/components/MachineDialog";
import { machineAddress, machineTarget, sessionsOn, useSshMachines } from "~/features/ssh/machines";
import { sshHostRef } from "~/lib/terminal/connectable";
import { trpc } from "~/lib/trpc";
import { recentActions } from "~/stores/recents";
import { useSessions } from "~/stores/sessions";

/**
 * The SSH machines this app knows: the ones saved here, and the Host entries
 * of ~/.ssh/config, each one click from a shell.
 *
 * SSH belongs to no provider, so this page is the same whichever clouds are
 * switched on.
 */
export function MachinesPage() {
  const machines = useSshMachines();
  const sessions = useSessions((state) => state.sessions);
  const open = useSessions((state) => state.open);
  const [draft, setDraft] = React.useState<MachineDraft | null>(null);
  const remove = useMutation(trpc.exec.machines.remove.mutationOptions());
  const configHosts = useQuery(trpc.exec.sshHosts.queryOptions());

  const savedHosts = new Set(machines.map((machine) => machine.host));
  const unsaved = (configHosts.data ?? []).filter((entry) => !savedHosts.has(entry.host));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
      <Panel className="shrink-0">
        <PanelHeader>
          <PanelTitle>Saved machines</PanelTitle>
          <span className="font-mono text-[11px] text-muted-foreground tabular">
            {machines.length}
          </span>
          <Button size="sm" className="ml-auto" onClick={() => setDraft({ kind: "new" })}>
            <Plus className="size-3" /> Add
          </Button>
        </PanelHeader>

        {machines.length === 0 ? (
          <EmptyState
            icon={Server}
            title="No machines saved"
            hint="Save a host with its login, port and jump hosts, and it opens in one click from here or the terminal dialog."
          />
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {machines.map((machine) => {
              const live = sessionsOn(machine, sessions).filter(
                (session) => session.status === "ready" || session.status === "connecting",
              );
              return (
                <li key={machine.id}>
                  <EntityRow
                    icon={<Server className="size-3.5 text-muted-foreground" strokeWidth={1.7} />}
                    label={machine.name}
                    detail={[
                      machineAddress(machine),
                      machine.jump.length > 0 ? `via ${machine.jump.join(", ")}` : null,
                      machine.notes || null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    badges={
                      live.length > 0 ? <Badge tone="success">{live.length} open</Badge> : null
                    }
                    actions={
                      <>
                        <Button
                          size="sm"
                          onClick={() => {
                            open(machineTarget(machine));
                            recentActions.record(sshHostRef(machine.host, machine.user));
                          }}
                        >
                          Connect
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setDraft({ kind: "edit", machine })}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => remove.mutate({ id: machine.id })}
                        >
                          Remove
                        </Button>
                      </>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel className="shrink-0">
        <PanelHeader refresh={configHosts} refreshLabel="Read ~/.ssh/config again">
          <PanelTitle>From ~/.ssh/config</PanelTitle>
          <span className="font-mono text-[11px] text-muted-foreground tabular">
            {unsaved.length}
          </span>
        </PanelHeader>
        {unsaved.length === 0 ? (
          <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">
            {configHosts.isError
              ? `~/.ssh/config could not be read: ${configHosts.error.message}`
              : configHosts.isPending
                ? "Reading ~/.ssh/config…"
                : "Every Host entry in ~/.ssh/config is saved above, or there are none."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {unsaved.map((entry) => (
              <li key={entry.host}>
                <EntityRow
                  icon={<FileCode2 className="size-3.5 text-muted-foreground" strokeWidth={1.7} />}
                  label={entry.host}
                  detail={entry.hostName}
                  actions={
                    <>
                      <Button
                        size="sm"
                        onClick={() => {
                          open({ kind: "ssh", transport: { via: "direct", host: entry.host } });
                          recentActions.record(sshHostRef(entry.host));
                        }}
                      >
                        Connect
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setDraft({
                            kind: "new",
                            prefill: { name: entry.host, host: entry.host },
                          })
                        }
                      >
                        Save
                      </Button>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {draft ? <MachineDialog draft={draft} onClose={() => setDraft(null)} /> : null}
    </div>
  );
}
