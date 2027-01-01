import type {
  RegistryConnection,
  RegistryPlatformImage,
  RegistryRepository,
  RegistryTag,
} from "@faws/contracts";
import { byteSize, relativeTime } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronRight, Layers, Tag } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { KeyValue, KeyValueGrid } from "~/components/kv";
import { Segmented } from "~/components/segmented";
import { FilterInput } from "~/components/toolbar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyButton } from "~/components/ui/copy-button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Input } from "~/components/ui/input";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { TextAction } from "~/components/ui/text-action";
import { NoRegistry } from "~/features/registry/components/NoRegistry";
import { Select } from "~/features/registry/components/Select";
import { useRegistries } from "~/features/registry/useRegistries";
import { useClock } from "~/hooks/useClock";
import { useFilterSearch } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";

interface Place {
  readonly registry?: string | undefined;
  readonly namespace?: string | undefined;
  readonly repository?: string | undefined;
  readonly tag?: string | undefined;
}

/** What a registry holds: its repositories, one's tags, and what is in an image. */
export function RepositoriesPage() {
  const registries = useRegistries();
  const search = useSearch({ from: "/registry/repositories" });
  const navigate = useNavigate();
  const registry = registries.find((entry) => entry.id === search.registry) ?? registries[0];
  // A step deeper or back is one the back button should know; each list has its own filter.
  const go = (place: Place) =>
    void navigate({ to: "/registry/repositories", search: { ...place } });

  if (!registry) return <NoRegistry what="container" />;
  const at = { ...search, registry: registry.id };
  const props = { registry, registries, place: at, go };
  if (search.repository && search.tag) {
    return <ImagePanel {...props} repository={search.repository} tag={search.tag} />;
  }
  if (search.repository) return <TagsPanel {...props} repository={search.repository} />;
  return <RepositoriesPanel key={registry.id} {...props} />;
}

interface PanelProps {
  readonly registry: RegistryConnection;
  readonly registries: ReadonlyArray<RegistryConnection>;
  readonly place: Place;
  readonly go: (place: Place) => void;
}

function RepositoriesPanel({ registry, registries, place, go }: PanelProps) {
  const now = useClock();
  const [filter, setFilter] = useFilterSearch();
  const namespace = place.namespace ?? registry.namespace.split("/")[0] ?? "";
  const [typed, setTyped] = React.useState(namespace);
  const [opening, setOpening] = React.useState("");
  const list = useQuery({
    ...trpc.registry.repositories.queryOptions({ connection: registry.id, namespace }),
    retry: false,
  });
  const rows = list.data?.repositories ?? [];

  const columns: Column<RegistryRepository>[] = [
    {
      id: "repository",
      header: "Repository",
      width: "20rem",
      mono: true,
      value: (row) => row.name,
    },
    {
      id: "about",
      header: "About",
      value: (row) => firstLine(row.description),
      cell: (row) => (
        <span className="text-[12px] text-muted-foreground">{firstLine(row.description)}</span>
      ),
    },
    {
      id: "visibility",
      header: "Visibility",
      width: "7rem",
      value: (row) => (row.isPublic === null ? "" : row.isPublic ? "public" : "private"),
      cell: (row) =>
        row.isPublic === null ? "-" : <Badge>{row.isPublic ? "public" : "private"}</Badge>,
    },
    {
      id: "changed",
      header: "Changed",
      width: "8rem",
      align: "right",
      value: (row) => row.modifiedAt ?? "",
      cell: (row) => (row.modifiedAt ? relativeTime(row.modifiedAt, now) : "-"),
    },
  ];

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={list} refreshLabel="Refresh repositories">
        <PanelTitle>Repositories</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">
          {rows.length}
          {list.data?.truncated ? "+" : ""}
        </span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <RegistryPicker registries={registries} registry={registry} go={go} />
          <FilterInput
            value={filter}
            onChange={setFilter}
            total={rows.length}
            placeholder="Filter repositories"
          />
        </div>
      </PanelHeader>

      <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-3.5 py-2 text-[12px] text-muted-foreground">
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            go({ registry: registry.id, namespace: typed.trim() });
          }}
        >
          <label htmlFor="registry-namespace">Organization</label>
          <Input
            id="registry-namespace"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="everything"
            list="registry-namespaces"
            className="w-44 font-mono"
            spellCheck={false}
          />
          <datalist id="registry-namespaces">
            {(list.data?.namespaces ?? []).map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <Button type="submit">Show</Button>
        </form>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            // A full pull name works as well: what matters is after the host.
            const name = opening.trim().replace(`${registry.host}/`, "");
            const [repository = "", tag] = name.split(":");
            if (repository) go({ registry: registry.id, repository, ...(tag ? { tag } : {}) });
          }}
        >
          <label htmlFor="registry-open">Open by name</label>
          <Input
            id="registry-open"
            value={opening}
            onChange={(event) => setOpening(event.target.value)}
            placeholder="org/app"
            className="w-56 font-mono"
            spellCheck={false}
          />
          <Button type="submit" disabled={opening.trim() === ""}>
            Open
          </Button>
        </form>
        {list.data?.note ? <span>{list.data.note}</span> : null}
        {list.data?.truncated ? <span>There are more than are listed here.</span> : null}
      </div>

      {list.isPending ? (
        <LoadingRows rows={8} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          tableId="registry-repositories"
          rows={rows}
          columns={columns}
          rowKey={(row) => row.name}
          onOpen={(row) => go({ registry: registry.id, namespace, repository: row.name })}
          filter={filter}
          onClearFilter={() => setFilter("")}
          emptyState={
            <EmptyState
              icon={Layers}
              title="Nothing to list"
              hint={
                list.data.note ??
                (namespace
                  ? `Nothing under ${namespace} that this sign in may see.`
                  : "This registry holds no repositories that this sign in may see.")
              }
            />
          }
        />
      )}
    </Panel>
  );
}

