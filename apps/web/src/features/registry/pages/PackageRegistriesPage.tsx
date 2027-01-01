import { PACKAGE_ECOSYSTEM_LABELS, type PackageRegistry } from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus, ShieldAlert } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { PackageRegistryDialog } from "~/features/registry/components/PackageRegistryDialog";
import { usePackageRegistries } from "~/features/registry/useRegistries";
import { trpc } from "~/lib/trpc";

export function PackageRegistriesPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const rows = usePackageRegistries();
  const [editing, setEditing] = React.useState<PackageRegistry | "new" | null>(null);
  const withToken = useQuery(trpc.registry.packages.withToken.queryOptions());
  const stored = new Set(withToken.data ?? []);
  const remove = useMutation(
    trpc.registry.packages.remove.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.registry.packages.pathKey() }),
    }),
  );

  return (
    <Panel className="shrink-0">
      <PanelHeader refresh={withToken} refreshLabel="stored tokens">
        <PanelTitle>Package registries</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
        <Button className="ml-auto" onClick={() => setEditing("new")}>
          <Plus className="size-3" /> Add
        </Button>
      </PanelHeader>
      {rows.length === 0 ? (
        <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">
          Add an npm, Cargo or PyPI registry, public or your own (Nexus, Artifactory, Verdaccio,
          devpi and others), to publish packages to it and look at what it holds.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id}>
              <EntityRow
                label={row.name}
                detail={`${row.url}${stored.has(row.id) ? "" : " · no token stored"}`}
                badges={
                  <>
                    <Badge tone="info">{PACKAGE_ECOSYSTEM_LABELS[row.ecosystem]}</Badge>
                    {row.url.startsWith("http:") ? (
                      <Badge tone="warning">
                        <ShieldAlert className="size-3" strokeWidth={2} />
                        plain text
                      </Badge>
                    ) : null}
                  </>
                }
                actions={
                  <>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void navigate({ to: "/packages/browse", search: { registry: row.id } })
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
        <PackageRegistryDialog
          registry={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}
