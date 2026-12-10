import type { PostgresConnection } from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus, ShieldAlert } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { ConnectionDialog } from "~/features/postgres/components/ConnectionDialog";
import { usePostgresConnections } from "~/features/postgres/usePostgresConnections";
import { trpc } from "~/lib/trpc";

export function ConnectionsList() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editing, setEditing] = React.useState<PostgresConnection | null | "new">(null);
  const rows = usePostgresConnections();
  const credentials = useQuery(trpc.postgres.credentials.queryOptions());
  const withPassword = React.useMemo(
    () =>
      new Set(
        (credentials.data ?? []).filter((entry) => entry.hasPassword).map((entry) => entry.id),
      ),
    [credentials.data],
  );
  const remove = useMutation(
    trpc.postgres.remove.mutationOptions({ onSuccess: () => void queryClient.invalidateQueries() }),
  );

  return (
    <Panel className="shrink-0">
      <PanelHeader refresh={credentials} refreshLabel="stored passwords">
        <PanelTitle>Databases</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
        <Button size="sm" className="ml-auto" onClick={() => setEditing("new")}>
          <Plus className="size-3" /> Add
        </Button>
      </PanelHeader>

      {rows.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">
          Add a PostgreSQL database by host and port to browse its tables, filter and edit rows, run
          SQL and see how its tables relate.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {rows.map((connection) => (
            <li key={connection.id}>
              <EntityRow
                label={connection.name}
                detail={`${connection.user}@${connection.host}:${connection.port}/${connection.database}${
                  withPassword.has(connection.id) ? "" : " · no password stored"
                }`}
                badges={
                  connection.sslMode === "verify-full" ? null : (
                    <Badge tone="warning">
                      <ShieldAlert className="size-3" strokeWidth={2} />
                      {connection.sslMode === "disable" ? "plain text" : "unverified"}
                    </Badge>
                  )
                }
                actions={
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void navigate({
                          to: "/postgres/databases/$connection",
                          params: { connection: connection.id },
                        })
                      }
                    >
                      Open
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(connection)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => remove.mutate({ id: connection.id })}
                    >
                      Remove
                    </Button>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}

      {editing !== null ? (
        <ConnectionDialog
          connection={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}