function TagsPanel({ registry, place, go, repository }: PanelProps & { repository: string }) {
  const now = useClock();
  const [filter, setFilter] = useFilterSearch();
  const list = useQuery({
    ...trpc.registry.tags.queryOptions({ connection: registry.id, repository }),
    retry: false,
  });
  const rows = list.data?.tags ?? [];
  const detailed = list.data?.detailed ?? false;

  const columns: Column<RegistryTag>[] = [
    { id: "tag", header: "Tag", mono: true, value: (row) => row.name },
    ...(detailed
      ? ([
          {
            id: "digest",
            header: "Digest",
            width: "14rem",
            mono: true,
            value: (row) => row.digest,
            cell: (row) => <span title={row.digest ?? undefined}>{shortDigest(row.digest)}</span>,
          },
          {
            id: "size",
            header: "Size",
            width: "7rem",
            align: "right",
            value: (row) => row.size,
            cell: (row) => (row.size === null ? "-" : byteSize(row.size)),
          },
          {
            id: "changed",
            header: "Changed",
            width: "8rem",
            align: "right",
            value: (row) => row.modifiedAt,
            cell: (row) => (row.modifiedAt ? relativeTime(row.modifiedAt, now) : "-"),
          },
          {
            id: "expires",
            header: "Expires",
            width: "8rem",
            align: "right",
            value: (row) => row.expiresAt ?? "",
            cell: (row) => (row.expiresAt ? relativeTime(row.expiresAt, now) : "-"),
          },
        ] satisfies Column<RegistryTag>[])
      : []),
    {
      id: "pull",
      header: "Pull name",
      width: "8rem",
      align: "right",
      pin: "end",
      value: () => "",
      cell: (row) => (
        <span onClick={(event) => event.stopPropagation()}>
          <CopyButton
            size="xs"
            variant="ghost"
            label="Copy"
            value={`${registry.host}/${repository}:${row.name}`}
          />
        </span>
      ),
    },
  ];

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={list} refreshLabel="Refresh tags">
        <Trail registry={registry} place={place} go={go} />
        <span className="font-mono text-[11px] text-muted-foreground tabular">
          {rows.length}
          {list.data?.truncated ? "+" : ""}
        </span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <FilterInput
            value={filter}
            onChange={setFilter}
            total={rows.length}
            placeholder="Filter tags"
          />
        </div>
      </PanelHeader>
      {list.isPending ? (
        <LoadingRows rows={8} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          tableId={detailed ? "registry-tags" : "registry-tag-names"}
          rows={rows}
          columns={columns}
          rowKey={(row) => row.name}
          onOpen={(row) => go({ ...place, tag: row.name })}
          filter={filter}
          onClearFilter={() => setFilter("")}
          emptyState={<EmptyState icon={Tag} title="No tags" />}
        />
      )}
    </Panel>
  );
}

function ImagePanel({
  registry,
  place,
  go,
  repository,
  tag,
}: PanelProps & { repository: string; tag: string }) {
  const image = useQuery({
    ...trpc.registry.image.queryOptions({ connection: registry.id, repository, reference: tag }),
    retry: false,
  });
  const [platform, setPlatform] = React.useState("");
  const platforms = image.data?.platforms ?? [];
  const shown = platforms.find((entry) => entry.digest === platform) ?? platforms[0];

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={image} refreshLabel="Refresh image">
        <Trail registry={registry} place={place} go={go} />
        {image.data ? (
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <CopyButton
              label="Pull name"
              value={`${registry.host}/${repository}${tag.includes(":") ? "@" : ":"}${tag}`}
            />
            <CopyButton label="By digest" value={`${image.data.name}@${image.data.digest}`} />
          </div>
        ) : null}
      </PanelHeader>
      {image.isPending ? (
        <LoadingRows rows={8} />
      ) : image.isError ? (
        <ErrorState error={image.error} onRetry={() => void image.refetch()} />
      ) : shown ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3.5">
          {platforms.length > 1 ? (
            <Segmented
              className="self-start"
              options={platforms.map((entry) => ({ value: entry.digest, label: entry.platform }))}
              value={shown.digest}
              onChange={setPlatform}
            />
          ) : null}
          <Platform image={shown} />
        </div>
      ) : (
        <EmptyState icon={Layers} title="No image in it" />
      )}
    </Panel>
  );
}

