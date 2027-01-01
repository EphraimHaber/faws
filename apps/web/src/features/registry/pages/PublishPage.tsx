import {
  PACKAGE_ECOSYSTEM_LABELS,
  PACKAGE_ECOSYSTEMS,
  type PackageEcosystem,
  type PackagePublish,
  type PackageRegistry,
  type StagedPackage,
} from "@faws/contracts";
import { byteSize } from "@faws/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Boxes } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { FormError } from "~/components/form";
import { FilterInput } from "~/components/toolbar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { textActionClass } from "~/components/ui/text-action";
import { DisabledHint, useDisabledReason } from "~/components/WriteGuard";
import { collectPackages } from "~/features/registry/collect";
import { DropArea } from "~/features/registry/components/DropArea";
import { PackageRegistryDialog } from "~/features/registry/components/PackageRegistryDialog";
import { ReviewCertificate } from "~/features/registry/components/ReviewCertificate";
import { Select } from "~/features/registry/components/Select";
import { usePublishDraft } from "~/features/registry/publishDraft";
import { packageUploads } from "~/features/registry/pushDraft";
import { usePackageRegistries } from "~/features/registry/useRegistries";
import { useFilterSearch } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";

const POLL_MS = 700;
/** Rows drawn at first and added at each end; a mirror drop can be thousands. */
const PAGE = 300;

interface Row extends StagedPackage {
  readonly registry: PackageRegistry | null;
  readonly publish: PackagePublish | null;
}

