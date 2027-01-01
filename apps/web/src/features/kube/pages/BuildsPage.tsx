import { type KubeBuildInfo, kubeBuildHasLog } from "@faws/contracts";
import { formatDuration, relativeTime } from "@faws/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Rocket, X } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { FormError } from "~/components/form";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CopyButton } from "~/components/ui/copy-button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { DisabledHint, useDisabledReason } from "~/components/WriteGuard";
import { KubeListPanel, useKubeFeature } from "~/features/kube/components/KubeListPanel";
import { useClock } from "~/hooks/useClock";
import { parseText, useFilterSearch, useSearchState } from "~/hooks/useSearchState";
import { trpc } from "~/lib/trpc";
import { useKubeScope } from "~/stores/scope";

/** How often a build that has not finished is looked at again. */
const POLL_MS = 3000;

const TONES: Record<string, "success" | "danger" | "info" | "neutral"> = {
  Complete: "success",
  Failed: "danger",
  Error: "danger",
  Running: "info",
};

/** OpenShift's builds, newest first, with the log of the one that is open. */
export function BuildsPage() {
  const now = useClock();
  const { context, namespace, ready } = useKubeScope();
  const [filter, setFilter] = useFilterSearch();
  const [openName, setOpenName] = useSearchState<string>({
    key: "build",
    fallback: "",
    parse: parseText,
  });
  const enabled = useKubeFeature((data) => data.builds) && ready;
  const builds = useQuery({
    ...trpc.kubernetes.builds.queryOptions({ context, namespace }),
    enabled,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.some((build) => !build.finished) ? POLL_MS : false,
  });
  const rows = builds.data ?? [];
  const open = rows.find((row) => row.name === openName) ?? null;

  const columns = React.useMemo<Column<KubeBuildInfo>[]>(
    () => [
      { id: "name", header: "Build", width: "11rem", value: (row) => row.name },
      {
        id: "config",
        header: "Config",
        width: "8rem",
        defaultHidden: true,
        value: (row) => row.buildConfig,
      },
      {
        id: "phase",
        header: "Phase",
        width: "8rem",
        value: (row) => row.phase,
        cell: (row) => <Badge tone={TONES[row.phase] ?? "neutral"}>{row.phase}</Badge>,
      },
      {
        id: "commit",
        header: "Commit",
        width: "15rem",
        value: (row) => [row.commit, row.commitMessage, row.author].filter(Boolean).join(" "),
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span>{row.commitMessage ?? "-"}</span>
            {row.commit ? (
              <span className="font-mono text-[10.5px] text-muted-foreground">
                {row.commit.slice(0, 10)}
                {row.author ? ` · ${row.author}` : ""}
              </span>
            ) : null}
          </span>
        ),
      },
      { id: "cause", header: "Started by", width: "10rem", value: (row) => row.triggeredBy },
      {
        id: "output",
        header: "Goes to",
        width: "13rem",
        mono: true,
        value: (row) => shortOutput(row.output),
      },
      {
        id: "took",
        header: "Took",
        width: "6rem",
        align: "right",
        value: (row) => secondsOf(row, now),
        cell: (row) => {
          const seconds = secondsOf(row, now);
          return seconds === null ? "-" : formatDuration(seconds);
        },
      },
      {
        id: "created",
        header: "Created",
        width: "7rem",
        align: "right",
        value: (row) => row.createdAt,
        cell: (row) => relativeTime(row.createdAt, now),
      },
    ],
    [now],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <KubeListPanel
        title="Builds"
        query={builds}
        count={rows.length}
        filter={filter}
        onFilter={setFilter}
        placeholder="Filter… (try phase:Failed)"
        enabled={enabled}
      >
        <DataTable
          tableId="kube-builds"
          rows={rows}
          columns={columns}
          rowKey={(row) => row.name}
          onOpen={(row) => setOpenName(row.name === openName ? "" : row.name)}
          filter={filter}
          onClearFilter={() => setFilter("")}
          emptyState={
            <EmptyState
              icon={Rocket}
              title="No builds"
              hint={`Nothing in ${context} / ${namespace}`}
            />
          }
        />
      </KubeListPanel>
      {open ? (
        <BuildPanel
          key={open.name}
          build={open}
          context={context}
          onClose={() => setOpenName("")}
        />
      ) : null}
    </div>
  );
}

