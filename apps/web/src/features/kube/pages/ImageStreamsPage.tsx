import type { KubeImageStreamTagInfo } from "@faws/contracts";
import { relativeTime } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { Layers, X } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyButton, CopyIcon } from "~/components/ui/copy-button";
import { EmptyState } from "~/components/ui/empty";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { KubeListPanel, useKubeFeature } from "~/features/kube/components/KubeListPanel";
import { useClock } from "~/hooks/useClock";
import { parseText, useFilterSearch, useSearchState } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";
import { useKubeScope } from "~/stores/scope";

/** A tag, or a stream that has none yet and would otherwise be missing. */
interface Row {
  readonly key: string;
  readonly stream: string;
  readonly createdAt: string | null;
  readonly tag: KubeImageStreamTagInfo | null;
}

/** OpenShift's image streams, one row a tag: what it points at, and what it did before. */
export function ImageStreamsPage() {
  const now = useClock();
  const { context, namespace, ready } = useKubeScope();
  const [filter, setFilter] = useFilterSearch();
  const [openKey, setOpenKey] = useSearchState<string>({
    key: "tag",
    fallback: "",
    parse: parseText,
  });
  const enabled = useKubeFeature((data) => data.imageStreams) && ready;
  const streams = useQuery({
    ...trpc.kubernetes.imageStreams.queryOptions({ context, namespace }),
    enabled,
    retry: false,
  });

  const rows = React.useMemo<Row[]>(
    () =>
      (streams.data ?? []).flatMap((stream): Row[] =>
        stream.tags.length === 0
          ? [{ key: stream.name, stream: stream.name, createdAt: stream.createdAt, tag: null }]
          : stream.tags.map((tag) => ({
              key: `${stream.name}:${tag.tag}`,
              stream: stream.name,
              createdAt: stream.createdAt,
              tag,
            })),
      ),
    [streams.data],
  );
  const open = rows.find((row) => row.key === openKey)?.tag ?? null;

  const columns = React.useMemo<Column<Row>[]>(
    () => [
      { id: "stream", header: "Stream", width: "13rem", value: (row) => row.stream },
      {
        id: "tag",
        header: "Tag",
        width: "10rem",
        mono: true,
        value: (row) => row.tag?.tag ?? "",
        cell: (row) => row.tag?.tag ?? <span className="text-muted-foreground">no tags yet</span>,
      },
      {
        id: "image",
        header: "Image",
        width: "12rem",
        mono: true,
        value: (row) => row.tag?.history[0]?.image ?? "",
        cell: (row) => row.tag?.history[0]?.image.slice(0, 19) ?? "-",
      },
      {
        id: "from",
        header: "Follows",
        mono: true,
        value: (row) => row.tag?.from ?? "",
        cell: (row) => (
          <span className="flex flex-col items-start gap-1">
            <span>{row.tag?.from ?? "-"}</span>
            {row.tag?.scheduled ? <Badge tone="info">checked on a schedule</Badge> : null}
            {row.tag?.problem ? (
              <span className="font-sans text-[11px] text-danger">{row.tag.problem}</span>
            ) : null}
          </span>
        ),
      },
      {
        id: "revisions",
        header: "Images",
        width: "6rem",
        align: "right",
        value: (row) => row.tag?.history.length ?? 0,
      },
      {
        id: "updated",
        header: "Updated",
        width: "7rem",
        align: "right",
        value: (row) => row.tag?.history[0]?.createdAt ?? row.createdAt,
        cell: (row) => relativeTime(row.tag?.history[0]?.createdAt ?? row.createdAt, now),
      },
    ],
    [now],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <KubeListPanel
        title="Image streams"
        query={streams}
        count={rows.length}
        filter={filter}
        onFilter={setFilter}
        placeholder="Filter… (try stream:api)"
        enabled={enabled}
      >
        <DataTable
          tableId="kube-image-streams"
          rows={rows}
          columns={columns}
          rowKey={(row) => row.key}
          onOpen={(row) => setOpenKey(row.key === openKey || !row.tag ? "" : row.key)}
          filter={filter}
          onClearFilter={() => setFilter("")}
          emptyState={
            <EmptyState
              icon={Layers}
              title="No image streams"
              hint={`Nothing in ${context} / ${namespace}`}
            />
          }
        />
      </KubeListPanel>

      {open ? (
        <Panel className="max-h-[45%] shrink-0">
          <PanelHeader>
            <PanelTitle>
              {open.stream}:{open.tag}
            </PanelTitle>
            <div className="ml-auto flex items-center gap-2">
              {open.publicName ? (
                <CopyButton label="Pull name" value={open.publicName} title={open.publicName} />
              ) : null}
              {open.internalName ? (
                <CopyButton label="Name for pods" value={open.internalName} />
              ) : null}
              <Button size="icon" variant="ghost" aria-label="Close" onClick={() => setOpenKey("")}>
                <X className="size-3" />
              </Button>
            </div>
          </PanelHeader>
          <ol className="flex flex-col divide-y divide-border/60 overflow-auto px-3.5">
            {open.history.map((revision, index) => (
              <li
                // A tag can go back to an image it had before.
                // oxlint-disable-next-line react/no-array-index-key
                key={`${revision.image}:${index}`}
                className="flex items-center gap-3 py-1.5"
              >
                <span className="w-24 shrink-0 text-[11.5px] text-muted-foreground">
                  {relativeTime(revision.createdAt, now)}
                </span>
                <span className="min-w-0 flex-1 font-mono text-[11px] break-all">
                  {revision.pullSpec}
                </span>
                {index === 0 ? <Badge tone="success">now</Badge> : null}
                <CopyIcon value={revision.pullSpec} label="pull name by digest" />
              </li>
            ))}
            {open.history.length === 0 ? (
              <li className="py-2 text-[12px] text-muted-foreground">
                Nothing has been pushed or imported to it yet.
              </li>
            ) : null}
          </ol>
        </Panel>
      ) : null}
    </div>
  );
}
