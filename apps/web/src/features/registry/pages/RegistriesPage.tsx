import type { RegistryConnection } from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus, ShieldAlert } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { RegistryDialog } from "~/features/registry/components/RegistryDialog";
import { useRegistries } from "~/features/registry/useRegistries";
import { trpc } from "~/lib/trpc";

export function RegistriesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const rows = useRegistries();
  const [editing, setEditing] = React.useState<RegistryConnection | "new" | null>(null);
  const credentials = useQuery(trpc.registry.credentials.queryOptions());
  const stored = new Map((credentials.data ?? []).map((entry) => [entry.id, entry]));
  const remove = useMutation(
    trpc.registry.remove.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries({ queryKey: trpc.registry.pathKey() }),
    }),
  );

  return (
    <Panel className="shrink-0">
      <PanelHeader refresh={credentials} refreshLabel="stored passwords">
        <PanelTitle>Container registries</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
        <Button className="ml-auto" onClick={() => setEditing("new")}>
          <Plus className="size-3" /> Add
        </Button>
      </PanelHeader>
      {rows.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">
          Add quay.io, your own Quay, Harbor, Docker Hub or any other registry to push images to it
          and look at what it holds. Neither Docker nor Podman is needed.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id}>
              <EntityRow
                label={row.name}
                detail={[
                  `${row.host}${row.namespace ? `/${row.namespace}` : ""}`,
                  row.username || "not signed in",
                  ...(row.username && !stored.get(row.id)?.hasPassword
                    ? ["no password stored"]
                    : []),
                ].join(" · ")}
                badges={
                  <>
                    {row.plainHttp ? (
                      <Badge tone="warning">
                        <ShieldAlert className="size-3" strokeWidth={2} />
                        plain text
                      </Badge>
                    ) : null}
                    {stored.get(row.id)?.hasApiToken ? <Badge>Quay API</Badge> : null}
                  </>
                }
                actions={
                  <>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void navigate({
                          to: "/registry/repositories",
                          search: { registry: row.id },
                        })
                      }
                    >
                      Browse
                    </Button>
                    <Button onClick={() => setEditing(row)}>Edit</Button>
                    <Button variant="danger" onClick={() => remove.mutate({ id: row.id })}>
                      Remove
                    </Button>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <RegistryDialog
          connection={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}
