import type { KubeDiagnostics } from "@faws/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";

import type { RefreshableQuery } from "~/components/refresh";
import { FilterInput } from "~/components/toolbar";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { KubeScopePicker } from "~/features/kube/components/KubeScopePicker";
import { hasNoCli, NoKubectl } from "~/features/kube/components/NoKubectl";
import { useKubeDiagnostics } from "~/features/kube/useKubeDiagnostics";

/**
 * Whether the context in view has what a page lists. One reached by an old
 * link where it does not goes to the section's front door instead of showing
 * a table that could only ever be empty.
 */
export function useKubeFeature(has: (data: KubeDiagnostics) => boolean): boolean {
  const navigate = useNavigate();
  const { data } = useKubeDiagnostics();
  const present = data ? has(data) : null;
  React.useEffect(() => {
    if (present === false) void navigate({ to: "/kubernetes", replace: true });
  }, [present, navigate]);
  return present ?? false;
}

/** A list of one namespace's things, framed the way the Kubernetes pages are. */
export function KubeListPanel({
  title,
  query,
  count,
  filter,
  onFilter,
  placeholder,
  enabled,
  children,
}: {
  title: string;
  query: RefreshableQuery & { isPending: boolean; error: unknown };
  count: number;
  filter: string;
  onFilter: (next: string) => void;
  placeholder: string;
  enabled: boolean;
  children: React.ReactNode;
}) {
  const diagnostics = useKubeDiagnostics();
  if (diagnostics.data && hasNoCli(diagnostics.data)) {
    return (
      <Panel className="flex-1">
        <NoKubectl diagnostics={diagnostics.data} />
      </Panel>
    );
  }
  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader
        {...(enabled ? { refresh: query, refreshLabel: `Refresh ${title.toLowerCase()}` } : {})}
      >
        <PanelTitle>{title}</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{count}</span>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <KubeScopePicker />
          <FilterInput value={filter} onChange={onFilter} total={count} placeholder={placeholder} />
        </div>
      </PanelHeader>
      {query.isPending ? (
        <LoadingRows rows={8} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        children
      )}
    </Panel>
  );
}