function Platform({ image }: { image: RegistryPlatformImage }) {
  const now = useClock();
  const labels = Object.entries(image.labels);
  return (
    <>
      <KeyValueGrid>
        <KeyValue label="Platform">{image.platform}</KeyValue>
        <KeyValue label="Size, compressed">{byteSize(image.size)}</KeyValue>
        <KeyValue label="Built">
          {image.createdAt ? relativeTime(image.createdAt, now) : "not said"}
        </KeyValue>
        <KeyValue label="Runs as">{image.user ?? "root"}</KeyValue>
        <KeyValue label="Entrypoint">{image.entrypoint.join(" ") || "-"}</KeyValue>
        <KeyValue label="Command">{image.command.join(" ") || "-"}</KeyValue>
        <KeyValue label="Working folder">{image.workingDir ?? "/"}</KeyValue>
        <KeyValue label="Ports">{image.ports.join(", ") || "-"}</KeyValue>
        <KeyValue label="Digest" className="col-span-full">
          {image.digest}
        </KeyValue>
      </KeyValueGrid>
      <Section title={`Layers · ${image.layers.length}`}>
        <ol className="flex flex-col divide-y divide-border/60">
          {image.layers.map((layer, index) => (
            <li
              // An image can hold the same layer twice, such as an empty one.
              // oxlint-disable-next-line react/no-array-index-key
              key={`${layer.digest}:${index}`}
              className="flex gap-4 py-1.5 font-mono text-[11px]"
            >
              <span className="w-20 shrink-0 text-right text-muted-foreground tabular">
                {byteSize(layer.size)}
              </span>
              <span className="min-w-0 flex-1 break-words" title={layer.digest}>
                {instruction(layer.createdBy) ?? layer.digest}
              </span>
            </li>
          ))}
        </ol>
      </Section>
      {image.env.length > 0 ? (
        <Section title={`Environment · ${image.env.length}`}>
          <ul className="font-mono text-[11px] leading-relaxed break-all">
            {image.env.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
      ) : null}
      {labels.length > 0 ? (
        <Section title={`Labels · ${labels.length}`}>
          <dl className="grid grid-cols-[minmax(10rem,auto)_1fr] gap-x-4 gap-y-1 font-mono text-[11px]">
            {labels.map(([name, value]) => (
              <React.Fragment key={name}>
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </React.Fragment>
            ))}
          </dl>
        </Section>
      ) : null}
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <PanelTitle>{title}</PanelTitle>
      {children}
    </section>
  );
}

function Trail({ registry, place, go }: Pick<PanelProps, "registry" | "place" | "go">) {
  const back = { registry: registry.id, namespace: place.namespace };
  return (
    <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
      <TextAction onClick={() => go(back)}>{registry.name}</TextAction>
      <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      {place.tag ? (
        <>
          <TextAction onClick={() => go({ ...back, repository: place.repository })}>
            {place.repository}
          </TextAction>
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate font-mono text-[12px]">{shortDigest(place.tag)}</span>
        </>
      ) : (
        <span className="truncate font-mono text-[12px]">{place.repository}</span>
      )}
    </nav>
  );
}

function RegistryPicker({
  registries,
  registry,
  go,
}: Pick<PanelProps, "registries" | "registry" | "go">) {
  return (
    <Select
      aria-label="Registry"
      value={registry.id}
      onChange={(event) => go({ registry: event.target.value })}
    >
      {registries.map((entry) => (
        <option key={entry.id} value={entry.id}>
          {entry.name}
        </option>
      ))}
    </Select>
  );
}

function shortDigest(digest: string | null): string {
  if (!digest) return "-";
  return digest.startsWith("sha256:") ? digest.slice(0, 19) : digest;
}

/** Descriptions are often a whole README. */
function firstLine(text: string | null): string {
  const line = (text ?? "")
    .split("\n")
    .map((entry) => entry.replace(/[#*_`]+/g, "").trim())
    .find((entry) => entry !== "" && !entry.startsWith("!["));
  return (line ?? "").slice(0, 160);
}

/** Without the shell every instruction is wrapped in. */
function instruction(createdBy: string | null): string | null {
  return createdBy?.replace(/^\/bin\/sh -c (?:#\(nop\)\s*)?/, "").trim() || null;
}
