import {
  SQL_PAGE_SIZES,
  type ConnectionRef,
  type SqlFilter,
  type SqlForeignKey,
  type SqlInputValue,
  type SqlRelationDetail,
  type SqlRowKey,
  type SqlSort,
  type SqlTableRef,
} from "@faws/kit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  Filter,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import {
  addInsert,
  keyId,
  NO_EDITS,
  pendingCount,
  removeInsert,
  revertCell,
  rowKey,
  setCell,
  setInsertCell,
  toBatch,
  toggleDelete,
  type PendingEdits,
} from "~/capabilities/sql-database/edits";
import { FilterBuilder } from "~/capabilities/sql-database/FilterBuilder";
import {
  cycleSort,
  describeFilter,
  equalsFilter,
  parseFilter,
  parseSort,
  serializeFilter,
  serializeSort,
} from "~/capabilities/sql-database/filters";
import { KIND_LABELS, literal, rowCountLabel } from "~/capabilities/sql-database/format";
import { RowPanel } from "~/capabilities/sql-database/RowPanel";
import { RowsGrid, type GridColumn } from "~/capabilities/sql-database/RowsGrid";
import { StructureView } from "~/capabilities/sql-database/StructureView";
import { DisabledHint, useDisabledReason } from "~/components/WriteGuard";
import { Segmented } from "~/components/segmented";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { resolveServerOrigin } from "~/lib/apiUrl";
import { trpc } from "~/lib/trpc";

export interface TableSearch {
  readonly filter?: string | undefined;
  readonly sort?: string | undefined;
  readonly page?: number | undefined;
  readonly size?: number | undefined;
  readonly tab?: "data" | "structure" | undefined;
}

function exportUrl(
  ref: ConnectionRef,
  table: SqlTableRef,
  format: "csv" | "json",
  filter: SqlFilter | null,
  sort: ReadonlyArray<SqlSort>,
): string {
  const url = new URL("/api/sql/export", resolveServerOrigin());
  url.searchParams.set("provider", ref.provider);
  url.searchParams.set("connection", ref.id);
  url.searchParams.set("schema", table.schema);
  url.searchParams.set("table", table.table);
  url.searchParams.set("format", format);
  if (filter) url.searchParams.set("filter", JSON.stringify(filter));
  if (sort.length > 0) url.searchParams.set("sort", JSON.stringify(sort));
  return url.toString();
}

function download(url: string, name: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noopener";
  anchor.download = name;
  anchor.click();
}

/** one table or view: its rows with paging, sorting, filters and edits, or its structure. */
export function TableView({
  table,
  search,
  onSearch,
}: {
  table: SqlTableRef;
  search: TableSearch;
  onSearch: (next: TableSearch) => void;
}) {
  const { ref } = useSqlDatabase();
  const detail = useQuery(trpc.sql.describe.queryOptions({ ref, table }));
  const tab = search.tab ?? "data";

  return (
    <Panel className="flex min-h-0 flex-1 flex-col">
      <PanelHeader refresh={detail} refreshLabel="the table's columns and keys">
        <span className="truncate font-mono text-[13px]">
          <span className="text-muted-foreground">{table.schema}.</span>
          {table.table}
        </span>
        {detail.data ? <Badge>{KIND_LABELS[detail.data.kind]}</Badge> : null}
        <Segmented
          className="ml-auto"
          value={tab}
          onChange={(next) => onSearch({ ...search, tab: next === "data" ? undefined : next })}
          options={[
            { value: "data", label: "Data" },
            { value: "structure", label: "Structure" },
          ]}
        />
      </PanelHeader>
      {detail.isPending ? (
        <LoadingRows />
      ) : detail.isError ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : tab === "structure" ? (
        <StructureView relation={detail.data} />
      ) : (
        <TableData
          key={`${table.schema}.${table.table}`}
          relation={detail.data}
          search={search}
          onSearch={onSearch}
        />
      )}
    </Panel>
  );
}

