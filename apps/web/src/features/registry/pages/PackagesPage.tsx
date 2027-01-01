import {
  PACKAGE_ECOSYSTEM_LABELS,
  type PackageDetails,
  type PackageRegistry,
  type PackageSummary,
  type PackageVersion,
} from "@faws/contracts";
import { byteSize, relativeTime } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Boxes, ChevronRight, ExternalLink } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { KeyValue, KeyValueGrid } from "~/components/kv";
import { FilterInput } from "~/components/toolbar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyIcon } from "~/components/ui/copy-button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Input } from "~/components/ui/input";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { TextAction } from "~/components/ui/text-action";
import { NoRegistry } from "~/features/registry/components/NoRegistry";
import { Select } from "~/features/registry/components/Select";
import { usePackageRegistries } from "~/features/registry/useRegistries";
import { useClock } from "~/hooks/useClock";
import { useFilterSearch } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";

interface Place {
  readonly registry?: string | undefined;
  readonly find?: string | undefined;
  readonly name?: string | undefined;
  readonly version?: string | undefined;
}

/** What a package registry holds: a search, and one package's versions, files and needs. */
export function PackagesPage() {
  const registries = usePackageRegistries();
  const search = useSearch({ from: "/packages/browse" });
  const navigate = useNavigate();
  const registry = registries.find((entry) => entry.id === search.registry) ?? registries[0];
  const go = (place: Place) => void navigate({ to: "/packages/browse", search: { ...place } });

  if (!registry) return <NoRegistry what="package" />;
  return search.name ? (
    <PackagePanel registry={registry} place={search} name={search.name} go={go} />
  ) : (
    <SearchPanel
      key={registry.id}
      registry={registry}
      registries={registries}
      place={search}
      go={go}
    />
  );
}

function SearchPanel({
  registry,
  registries,
  place,
  go,
}: {
  registry: PackageRegistry;
  registries: ReadonlyArray<PackageRegistry>;
  place: Place;
  go: (place: Place) => void;
}) {
  const now = useClock();
  const [typed, setTyped] = React.useState(place.find ?? "");
  const query = place.find ?? "";
  const found = useQuery({
    ...trpc.registry.packages.search.queryOptions({ registry: registry.id, query }),
    retry: false,
  });
  const rows = found.data?.packages ?? [];

  const columns: Column<PackageSummary>[] = [
    { id: "package", header: "Package", width: "16rem", mono: true, value: (row) => row.name },
    {
      id: "about",
      header: "About",
      value: (row) => row.description,
      cell: (row) => (
        <span className="text-[12px] text-muted-foreground">{row.description ?? ""}</span>
      ),
    },
    { id: "version", header: "Newest", width: "8rem", mono: true, value: (row) => row.version },
    {
      id: "changed",
      header: "Changed",
      width: "8rem",
      align: "right",
      value: (row) => row.modifiedAt,
      cell: (row) => (row.modifiedAt ? relativeTime(row.modifiedAt, now) : "-"),
    },
  ];

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={found} refreshLabel="Search again">
        <PanelTitle>Packages</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">
          {rows.length}
          {found.data?.total && found.data.total > rows.length ? ` of ${found.data.total}` : ""}
        </span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <Select
            aria-label="Registry"
            value={registry.id}
            onChange={(event) => go({ registry: event.target.value })}
          >
            {registries.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({PACKAGE_ECOSYSTEM_LABELS[entry.ecosystem]})
              </option>
            ))}
          </Select>
        </div>
      </PanelHeader>
      <form
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3.5 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          go({ registry: registry.id, find: typed.trim() || undefined });
        }}
      >
        <Input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder={`Search ${registry.name}`}
          aria-label={`Search ${registry.name}`}
          className="w-72"
          spellCheck={false}
          autoFocus
        />
        <Button type="submit" variant="default">
          Search
        </Button>
        <Button
          disabled={typed.trim() === ""}
          type="button"
          onClick={() => go({ registry: registry.id, find: place.find, name: typed.trim() })}
        >
          Open by exact name
        </Button>
        {found.data?.note ? (
          <span className="text-[12px] text-muted-foreground">{found.data.note}</span>
        ) : null}
      </form>
      {found.isPending ? (
        <LoadingRows rows={8} />
      ) : found.isError ? (
        <ErrorState error={found.error} onRetry={() => void found.refetch()} />
      ) : (
        <DataTable
          tableId="package-search"
          rows={rows}
          columns={columns}
          rowKey={(row) => row.name}
          onOpen={(row) => go({ registry: registry.id, find: place.find, name: row.name })}
          emptyState={
            <EmptyState
              icon={Boxes}
              title={found.data.note ? "Nothing to list" : "Nothing found"}
              hint={found.data.note ?? (query ? `Nothing matches ${query}.` : "It is empty.")}
            />
          }
        />
      )}
    </Panel>
  );
}

function PackagePanel({
  registry,
  place,
  name,
  go,
}: {
  registry: PackageRegistry;
  place: Place;
  name: string;
  go: (place: Place) => void;
}) {
  const details = useQuery({
    ...trpc.registry.packages.details.queryOptions({
      registry: registry.id,
      name,
      ...(place.version ? { version: place.version } : {}),
    }),
    retry: false,
    // The versions stay on screen while another one's details arrive.
    placeholderData: (previous) => (previous?.name === name ? previous : undefined),
  });
  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={details} refreshLabel="Refresh package">
        <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5">
          <TextAction onClick={() => go({ registry: registry.id, find: place.find })}>
            {registry.name}
          </TextAction>
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate font-mono text-[12px]">{name}</span>
        </nav>
        <Badge tone="info">{PACKAGE_ECOSYSTEM_LABELS[registry.ecosystem]}</Badge>
      </PanelHeader>
      {details.isPending ? (
        <LoadingRows rows={8} />
      ) : details.isError ? (
        <ErrorState error={details.error} onRetry={() => void details.refetch()} />
      ) : details.data ? (
        <Details
          details={details.data}
          onVersion={(version) => go({ ...place, registry: registry.id, version })}
        />
      ) : (
        <EmptyState
          icon={Boxes}
          title={`${name} is not in ${registry.name}`}
          hint="Names have to be exact here."
        />
      )}
    </Panel>
  );
}

