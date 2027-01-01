import {
  type ImagePush,
  imagePushSchema,
  type RegistryConnection,
  suggestTarget,
} from "@faws/contracts";
import { byteSize } from "@faws/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Container, FolderTree, RotateCcw } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { FilterInput } from "~/components/toolbar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Input } from "~/components/ui/input";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { TextAction, textActionClass } from "~/components/ui/text-action";
import { DisabledHint, useDisabledReason } from "~/components/WriteGuard";
import { collectImages } from "~/features/registry/collect";
import { DropArea, Progress } from "~/features/registry/components/DropArea";
import { RegistryDialog } from "~/features/registry/components/RegistryDialog";
import { ReviewCertificate } from "~/features/registry/components/ReviewCertificate";
import { RulesPanel } from "~/features/registry/components/RulesPanel";
import { Select } from "~/features/registry/components/Select";
import {
  editTarget,
  forgetEdits,
  imageUploads,
  type PushRow,
  pushRows,
  setRefusal,
  usePushDraft,
} from "~/features/registry/pushDraft";
import { useRegistries } from "~/features/registry/useRegistries";
import { useFilterSearch } from "~/hooks/useSearchState";
import { errorCause, untrustedEndpoint } from "~/lib/errorCause";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

/** How often progress is asked for while something is on its way. */
const POLL_MS = 500;

interface TargetRow extends PushRow {
  readonly repository: string;
  readonly tag: string;
  readonly target: string;
  readonly rule: string | null;
  readonly edited: boolean;
  /** What is wrong with where it is going, before the registry is asked. */
  readonly invalid: string | null;
  readonly push: ImagePush | null;
  readonly refusal: unknown;
}