function TableData({
  relation,
  search,
  onSearch,
}: {
  relation: SqlRelationDetail;
  search: TableSearch;
  onSearch: (next: TableSearch) => void;
}) {
  const { ref, routes } = useSqlDatabase();
  const queryClient = useQueryClient();
  const table = { schema: relation.schema, table: relation.name };
  const filter = React.useMemo(() => parseFilter(search.filter), [search.filter]);
  const sort = React.useMemo(() => parseSort(search.sort), [search.sort]);
  const size = (SQL_PAGE_SIZES as ReadonlyArray<number>).includes(search.size ?? 0)
    ? search.size!
    : 100;
  const page = Math.max(0, search.page ?? 0);

  const [editingFilter, setEditingFilter] = React.useState(false);
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(new Set());
  const [choosingColumns, setChoosingColumns] = React.useState(false);
  const [edits, setEdits] = React.useState<PendingEdits>(NO_EDITS);
  const [selected, setSelected] = React.useState<ReadonlyMap<string, SqlRowKey>>(new Map());
  const [openRow, setOpenRow] = React.useState<number | null>(null);
  const [reviewing, setReviewing] = React.useState(false);

  const request = { ...table, filter, sort, limit: size, offset: page * size };
  const rows = useQuery({
    ...trpc.sql.rows.queryOptions({ ref, request }),
    placeholderData: (previous) => previous,
  });
  const count = useQuery(trpc.sql.count.queryOptions({ ref, request: { ...table, filter } }));

  const writeReason = useDisabledReason("write");
  const destructiveReason = useDisabledReason("destructive");
  const isTable = relation.kind === "table" || relation.kind === "partitioned-table";
  const editable = isTable && relation.primaryKey.length > 0;
  const editReason = !isTable
    ? `A ${KIND_LABELS[relation.kind]} is read only here.`
    : relation.primaryKey.length === 0
      ? "This table has no primary key, so a row cannot be named for an edit. Use the SQL console."
      : writeReason;

  const apply = useMutation(
    trpc.sql.applyEdits.mutationOptions({
      onSuccess: () => {
        setEdits(NO_EDITS);
        setSelected(new Map());
        setReviewing(false);
        void queryClient.invalidateQueries({ queryKey: trpc.sql.rows.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.sql.count.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.sql.cell.queryKey() });
      },
    }),
  );

  const columns: GridColumn[] = React.useMemo(
    () =>
      relation.columns.map((column) => {
        const foreignKey = relation.foreignKeys.find(
          (key) => key.columns.length === 1 && key.columns[0] === column.name,
        );
        return {
          name: column.name,
          type: column.type,
          category: column.category,
          detail: column,
          ...(foreignKey ? { foreignKey } : {}),
        };
      }),
    [relation],
  );

  const setPage = (next: number) => {
    setOpenRow(null);
    onSearch({ ...search, page: next > 0 ? next : undefined });
  };
  const setFilter = (next: SqlFilter | null) => {
    setEditingFilter(false);
    setOpenRow(null);
    onSearch({ ...search, filter: serializeFilter(next), page: undefined });
  };
  const follow = (key: SqlForeignKey, value: string) =>
    routes.table(key.target, {
      filter: serializeFilter(equalsFilter(key.targetColumns[0]!, value))!,
    });

  const pending = pendingCount(edits);
  const hasDeletes = edits.deletes.size > 0;
  const commitReason = writeReason ?? (hasDeletes ? destructiveReason : null);
  const total = count.data?.total ?? null;
  const shownFrom = rows.data && rows.data.rows.length > 0 ? page * size + 1 : 0;
  const shownTo = rows.data ? page * size + rows.data.rows.length : 0;
  const open = openRow !== null ? rows.data?.rows[openRow] : undefined;
  const openKey = open ? rowKey(relation.primaryKey, relation.columns, open) : null;

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3.5">
        <Button
          size="xs"
          variant={filter ? "default" : "outline"}
          onClick={() => setEditingFilter((v) => !v)}
        >
          <Filter className="size-3" /> Filter
        </Button>
        {filter ? (
          <span className="flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            <span className="truncate" title={describeFilter(filter)}>
              {describeFilter(filter)}
            </span>
            <button
              type="button"
              className="cursor-pointer"
              onClick={() => setFilter(null)}
              aria-label="Clear filter"
            >
              <X className="size-3" />
            </button>
          </span>
        ) : null}
        {sort.length > 0 ? (
          <span className="flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            sorted by {sort.map((term) => `${term.column} ${term.direction}`).join(", ")}
            <button
              type="button"
              className="cursor-pointer"
              onClick={() => onSearch({ ...search, sort: undefined, page: undefined })}
              aria-label="Clear sort"
            >
              <X className="size-3" />
            </button>
          </span>
        ) : null}
        <div className="relative ml-auto">
          <Button size="xs" variant="ghost" onClick={() => setChoosingColumns((v) => !v)}>
            <Columns3 className="size-3" /> Columns
            {hidden.size > 0 ? (
              <span className="text-muted-foreground">
                ({relation.columns.length - hidden.size})
              </span>
            ) : null}
          </Button>
          {choosingColumns ? (
            <div className="absolute right-0 z-30 mt-1 flex max-h-80 w-56 flex-col overflow-auto rounded-md border border-border bg-card p-1 shadow-lg">
              {relation.columns.map((column) => (
                <label
                  key={column.name}
                  className="flex items-center gap-2 rounded px-2 py-1 font-mono text-[11.5px] hover:bg-accent"
                >
                  <input
                    type="checkbox"
                    checked={!hidden.has(column.name)}
                    onChange={() => {
                      const next = new Set(hidden);
                      if (next.has(column.name)) next.delete(column.name);
                      else next.add(column.name);
                      setHidden(next);
                    }}
                  />
                  {column.name}
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <Button
          size="xs"
          variant="ghost"
          title="Every matching row, as CSV"
          onClick={() =>
            download(exportUrl(ref, table, "csv", filter, sort), `${relation.name}.csv`)
          }
        >
          <Download className="size-3" /> CSV
        </Button>
        <Button
          size="xs"
          variant="ghost"
          title="Every matching row, as JSON"
          onClick={() =>
            download(exportUrl(ref, table, "json", filter, sort), `${relation.name}.json`)
          }
        >
          JSON
        </Button>
        <DisabledHint reason={editReason}>
          <Button
            size="xs"
            disabled={editReason !== null}
            onClick={() => setEdits(addInsert(edits))}
          >
            <Plus className="size-3" /> Row
          </Button>
        </DisabledHint>
        <DisabledHint reason={editReason}>
          <Button
            size="xs"
            variant="ghost"
            disabled={editReason !== null || selected.size === 0}
            title={selected.size === 0 ? "Select rows with cmd click on their number" : undefined}
            onClick={() => {
              let next = edits;
              for (const key of selected.values()) next = toggleDelete(next, key);
              setEdits(next);
              setSelected(new Map());
            }}
          >
            <Trash2 className="size-3" /> Delete{selected.size > 0 ? ` ${selected.size}` : ""}
          </Button>
        </DisabledHint>
      </div>

      {editingFilter ? (
        <FilterBuilder
          columns={relation.columns}
          filter={filter}
          onApply={setFilter}
          onClose={() => setEditingFilter(false)}
        />
      ) : null}

      {pending > 0 ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-warning/35 bg-warning/8 px-3.5 py-2">
          <div className="flex items-center gap-2 text-[12px]">
            <span>
              {edits.updates.size > 0 ? `${edits.updates.size} changed` : ""}
              {edits.inserts.length > 0 ? ` ${edits.inserts.length} new` : ""}
              {edits.deletes.size > 0 ? ` ${edits.deletes.size} to delete` : ""}
            </span>
            <Button size="xs" variant="ghost" onClick={() => setReviewing((v) => !v)}>
              {reviewing ? "Hide" : "Review"}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto"
              onClick={() => setEdits(NO_EDITS)}
            >
              Discard
            </Button>
            <DisabledHint reason={commitReason}>
              <Button
                size="xs"
                variant={hasDeletes ? "danger" : "default"}
                disabled={commitReason !== null || apply.isPending}
                onClick={() => apply.mutate({ ref, batch: { ...table, edits: toBatch(edits) } })}
              >
                {apply.isPending ? "Saving…" : `Save ${pending}`}
              </Button>
            </DisabledHint>
          </div>
          {reviewing ? <EditPreview relation={relation} edits={edits} /> : null}
          {apply.error ? <p className="text-[12px] text-danger">{apply.error.message}</p> : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {rows.isPending ? (
          <div className="flex-1">
            <LoadingRows />
          </div>
        ) : rows.isError ? (
          <div className="flex-1">
            <ErrorState error={rows.error} onRetry={() => void rows.refetch()} />
          </div>
        ) : (
          <RowsGrid
            columns={columns}
            rows={rows.data.rows}
            truncated={rows.data.truncated}
            hidden={hidden}
            primaryKey={editable ? relation.primaryKey : []}
            sort={sort}
            onSort={(column, additive) =>
              onSearch({
                ...search,
                sort: serializeSort(cycleSort(sort, column, additive)),
                page: undefined,
              })
            }
            {...(editReason === null
              ? {
                  edits,
                  onEdit: (
                    key: SqlRowKey,
                    column: string,
                    value: Parameters<typeof setCell>[3] | "revert",
                  ) =>
                    setEdits(
                      value === "revert"
                        ? revertCell(edits, key, column)
                        : setCell(edits, key, column, value),
                    ),
                  onEditInsert: (
                    id: number,
                    column: string,
                    value: Parameters<typeof setCell>[3],
                  ) => setEdits(setInsertCell(edits, id, column, value)),
                }
              : { edits })}
            onOpenRow={setOpenRow}
            onFollow={follow}
            selected={new Set(selected.keys())}
            onSelect={(key) => {
              const next = new Map(selected);
              const id = keyId(key);
              if (next.has(id)) next.delete(id);
              else next.set(id, key);
              setSelected(next);
            }}
            offset={page * size}
          />
        )}
        {open ? (
          <RowPanel
            relation={relation}
            row={open}
            rowKey={openKey}
            cutColumns={
              new Set((rows.data?.truncated ?? []).filter(([r]) => r === openRow).map(([, c]) => c))
            }
            changes={openKey ? edits.updates.get(keyId(openKey))?.values : undefined}
            editable={editReason === null && openKey !== null}
            onEdit={(column, value) => {
              if (!openKey) return;
              setEdits(
                value === "revert"
                  ? revertCell(edits, openKey, column)
                  : setCell(edits, openKey, column, value),
              );
            }}
            onFollow={follow}
            onClose={() => setOpenRow(null)}
          />
        ) : null}
      </div>

      {edits.inserts.length > 0 ? (
        <div className="flex shrink-0 flex-wrap gap-1 border-t border-border px-3.5 py-1 text-[11px] text-muted-foreground">
          Double click a cell of a new row to fill it.
          {edits.inserts.map((insert, index) => (
            <button
              key={insert.id}
              type="button"
              className="cursor-pointer text-danger hover:underline"
              onClick={() => setEdits(removeInsert(edits, insert.id))}
            >
              drop new row {index + 1}
            </button>
          ))}
        </div>
      ) : null}

      <footer className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-3.5 text-[11.5px] text-muted-foreground">
        <span className="tabular">
          {shownFrom}–{shownTo} of{" "}
          {count.isPending
            ? "…"
            : count.data?.exact
              ? rowCountLabel(total)
              : `≈ ${rowCountLabel(total)}`}
        </span>
        {rows.isFetching && !rows.isPending ? <span>loading…</span> : null}
        <select
          className="ml-auto h-6 rounded border border-border bg-background/60 px-1 text-[11.5px]"
          value={size}
          onChange={(event) =>
            onSearch({ ...search, size: Number(event.target.value), page: undefined })
          }
          aria-label="Rows per page"
        >
          {SQL_PAGE_SIZES.map((option) => (
            <option key={option} value={option}>
              {option} per page
            </option>
          ))}
        </select>
        <Button
          size="icon"
          variant="ghost"
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft className="size-4" />
        </Button>
        <span className="tabular">page {page + 1}</span>
        <Button
          size="icon"
          variant="ghost"
          disabled={!rows.data?.hasMore}
          onClick={() => setPage(page + 1)}
          aria-label="Next page"
        >
          <ChevronRight className="size-4" />
        </Button>
      </footer>
    </>
  );
}

function whereText(key: SqlRowKey): string {
  return Object.entries(key)
    .map(([column, value]) => `"${column}" = ${literal(value)}`)
    .join(" AND ");
}

function valueText(input: SqlInputValue): string {
  return input.kind === "null"
    ? "NULL"
    : input.kind === "default"
      ? "DEFAULT"
      : literal(input.text);
}

/** the statements a save will run, as sql to read rather than to execute. */
function EditPreview({ relation, edits }: { relation: SqlRelationDetail; edits: PendingEdits }) {
  const name = `"${relation.schema}"."${relation.name}"`;
  const where = whereText;
  const value = valueText;
  const lines = toBatch(edits).map((edit) => {
    switch (edit.kind) {
      case "update":
        return `UPDATE ${name} SET ${Object.entries(edit.values)
          .map(([column, input]) => `"${column}" = ${value(input)}`)
          .join(", ")} WHERE ${where(edit.key)};`;
      case "insert": {
        const entries = Object.entries(edit.values).filter(([, input]) => input.kind !== "default");
        return entries.length === 0
          ? `INSERT INTO ${name} DEFAULT VALUES;`
          : `INSERT INTO ${name} (${entries.map(([column]) => `"${column}"`).join(", ")}) VALUES (${entries
              .map(([, input]) => value(input))
              .join(", ")});`;
      }
      case "delete":
        return `DELETE FROM ${name} WHERE ${where(edit.key)};`;
    }
  });
  return (
    <pre className="max-h-40 overflow-auto rounded border border-border bg-background/60 p-2 font-mono text-[11px] whitespace-pre-wrap">
      {["BEGIN;", ...lines, "COMMIT;"].join("\n")}
    </pre>
  );
}