function Details({
  details,
  onVersion,
}: {
  details: PackageDetails;
  onVersion: (version: string) => void;
}) {
  const now = useClock();
  const [filter, setFilter] = useFilterSearch();
  const { selected } = details;
  const has = (pick: (version: PackageVersion) => unknown) =>
    details.versions.some((version) => pick(version) !== null);

  const columns: Column<PackageVersion>[] = [
    {
      id: "version",
      header: "Version",
      value: (row) => `${row.version} ${row.tags.join(" ")} ${row.withdrawn ?? ""}`,
      cell: (row) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[12px]">{row.version}</span>
          {row.tags.map((tag) => (
            <Badge key={tag} tone="primary">
              {tag}
            </Badge>
          ))}
          {row.version === selected?.version ? <Badge>shown</Badge> : null}
          {row.withdrawn ? <span className="text-[11px] text-warning">{row.withdrawn}</span> : null}
        </span>
      ),
    },
    ...(has((version) => version.size)
      ? ([
          {
            id: "size",
            header: details.ecosystem === "npm" ? "Unpacked" : "Size",
            width: "6.5rem",
            align: "right",
            value: (row) => row.size,
            cell: (row) => (row.size === null ? "-" : byteSize(row.size)),
          },
        ] satisfies Column<PackageVersion>[])
      : []),
    ...(has((version) => version.publishedAt)
      ? ([
          {
            id: "published",
            header: "Published",
            width: "8rem",
            align: "right",
            value: (row) => row.publishedAt,
            cell: (row) => (row.publishedAt ? relativeTime(row.publishedAt, now) : "-"),
          },
        ] satisfies Column<PackageVersion>[])
      : []),
  ];

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-2 lg:grid-rows-1">
      <div className="flex min-h-0 flex-col gap-3 overflow-auto border-b border-border p-3.5 lg:border-r lg:border-b-0">
        {details.description ? <p className="text-[13px]">{details.description}</p> : null}
        {selected ? (
          <div className="flex items-center gap-2 rounded-md bg-muted px-2.5 py-1.5 font-mono text-[11.5px]">
            <span className="min-w-0 flex-1 break-all">{selected.install}</span>
            <CopyIcon value={selected.install} label="install command" />
          </div>
        ) : null}
        <KeyValueGrid className="lg:grid-cols-2 xl:grid-cols-3">
          <KeyValue label="Version">{selected?.version ?? "-"}</KeyValue>
          <KeyValue label="Licence">{details.license ?? "not said"}</KeyValue>
          {selected?.requires ? <KeyValue label="Needs">{selected.requires}</KeyValue> : null}
          <Address label="Home page" url={details.homepage} />
          <Address label="Source" url={details.repository} />
        </KeyValueGrid>
        {selected ? (
          <>
            <PanelTitle>Files · {selected.files.length}</PanelTitle>
            <ul className="flex flex-col gap-1.5 font-mono text-[11px]">
              {selected.files.map((file) => (
                <li key={file.name}>
                  <span className="break-all">{file.name}</span>
                  {file.size === null ? null : (
                    <span className="ml-2 text-muted-foreground">{byteSize(file.size)}</span>
                  )}
                  {file.digest ? (
                    <span className="block break-all text-muted-foreground/70">{file.digest}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <PanelTitle>Dependencies · {selected.dependencies?.length ?? "?"}</PanelTitle>
            {selected.dependencies === null ? (
              <p className="text-[12px] text-muted-foreground">
                This index does not say what the package needs.
              </p>
            ) : selected.dependencies.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">None.</p>
            ) : (
              <ul className="flex flex-col gap-1 font-mono text-[11.5px]">
                {selected.dependencies.map((dependency) => (
                  <li key={`${dependency.name} ${dependency.range} ${dependency.kind ?? ""}`}>
                    {dependency.name}{" "}
                    <span className="text-muted-foreground">{dependency.range}</span>
                    {dependency.kind ? (
                      <span className="ml-1.5 text-muted-foreground/70">({dependency.kind})</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3.5 py-2">
          <PanelTitle>Versions · {details.versions.length}</PanelTitle>
          <span className="ml-auto min-w-0">
            <FilterInput
              value={filter}
              onChange={setFilter}
              total={details.versions.length}
              placeholder="Filter versions"
            />
          </span>
        </div>
        <DataTable
          tableId="package-versions"
          rows={details.versions}
          columns={columns}
          rowKey={(row) => row.version}
          onOpen={(row) => onVersion(row.version)}
          filter={filter}
          onClearFilter={() => setFilter("")}
        />
      </div>
    </div>
  );
}

function Address({ label, url }: { label: string; url: string | null }) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return (
    <KeyValue label={label}>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 break-all hover:underline"
      >
        {url.replace(/^https?:\/\/(www\.)?/, "")}
        <ExternalLink className="size-3 shrink-0" aria-hidden />
      </a>
    </KeyValue>
  );
}
