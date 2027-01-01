import type { KubeBuildConfigInfo } from "@faws/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Wrench } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { FormError } from "~/components/form";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { DisabledHint, useDisabledReason } from "~/components/WriteGuard";
import { KubeListPanel, useKubeFeature } from "~/features/kube/components/KubeListPanel";
import { useFilterSearch } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";
import { useKubeScope } from "~/stores/scope";

/** What OpenShift builds images from, and a button that builds one now. */
export function BuildConfigsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { context, namespace, ready } = useKubeScope();
  const [filter, setFilter] = useFilterSearch();
  const enabled = useKubeFeature((data) => data.builds) && ready;
  const configs = useQuery({
    ...trpc.kubernetes.buildConfigs.queryOptions({ context, namespace }),
    enabled,
    retry: false,
  });
  const cannotWrite = useDisabledReason("write");
  const start = useMutation(
    trpc.kubernetes.startBuild.mutationOptions({
      onSuccess: (build) => {
        void queryClient.invalidateQueries({ queryKey: trpc.kubernetes.builds.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.kubernetes.buildConfigs.queryKey() });
        void navigate({ to: "/kubernetes/builds", search: { build: build.name } });
      },
    }),
  );
  const rows = configs.data ?? [];

  const columns = React.useMemo<Column<KubeBuildConfigInfo>[]>(
    () => [
      { id: "name", header: "Build config", width: "11rem", value: (row) => row.name },
      { id: "strategy", header: "Strategy", width: "7rem", value: (row) => row.strategy },
      {
        id: "source",
        header: "Source",
        mono: true,
        value: (row) => [row.gitUri ?? row.sourceType, row.gitRef, row.contextDir].join(" "),
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span>{row.gitUri ?? row.sourceType}</span>
            {row.gitRef || row.contextDir ? (
              <span className="text-[10.5px] text-muted-foreground">
                {[row.gitRef, row.contextDir].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </span>
        ),
      },
      { id: "from", header: "Built on", mono: true, value: (row) => row.builderImage },
      { id: "output", header: "Goes to", mono: true, value: (row) => row.output },
      {
        id: "triggers",
        header: "Starts on",
        width: "9rem",
        value: (row) => row.triggers.join(", "),
      },
      {
        id: "builds",
        header: "Builds",
        width: "5rem",
        align: "right",
        value: (row) => row.lastVersion,
        cell: (row) => <span className="font-mono text-[11px] tabular">{row.lastVersion}</span>,
      },
      {
        id: "start",
        header: "Build",
        width: "7rem",
        align: "right",
        pin: "end",
        value: () => "",
        cell: (row) => (
          <span onClick={(event) => event.stopPropagation()}>
            <DisabledHint reason={cannotWrite}>
              <Button
                size="xs"
                disabled={cannotWrite !== null || start.isPending}
                onClick={() => start.mutate({ context, namespace: row.namespace, name: row.name })}
              >
                Start build
              </Button>
            </DisabledHint>
          </span>
        ),
      },
    ],
    [cannotWrite, context, start],
  );

  return (
    <KubeListPanel
      title="Build configs"
      query={configs}
      count={rows.length}
      filter={filter}
      onFilter={setFilter}
      placeholder="Filter… (try strategy:Docker)"
      enabled={enabled}
    >
      {start.error ? (
        <div className="px-3.5 py-2">
          <FormError error={start.error} />
        </div>
      ) : null}
      <DataTable
        tableId="kube-build-configs"
        rows={rows}
        columns={columns}
        rowKey={(row) => row.name}
        onOpen={(row) =>
          void navigate({ to: "/kubernetes/builds", search: { q: `config:${row.name}` } })
        }
        filter={filter}
        onClearFilter={() => setFilter("")}
        emptyState={
          <EmptyState
            icon={Wrench}
            title="No build configs"
            hint={`Nothing in ${context} / ${namespace}`}
          />
        }
      />
    </KubeListPanel>
  );
}
