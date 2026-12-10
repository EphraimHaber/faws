import { byteSize } from "@faws/shared";
import { useQuery } from "@tanstack/react-query";
import { Database } from "lucide-react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { KIND_LABELS, rowCountLabel } from "~/capabilities/sql-database/format";
import { Badge } from "~/components/ui/badge";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { trpc } from "~/lib/trpc";

/** what the database is, and the largest relations in the schema in view. */
export function DatabaseOverview({ schema }: { schema: string }) {
  const { ref, routes } = useSqlDatabase();
  const ping = useQuery(trpc.sql.ping.queryOptions({ ref }));
  const relations = useQuery(trpc.sql.relations.queryOptions({ ref, schema }));
  const largest = (relations.data ?? [])
    .toSorted((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1) || a.name.localeCompare(b.name))
    .slice(0, 25);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
      <Panel className="shrink-0">
        <PanelHeader refresh={ping} refreshLabel="the server version">
          <PanelTitle>Server</PanelTitle>
        </PanelHeader>
        {ping.isPending ? (
          <LoadingRows rows={2} />
        ) : ping.isError ? (
          <ErrorState error={ping.error} onRetry={() => void ping.refetch()} />
        ) : (
          <div className="flex items-start gap-3 px-3.5 py-3">
            <Database className="mt-0.5 size-4 text-primary" />
            <div className="flex flex-col gap-0.5 font-mono text-[12px]">
              <span>
                {ping.data.user}@{ping.data.database}
              </span>
              <span className="text-muted-foreground">{ping.data.version}</span>
            </div>
          </div>
        )}
      </Panel>
      <Panel className="shrink-0">
        <PanelHeader refresh={relations} refreshLabel="tables">
          <PanelTitle>Largest in {schema}</PanelTitle>
        </PanelHeader>
        {relations.isPending ? (
          <LoadingRows />
        ) : relations.isError ? (
          <ErrorState error={relations.error} onRetry={() => void relations.refetch()} />
        ) : largest.length === 0 ? (
          <p className="px-3.5 py-4 text-[12.5px] text-muted-foreground">
            This schema has no tables or views.
          </p>
        ) : (
          <table className="w-full font-mono text-[12px]">
            <thead className="text-left text-[10.5px] text-muted-foreground uppercase">
              <tr>
                <th className="px-3.5 py-1.5 font-normal">name</th>
                <th className="px-2 py-1.5 font-normal">kind</th>
                <th className="px-2 py-1.5 text-right font-normal">rows ≈</th>
                <th className="px-3.5 py-1.5 text-right font-normal">size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {largest.map((relation) => (
                <tr
                  key={relation.name}
                  className="cursor-pointer hover:bg-accent"
                  onClick={() => routes.table({ schema: relation.schema, table: relation.name })}
                >
                  <td className="px-3.5 py-1.5">{relation.name}</td>
                  <td className="px-2 py-1.5">
                    <Badge>{KIND_LABELS[relation.kind]}</Badge>
                  </td>
                  <td className="px-2 py-1.5 text-right tabular">
                    {rowCountLabel(relation.estimatedRows)}
                  </td>
                  <td className="px-3.5 py-1.5 text-right tabular">
                    {relation.sizeBytes === null ? "-" : byteSize(relation.sizeBytes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
