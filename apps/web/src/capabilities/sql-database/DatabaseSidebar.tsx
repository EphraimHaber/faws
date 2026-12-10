import type { SqlTableRef } from "@faws/kit";
import { useQuery } from "@tanstack/react-query";
import { Eye, Network, Table2, TerminalSquare } from "lucide-react";
import * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { KIND_LABELS, rowCountLabel } from "~/capabilities/sql-database/format";
import { RefreshControl } from "~/components/refresh";
import { ErrorState } from "~/components/ui/error-state";
import { LoadingRows } from "~/components/ui/spinner";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

/** schema picker and the relations in it, plus the console and diagram for the database. */
export function DatabaseSidebar({
  schema,
  onSchema,
  active,
  title,
  mode,
}: {
  schema: string;
  onSchema: (schema: string) => void;
  active: SqlTableRef | null;
  title: string;
  mode: "overview" | "table" | "console" | "diagram";
}) {
  const { ref, routes } = useSqlDatabase();
  const schemas = useQuery(trpc.sql.schemas.queryOptions({ ref }));
  const relations = useQuery(trpc.sql.relations.queryOptions({ ref, schema }));
  const [filter, setFilter] = React.useState("");
  const shown = (relations.data ?? []).filter((relation) =>
    relation.name.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <aside className="flex w-64 shrink-0 flex-col rounded-lg border border-border bg-card">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <button
          type="button"
          className={cn(
            "min-w-0 flex-1 cursor-pointer truncate text-left text-[13px]",
            mode === "overview" && "text-primary",
          )}
          onClick={routes.overview}
        >
          {title}
        </button>
        <RefreshControl source={[schemas, relations]} label="schemas and tables" />
      </header>
      <div className="flex flex-col gap-1 border-b border-border p-2">
        <button
          type="button"
          onClick={() => routes.console()}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[12.5px] hover:bg-accent",
            mode === "console" && "bg-accent text-foreground",
          )}
        >
          <TerminalSquare className="size-3.5" /> SQL console
        </button>
        <button
          type="button"
          onClick={() => routes.diagram(schema)}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[12.5px] hover:bg-accent",
            mode === "diagram" && "bg-accent text-foreground",
          )}
        >
          <Network className="size-3.5" /> Diagram of {schema}
        </button>
      </div>
      <div className="flex flex-col gap-1.5 border-b border-border p-2">
        <select
          className="h-7 rounded border border-border bg-background/60 px-1.5 font-mono text-[12px]"
          value={schema}
          onChange={(event) => onSchema(event.target.value)}
          aria-label="Schema"
        >
          {(schemas.data ?? [{ name: schema, relationCount: 0, system: false, owner: "" }]).map(
            (entry) => (
              <option key={entry.name} value={entry.name}>
                {entry.name} ({entry.relationCount}){entry.system ? " · system" : ""}
              </option>
            ),
          )}
        </select>
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Find a table"
          className="h-7 rounded border border-border bg-background/50 px-2 text-[12px] placeholder:text-muted-foreground/55 focus:border-primary/50 focus:outline-none"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {relations.isPending ? (
          <LoadingRows rows={8} />
        ) : relations.isError ? (
          <ErrorState error={relations.error} onRetry={() => void relations.refetch()} />
        ) : shown.length === 0 ? (
          <p className="px-2 py-3 text-[12px] text-muted-foreground">
            {filter ? "Nothing matches." : "This schema has no tables or views."}
          </p>
        ) : (
          <ul>
            {shown.map((relation) => {
              const isActive = active?.schema === relation.schema && active.table === relation.name;
              const Icon =
                relation.kind === "view" || relation.kind === "materialized-view" ? Eye : Table2;
              return (
                <li key={relation.name}>
                  <button
                    type="button"
                    onClick={() => routes.table({ schema: relation.schema, table: relation.name })}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left hover:bg-accent",
                      isActive && "bg-primary/12 text-foreground",
                      !relation.canSelect && "opacity-50",
                    )}
                    title={`${KIND_LABELS[relation.kind]}${relation.comment ? ` · ${relation.comment}` : ""}${
                      relation.canSelect ? "" : " · no SELECT privilege"
                    }`}
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                      {relation.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular">
                      {rowCountLabel(relation.estimatedRows)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