function BuildPanel({
  build,
  context,
  onClose,
}: {
  build: KubeBuildInfo;
  context: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const scope = { context, namespace: build.namespace, name: build.name };
  const hasLog = kubeBuildHasLog(build);
  const log = useQuery({
    ...trpc.kubernetes.buildLog.queryOptions(scope),
    enabled: hasLog,
    retry: false,
    refetchInterval: build.finished ? false : POLL_MS,
  });
  // The last lines land after the build says it has finished.
  const finished = build.finished;
  const { refetch } = log;
  React.useEffect(() => {
    if (finished && hasLog) void refetch();
  }, [finished, hasLog, refetch]);

  const cannotWrite = useDisabledReason("write");
  const cancel = useMutation(
    trpc.kubernetes.cancelBuild.mutationOptions({
      onSuccess: () =>
        void queryClient.invalidateQueries({ queryKey: trpc.kubernetes.builds.queryKey() }),
    }),
  );

  // Follows the end while it is in view, and stays put once scrolled up.
  const box = React.useRef<HTMLPreElement>(null);
  const following = React.useRef(true);
  const text = log.data?.text ?? "";
  React.useLayoutEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
    // `text` is not read: more of it is what moves the end.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [text]);

  return (
    <Panel className="h-[45%] min-h-48 shrink-0">
      <PanelHeader {...(hasLog ? { refresh: log, refreshLabel: "Refresh log" } : {})}>
        <PanelTitle>{build.name}</PanelTitle>
        <Badge tone={TONES[build.phase] ?? "neutral"}>{build.phase}</Badge>
        {build.message ? (
          <span className="min-w-0 truncate text-[12px] text-danger" title={build.message}>
            {build.message}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {build.finished ? null : (
            <DisabledHint reason={cannotWrite}>
              <Button
                variant="danger"
                disabled={cannotWrite !== null || cancel.isPending}
                onClick={() => cancel.mutate(scope)}
              >
                Cancel build
              </Button>
            </DisabledHint>
          )}
          {build.outputDigest ? <CopyButton label="Digest" value={build.outputDigest} /> : null}
          {text ? <CopyButton label="Log" value={() => text} /> : null}
          <Button size="icon" variant="ghost" aria-label="Close" onClick={onClose}>
            <X className="size-3" />
          </Button>
        </div>
      </PanelHeader>
      {cancel.error ? (
        <div className="px-3.5 py-2">
          <FormError error={cancel.error} />
        </div>
      ) : null}
      {!hasLog ? (
        <EmptyState
          icon={Rocket}
          title={build.finished ? "It never got as far as a log" : "Waiting for its pod"}
          {...(build.message ? { hint: build.message } : {})}
        />
      ) : log.isPending ? (
        <LoadingRows rows={6} />
      ) : log.isError ? (
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      ) : (
        <pre
          ref={box}
          onScroll={(event) => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            following.current = scrollHeight - scrollTop - clientHeight < 24;
          }}
          className="min-h-0 flex-1 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {log.data.truncated ? (
            <span className="text-muted-foreground">Earlier lines are left out.{"\n"}</span>
          ) : null}
          {text || "The log is empty."}
        </pre>
      )}
    </Panel>
  );
}

/** Without the host every image in OpenShift's own registry starts with. */
function shortOutput(output: string | null): string | null {
  return output?.replace(/^image-registry\.openshift-image-registry\.svc(?::\d+)?\//, "") ?? null;
}

function secondsOf(build: KubeBuildInfo, now: number): number | null {
  if (!build.startedAt) return null;
  const end = build.finishedAt ? Date.parse(build.finishedAt) : build.finished ? null : now;
  return end === null ? null : Math.max(0, Math.round((end - Date.parse(build.startedAt)) / 1000));
}