export function PushPage() {
  const queryClient = useQueryClient();
  const registries = useRegistries();
  const draft = usePushDraft();
  // With several to choose from, sending to one nobody chose would be a guess.
  const [only, another] = registries;
  const registry =
    registries.find((entry) => entry.id === draft.registry) ?? (another ? null : (only ?? null));
  const [filter, setFilter] = useFilterSearch();
  const [adding, setAdding] = React.useState(false);
  const [mapping, setMapping] = React.useState(false);
  const [under, setUnder] = React.useState("");

  const archives = useQuery(trpc.registry.archives.queryOptions());
  const pushes = useQuery({
    ...trpc.registry.pushes.queryOptions(),
    refetchInterval: (query) =>
      query.state.data?.some((push) => push.finishedAt === null) ? POLL_MS : false,
  });

  React.useEffect(
    () =>
      imageUploads.onAnswer((archive) => {
        void queryClient.invalidateQueries({ queryKey: trpc.registry.archives.queryKey() });
        usePushDraft.setState((state) => ({
          selected: new Set([...state.selected, ...pushRows([archive]).map((row) => row.key)]),
        }));
      }),
    [queryClient],
  );

  const rows = React.useMemo(
    () => targets(pushRows(archives.data ?? []), registry, draft, pushes.data ?? []),
    [archives.data, registry, draft, pushes.data],
  );
  const selected = rows.filter((row) => draft.selected.has(row.key));
  const ready = selected.filter((row) => !row.invalid && !isActive(row) && !isDone(row));
  const active = rows.filter(isActive);

  const push = useMutation(trpc.registry.push.mutationOptions());
  const cancel = useMutation(trpc.registry.cancelPush.mutationOptions());
  const discard = useMutation(
    trpc.registry.discardArchive.mutationOptions({
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.registry.archives.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.registry.pushes.queryKey() });
      },
    }),
  );
  const cannotWrite = useDisabledReason("write");
  const cannotReplace = useDisabledReason("destructive");

  const start = async (wanted: ReadonlyArray<TargetRow>, overwrite = false) => {
    if (!registry) return;
    // One at a time: each asks the registry about its tag before it is queued.
    for (const row of wanted) {
      setRefusal(row.key, row.target, null);
      try {
        await push.mutateAsync({
          archive: row.archive.id,
          image: row.image.id,
          connection: registry.id,
          repository: row.repository,
          tag: row.tag,
          overwrite,
        });
      } catch (error) {
        setRefusal(row.key, row.target, error);
        // Every other image would be turned away for the same reason.
        if (errorCause(error)?.kind === "RegistryAuthError" || untrustedEndpoint(error)) break;
      }
      void queryClient.invalidateQueries({ queryKey: trpc.registry.pushes.queryKey() });
    }
  };

  const columns: Column<TargetRow>[] = [
    {
      id: "image",
      header: "Image",
      width: "17rem",
      value: (row) => `${row.name ?? "(no name)"} ${row.archive.fileName}`,
      cell: (row) => (
        <span className="flex flex-col gap-0.5">
          <span className={cn("text-[12.5px]", !row.name && "text-muted-foreground")}>
            {row.name ?? "No name in the archive"}
          </span>
          <span className="font-mono text-[10.5px] text-muted-foreground">
            {row.archive.fileName}
          </span>
        </span>
      ),
    },
    {
      id: "platforms",
      header: "Platforms",
      width: "8rem",
      value: (row) => row.image.platforms.join(", "),
      cell: (row) => (
        <span className="font-mono text-[11px]">
          {row.image.platforms.join(", ")}
          {row.image.missingPlatforms.length > 0 ? (
            <span
              className="block text-warning"
              title={`The archive names these without holding them: ${row.image.missingPlatforms.join(", ")}`}
            >
              {row.image.missingPlatforms.length} not included
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "size",
      header: "Size",
      width: "5.5rem",
      align: "right",
      value: (row) => row.image.size,
      cell: (row) => <span className="font-mono text-[11px]">{byteSize(row.image.size)}</span>,
    },
    {
      id: "goes",
      header: registry ? `Goes to ${registry.host}/` : "Goes to",
      width: "20rem",
      value: (row) => row.target,
      cell: (row) => (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1">
            <Input
              value={row.repository}
              onChange={(event) => editTarget(row.key, { repository: event.target.value })}
              aria-label={`Repository for ${row.name ?? row.archive.fileName}`}
              aria-invalid={row.invalid !== null}
              className={cn(
                "min-w-0 flex-1 font-mono text-[11.5px]",
                row.invalid && "border-danger/60",
              )}
              spellCheck={false}
            />
            {row.edited ? (
              <Button
                size="icon"
                variant="ghost"
                title="Back to the suggestion"
                aria-label="Back to the suggestion"
                onClick={() => forgetEdits(row.key)}
              >
                <RotateCcw className="size-3" />
              </Button>
            ) : null}
          </span>
          {row.invalid ? (
            <span className="text-[11px] text-danger">{row.invalid}</span>
          ) : row.rule && !row.edited ? (
            <span className="font-mono text-[10.5px] text-muted-foreground">rule {row.rule}</span>
          ) : null}
        </span>
      ),
    },
    {
      id: "tag",
      header: "Tag",
      width: "7.5rem",
      value: (row) => row.tag,
      cell: (row) => (
        <Input
          value={row.tag}
          onChange={(event) => editTarget(row.key, { tag: event.target.value })}
          aria-label={`Tag for ${row.name ?? row.archive.fileName}`}
          className="w-full font-mono text-[11.5px]"
          spellCheck={false}
        />
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "13rem",
      pin: "end",
      value: (row) => (row.refusal ? "refused" : (row.push?.status ?? "waiting")),
      cell: (row) => (
        <Status
          row={row}
          cannotReplace={cannotReplace}
          onReplace={() => void start([row], true)}
          onCancel={() => row.push && cancel.mutate({ id: row.push.id })}
          onDiscard={() => discard.mutate({ id: row.archive.id })}
        />
      ),
    },
  ];

  const applyUnder = () => {
    const prefix = under.trim().replace(/^\/+|\/+$/g, "");
    for (const row of selected) {
      const base = row.repository.split("/").at(-1) ?? "";
      editTarget(row.key, { repository: prefix ? `${prefix}/${base}` : base });
    }
  };

  return (
    <DropArea
      queue={imageUploads}
      collect={collectImages}
      dropLabel="Drop to read the images in it"
      hint={
        <>
          Drop image archives, or a folder of them, from <code>docker save</code>,{" "}
          <code>podman save</code>, <code>skopeo</code> or <code>buildx</code>. An unpacked OCI
          folder works too.
        </>
      }
    >
      {mapping && registry ? (
        <RulesPanel key={registry.id} registry={registry} onClose={() => setMapping(false)} />
      ) : null}

      <Panel className="min-h-80 flex-1">
        <PanelHeader refresh={[archives, pushes]} refreshLabel="Refresh images and pushes">
          <PanelTitle>Images</PanelTitle>
          <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {registries.length > 0 ? (
              <Select
                aria-label="Registry"
                value={registry?.id ?? ""}
                onChange={(event) => usePushDraft.setState({ registry: event.target.value })}
              >
                {registry ? null : (
                  <option value="" disabled>
                    Choose a registry
                  </option>
                )}
                {registries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
            ) : (
              <Button onClick={() => setAdding(true)}>Add a registry</Button>
            )}
            {registry ? (
              <Button onClick={() => setMapping((open) => !open)} aria-expanded={mapping}>
                <FolderTree className="size-3" /> Rules
                {registry.rules.length > 0 ? (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {registry.rules.length}
                  </span>
                ) : null}
              </Button>
            ) : null}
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
            <DisabledHint reason={cannotWrite ?? (registry ? null : "Choose a registry first.")}>
              <Button
                variant="default"
                disabled={cannotWrite !== null || !registry || ready.length === 0 || push.isPending}
                onClick={() => void start(ready)}
              >
                {ready.length === 0 ? "Push selected" : `Push ${ready.length} selected`}
              </Button>
            </DisabledHint>
            {cannotWrite ? (
              <span className="text-[11.5px] text-muted-foreground">
                {cannotWrite}{" "}
                <Link to="/settings" className={textActionClass}>
                  settings
                </Link>
              </span>
            ) : null}
            {active.length > 0 ? (
              <Button
                variant="ghost"
                onClick={() =>
                  active.forEach((row) => row.push && cancel.mutate({ id: row.push.id }))
                }
              >
                Stop {active.length}
              </Button>
            ) : null}
            <form
              className="ml-auto flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                applyUnder();
              }}
            >
              <span className="text-[12px] text-muted-foreground">Put selected under</span>
              <Input
                value={under}
                onChange={(event) => setUnder(event.target.value)}
                placeholder="quayorg/base"
                aria-label="Put selected under"
                className="w-44 font-mono"
                spellCheck={false}
              />
              <Button type="submit" disabled={selected.length === 0}>
                Apply
              </Button>
            </form>
          </div>
        ) : null}

        {archives.isError ? (
          <ErrorState error={archives.error} onRetry={() => void archives.refetch()} />
        ) : (
          <DataTable
            tableId="registry-push"
            rows={rows}
            columns={columns}
            rowKey={(row) => row.key}
            filter={filter}
            onClearFilter={() => setFilter("")}
            selection={{
              selected: draft.selected,
              onChange: (next) => usePushDraft.setState({ selected: next }),
            }}
            emptyState={
              <EmptyState
                icon={Container}
                title="No images yet"
                hint="Drop archives anywhere on this page. Nothing is sent until you press Push."
              />
            }
          />
        )}
      </Panel>
      {adding ? <RegistryDialog connection={null} onClose={() => setAdding(false)} /> : null}
    </DropArea>
  );
}