export function PublishPage() {
  const queryClient = useQueryClient();
  const registries = usePackageRegistries();
  const draft = usePublishDraft();
  const [filter, setFilter] = useFilterSearch();
  const [adding, setAdding] = React.useState(false);
  const [shown, setShown] = React.useState(PAGE);

  const staged = useQuery(trpc.registry.packages.staged.queryOptions());
  const publishes = useQuery({
    ...trpc.registry.packages.publishes.queryOptions(),
    refetchInterval: (query) =>
      query.state.data?.some((entry) => entry.finishedAt === null) ? POLL_MS : false,
  });
  const refreshPublishes = () =>
    void queryClient.invalidateQueries({
      queryKey: trpc.registry.packages.publishes.queryKey(),
    });

  React.useEffect(
    () =>
      packageUploads.onAnswer((drop) => {
        void queryClient.invalidateQueries({ queryKey: trpc.registry.packages.staged.queryKey() });
        usePublishDraft.setState((state) => ({
          selected: new Set([...state.selected, ...drop.packages.map((item) => item.id)]),
        }));
      }),
    [queryClient],
  );

  const rows = React.useMemo<Row[]>(() => {
    const latest = new Map<string, PackagePublish>();
    for (const entry of publishes.data ?? [])
      latest.set(`${entry.package}|${entry.registry}`, entry);
    return (staged.data ?? []).map((item) => {
      const fitting = registries.filter((entry) => entry.ecosystem === item.ecosystem);
      const chosen = draft.overrides[item.id] ?? draft.registries[item.ecosystem];
      const registry =
        fitting.find((entry) => entry.id === chosen) ??
        // With several to choose from, one of them may well be the public one.
        (fitting.length === 1 ? fitting[0]! : null);
      return Object.assign({}, item, {
        registry,
        publish: latest.get(`${item.id}|${registry?.id ?? ""}`) ?? null,
      });
    });
  }, [staged.data, publishes.data, registries, draft]);

  const kinds = PACKAGE_ECOSYSTEMS.filter((kind) => rows.some((row) => row.ecosystem === kind));
  const homeless = kinds.filter((kind) => !registries.some((entry) => entry.ecosystem === kind));
  const selected = rows.filter((row) => draft.selected.has(row.id));
  const ready = selected.filter(
    (row) =>
      row.registry !== null &&
      (row.publish === null ||
        row.publish.status === "failed" ||
        row.publish.status === "cancelled"),
  );
  const active = rows.filter((row) => row.publish !== null && row.publish.finishedAt === null);
  const count = (status: PackagePublish["status"]) =>
    rows.filter((row) => row.publish?.status === status).length;

  const publish = useMutation(
    trpc.registry.packages.publish.mutationOptions({ onSettled: refreshPublishes }),
  );
  const cancel = useMutation(
    trpc.registry.packages.cancel.mutationOptions({ onSettled: refreshPublishes }),
  );
  const discard = useMutation(
    trpc.registry.packages.discard.mutationOptions({
      onSettled: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.registry.packages.staged.queryKey() }),
    }),
  );
  const cannotWrite = useDisabledReason("write");

  const columns: Column<Row>[] = [
    {
      id: "package",
      header: "Package",
      width: "18rem",
      value: (row) => row.name,
      cell: (row) => (
        <span className="flex flex-col gap-0.5">
          <span className="text-[12.5px]">{row.name}</span>
          <span className="font-mono text-[10.5px] text-muted-foreground">{row.path}</span>
        </span>
      ),
    },
    { id: "version", header: "Version", width: "8rem", mono: true, value: (row) => row.version },
    {
      id: "kind",
      header: "Kind",
      width: "8rem",
      value: (row) => `${PACKAGE_ECOSYSTEM_LABELS[row.ecosystem]} ${row.kind}`,
      cell: (row) => (
        <span className="flex items-center gap-1.5">
          <Badge tone="info">{PACKAGE_ECOSYSTEM_LABELS[row.ecosystem]}</Badge>
          {row.ecosystem === "pypi" ? (
            <span className="font-mono text-[10.5px] text-muted-foreground">{row.kind}</span>
          ) : null}
        </span>
      ),
    },
    {
      id: "size",
      header: "Size",
      width: "6rem",
      align: "right",
      value: (row) => row.size,
      cell: (row) => <span className="font-mono text-[11px]">{byteSize(row.size)}</span>,
    },
    {
      id: "registry",
      header: "Goes to",
      width: "12rem",
      value: (row) => row.registry?.name ?? "nowhere yet",
      cell: (row) => {
        const fitting = registries.filter((entry) => entry.ecosystem === row.ecosystem);
        if (fitting.length < 2) {
          return row.registry?.name ?? <span className="text-warning">no registry for it</span>;
        }
        return (
          <Select
            aria-label={`Registry for ${row.name}`}
            className="w-full"
            value={row.registry?.id ?? ""}
            onChange={(event) =>
              usePublishDraft.setState((state) => ({
                overrides: { ...state.overrides, [row.id]: event.target.value },
              }))
            }
          >
            {row.registry ? null : (
              <option value="" disabled>
                Choose
              </option>
            )}
            {fitting.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </Select>
        );
      },
    },
    {
      id: "status",
      header: "Status",
      width: "14rem",
      pin: "end",
      value: (row) => STATUS[row.publish?.status ?? "none"],
      cell: (row) => <Status publish={row.publish} />,
    },
  ];

  return (
    <DropArea
      queue={packageUploads}
      collect={collectPackages}
      dropLabel="Drop to find the packages in it"
      hint={
        <>
          Drop packages, a folder of them, or zips and tars full of them: npm <code>.tgz</code>,
          Cargo <code>.crate</code>, Python <code>.whl</code> and <code>.tar.gz</code>.
        </>
      }
    >
      <Panel className="min-h-80 flex-1">
        <PanelHeader refresh={[staged, publishes]} refreshLabel="Refresh packages">
          <PanelTitle>Packages</PanelTitle>
          <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <FilterInput
              value={filter}
              onChange={setFilter}
              total={rows.length}
              placeholder="Filter… (try status:failed)"
            />
          </div>
        </PanelHeader>

        {rows.length > 0 ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3.5 py-2">
            <DisabledHint reason={cannotWrite}>
              <Button
                variant="default"
                disabled={cannotWrite !== null || ready.length === 0 || publish.isPending}
                onClick={() =>
                  publish.mutate({
                    items: ready.flatMap((row) =>
                      row.registry ? [{ package: row.id, registry: row.registry.id }] : [],
                    ),
                  })
                }
              >
                {ready.length === 0 ? "Publish selected" : `Publish ${ready.length} selected`}
              </Button>
            </DisabledHint>
            {active.length > 0 ? (
              <Button
                variant="ghost"
                onClick={() =>
                  new Set(active.map((row) => row.registry?.id ?? "")).forEach((id) =>
                    cancel.mutate({ registry: id }),
                  )
                }
              >
                Stop {active.length}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              disabled={selected.length === 0}
              onClick={() => discard.mutate({ ids: selected.map((row) => row.id) })}
            >
              Remove selected
            </Button>
            <span className="text-[11.5px] text-muted-foreground">
              {cannotWrite ? (
                <>
                  {cannotWrite}{" "}
                  <Link to="/settings" className={textActionClass}>
                    settings
                  </Link>
                </>
              ) : (
                [
                  [count("done"), "published"],
                  [count("exists"), "already there"],
                  [count("failed"), "failed"],
                ]
                  .filter(([amount]) => amount)
                  .map(([amount, what]) => `${amount} ${what}`)
                  .join(" · ")
              )}
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-3">
              {kinds.map((kind) => (
                <RegistryFor key={kind} kind={kind} registries={registries} />
              ))}
              {homeless.length > 0 ? (
                <Button onClick={() => setAdding(true)}>
                  Add a registry for{" "}
                  {homeless.map((kind) => PACKAGE_ECOSYSTEM_LABELS[kind]).join(" and ")}
                </Button>
              ) : null}
            </span>
          </div>
        ) : null}
        {publish.error ? (
          <div className="shrink-0 px-3.5 py-2">
            <FormError error={publish.error} />
          </div>
        ) : null}

        {staged.isError ? (
          <ErrorState error={staged.error} onRetry={() => void staged.refetch()} />
        ) : (
          <DataTable
            tableId="package-publish"
            // Filtering looks at every row, so a filtered list is never cut short.
            rows={filter ? rows : rows.slice(0, shown)}
            columns={columns}
            rowKey={(row) => row.id}
            filter={filter}
            onClearFilter={() => setFilter("")}
            onEndReached={() => setShown((count) => (count < rows.length ? count + PAGE : count))}
            selection={{
              selected: draft.selected,
              onChange: (next) => usePublishDraft.setState({ selected: next }),
            }}
            emptyState={
              <EmptyState
                icon={Boxes}
                title="No packages yet"
                hint="Drop them anywhere on this page. Nothing is sent until you press Publish."
              />
            }
          />
        )}
      </Panel>
      {adding ? <PackageRegistryDialog registry={null} onClose={() => setAdding(false)} /> : null}
    </DropArea>
  );
}

function RegistryFor({
  kind,
  registries,
}: {
  kind: PackageEcosystem;
  registries: ReadonlyArray<PackageRegistry>;
}) {
  const chosen = usePublishDraft((state) => state.registries[kind]);
  const fitting = registries.filter((entry) => entry.ecosystem === kind);
  if (fitting.length < 2) return null;
  return (
    <label className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      {PACKAGE_ECOSYSTEM_LABELS[kind]} to
      <Select
        value={fitting.find((entry) => entry.id === chosen)?.id ?? ""}
        onChange={(event) =>
          usePublishDraft.setState((state) => ({
            registries: { ...state.registries, [kind]: event.target.value },
          }))
        }
      >
        <option value="" disabled>
          Choose
        </option>
        {fitting.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.name}
          </option>
        ))}
      </Select>
    </label>
  );
}

const STATUS: Record<PackagePublish["status"] | "none", string> = {
  none: "waiting",
  queued: "in line",
  running: "publishing",
  done: "published",
  exists: "already there",
  failed: "failed",
  cancelled: "stopped",
};

function Status({ publish }: { publish: PackagePublish | null }) {
  if (!publish) return null;
  if (publish.status === "failed") {
    return (
      <span className="flex flex-col items-start gap-1">
        <span className="text-[11.5px] text-danger">{publish.error?.message}</span>
        <ReviewCertificate error={publish.error} />
      </span>
    );
  }
  if (publish.status === "queued" || publish.status === "cancelled") {
    return (
      <span className="text-[11.5px] text-muted-foreground">
        {publish.status === "queued" ? "In line" : "Stopped"}
      </span>
    );
  }
  return (
    <Badge
      tone={
        publish.status === "done" ? "success" : publish.status === "running" ? "primary" : "neutral"
      }
      title={
        publish.status === "exists"
          ? "The registry already had this version, so nothing was sent."
          : undefined
      }
    >
      {STATUS[publish.status]}
    </Badge>
  );
}