function targets(
  rows: ReadonlyArray<PushRow>,
  registry: RegistryConnection | null,
  draft: Pick<ReturnType<typeof usePushDraft.getState>, "edits" | "refusals">,
  pushes: ReadonlyArray<ImagePush>,
): TargetRow[] {
  return rows.map((row) => {
    const suggested = suggestTarget(
      row.name,
      row.archive.fileName,
      registry ?? { host: "", namespace: "", rules: [] },
    );
    const edit = draft.edits[row.key];
    const repository = edit?.repository ?? suggested.repository;
    const tag = edit?.tag ?? suggested.tag;
    const target = `${registry?.host ?? ""}/${repository}:${tag}`;
    const checked = imagePushSchema.safeParse({
      archive: row.archive.id,
      image: row.image.id,
      connection: registry?.id ?? "none",
      repository,
      tag,
    });
    const refusal = draft.refusals[row.key];
    return {
      ...row,
      repository,
      tag,
      target,
      rule: suggested.rule?.pattern ?? null,
      edited: edit !== undefined,
      invalid: checked.success ? null : (checked.error.issues[0]?.message ?? "Not a valid name."),
      push:
        pushes.find(
          (push) =>
            push.archive === row.archive.id &&
            push.image === row.image.id &&
            push.connection === registry?.id &&
            push.target === target,
        ) ?? null,
      refusal: refusal?.target === target ? refusal.error : null,
    };
  });
}

const isActive = (row: TargetRow) => row.push !== null && row.push.finishedAt === null;
const isDone = (row: TargetRow) => row.push?.status === "done";

function Status({
  row,
  cannotReplace,
  onReplace,
  onCancel,
  onDiscard,
}: {
  row: TargetRow;
  cannotReplace: string | null;
  onReplace: () => void;
  onCancel: () => void;
  onDiscard: () => void;
}) {
  const { push, refusal } = row;
  if (push && push.finishedAt === null) {
    return (
      <span className="flex items-center gap-2">
        {push.status === "queued" ? (
          <span className="flex-1 text-[11.5px] text-muted-foreground">Waiting its turn</span>
        ) : (
          <span className="flex flex-1 items-center gap-2 font-mono text-[11px] tabular">
            <Progress value={push.progress} />
            {Math.round(push.progress * 100)}%
          </span>
        )}
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Stop
        </Button>
      </span>
    );
  }
  const failure = refusal ?? (push?.status === "failed" ? push.error : null);
  const cause = refusal ? errorCause(refusal) : push?.error;
  const taken = cause?.kind === "TagExistsError";
  const message = failure ? String((failure as { message?: unknown }).message) : null;
  return (
    <span className="flex items-center gap-2">
      <span className="min-w-0 flex-1 text-[11.5px]">
        {taken ? (
          <span className="text-warning">That tag is already there.</span>
        ) : message ? (
          <span className="flex flex-col items-start gap-1">
            <span className="text-danger">{message}</span>
            <ReviewCertificate error={failure} />
          </span>
        ) : push?.status === "done" ? (
          <Badge tone="success" title={push.digest ?? undefined}>
            pushed
          </Badge>
        ) : push?.status === "cancelled" ? (
          <span className="text-muted-foreground">Stopped</span>
        ) : null}
      </span>
      {taken ? (
        <DisabledHint reason={cannotReplace}>
          <Button size="xs" variant="danger" disabled={cannotReplace !== null} onClick={onReplace}>
            Replace
          </Button>
        </DisabledHint>
      ) : null}
      <TextAction onClick={onDiscard} title={`Remove ${row.archive.fileName} from this list`}>
        remove
      </TextAction>
    </span>
  );
}
