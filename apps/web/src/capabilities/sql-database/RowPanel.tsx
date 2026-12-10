import type {
  SqlCell,
  SqlForeignKey,
  SqlInputValue,
  SqlRelationDetail,
  SqlRowKey,
} from "@faws/kit";
import { useQuery } from "@tanstack/react-query";
import { CornerDownRight, X } from "lucide-react";
import * as React from "react";

import { useSqlDatabase } from "~/capabilities/sql-database/connection";
import { inputText } from "~/capabilities/sql-database/edits";
import { equalsFilter, serializeFilter } from "~/capabilities/sql-database/filters";
import { readable } from "~/capabilities/sql-database/format";
import { Button } from "~/components/ui/button";
import { CopyIcon } from "~/components/ui/copy-button";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

/** one row laid out vertically, for long values, json and following keys both ways. */
export function RowPanel({
  relation,
  row,
  rowKey,
  cutColumns,
  changes,
  editable,
  onEdit,
  onFollow,
  onClose,
}: {
  relation: SqlRelationDetail;
  row: ReadonlyArray<SqlCell>;
  rowKey: SqlRowKey | null;
  cutColumns: ReadonlySet<number>;
  changes: Record<string, SqlInputValue> | undefined;
  editable: boolean;
  onEdit: (column: string, value: SqlInputValue | "revert") => void;
  onFollow: (foreignKey: SqlForeignKey, value: string) => void;
  onClose: () => void;
}) {
  const { routes } = useSqlDatabase();
  const singleKeyValue =
    rowKey && relation.primaryKey.length === 1 ? (rowKey[relation.primaryKey[0]!] ?? null) : null;

  return (
    <aside className="flex w-[26rem] shrink-0 flex-col border-l border-border bg-card">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3.5">
        <span className="font-mono text-[10px] tracking-[0.22em] text-muted-foreground uppercase">
          Row
        </span>
        {rowKey ? (
          <span className="truncate font-mono text-[11.5px]">
            {Object.entries(rowKey)
              .map(([column, value]) => `${column} = ${value ?? "NULL"}`)
              .join(", ")}
          </span>
        ) : null}
        <button
          type="button"
          className="ml-auto cursor-pointer text-muted-foreground"
          onClick={onClose}
          aria-label="Close"
        >
          <X className="size-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <dl className="flex flex-col divide-y divide-border">
          {relation.columns.map((column, index) => (
            <Field
              key={column.name}
              relation={relation}
              columnIndex={index}
              value={row[index] ?? null}
              cut={cutColumns.has(index)}
              rowKey={rowKey}
              change={changes?.[column.name]}
              editable={editable && !column.generated}
              onEdit={(value) => onEdit(column.name, value)}
              foreignKey={relation.foreignKeys.find(
                (key) => key.columns.length === 1 && key.columns[0] === column.name,
              )}
              onFollow={onFollow}
            />
          ))}
        </dl>
        {relation.referencedBy.length > 0 && singleKeyValue !== null ? (
          <section className="border-t border-border px-3.5 py-3">
            <h3 className="mb-2 font-mono text-[10px] tracking-[0.22em] text-muted-foreground uppercase">
              Referenced by
            </h3>
            <ul className="flex flex-col gap-1">
              {relation.referencedBy
                .filter((key) => key.columns.length === 1)
                .map((key) => (
                  <li key={`${key.source.schema}.${key.source.table}.${key.name}`}>
                    <button
                      type="button"
                      className="flex cursor-pointer items-center gap-1.5 font-mono text-[11.5px] text-info hover:underline"
                      onClick={() =>
                        routes.table(key.source, {
                          filter: serializeFilter(equalsFilter(key.columns[0]!, singleKeyValue))!,
                        })
                      }
                    >
                      <CornerDownRight className="size-3" />
                      {key.source.schema === relation.schema ? "" : `${key.source.schema}.`}
                      {key.source.table}.{key.columns[0]}
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}
      </div>
    </aside>
  );
}

function Field({
  relation,
  columnIndex,
  value,
  cut,
  rowKey,
  change,
  editable,
  onEdit,
  foreignKey,
  onFollow,
}: {
  relation: SqlRelationDetail;
  columnIndex: number;
  value: SqlCell;
  cut: boolean;
  rowKey: SqlRowKey | null;
  change: SqlInputValue | undefined;
  editable: boolean;
  onEdit: (value: SqlInputValue | "revert") => void;
  foreignKey: SqlForeignKey | undefined;
  onFollow: (foreignKey: SqlForeignKey, value: string) => void;
}) {
  const { ref } = useSqlDatabase();
  const column = relation.columns[columnIndex]!;
  const full = useQuery({
    ...trpc.sql.cell.queryOptions({
      ref,
      request: {
        schema: relation.schema,
        table: relation.name,
        column: column.name,
        key: rowKey ?? {},
      },
    }),
    enabled: cut && rowKey !== null,
  });
  const current = change ? (inputText(change) ?? null) : cut ? (full.data ?? value) : value;
  const [draft, setDraft] = React.useState<string | null>(null);
  const multiline =
    column.category === "json" || column.category === "text" || column.category === "array";

  return (
    <div className={cn("flex flex-col gap-1 px-3.5 py-2", change && "bg-warning/8")}>
      <dt className="flex items-center gap-1.5 font-mono text-[11px]">
        <span className="text-foreground">{column.name}</span>
        <span className="text-muted-foreground/70">{column.type}</span>
        {foreignKey && value !== null ? (
          <button
            type="button"
            className="ml-auto flex cursor-pointer items-center gap-1 text-info hover:underline"
            onClick={() => onFollow(foreignKey, value)}
          >
            <CornerDownRight className="size-3" /> {foreignKey.target.table}
          </button>
        ) : null}
        {current !== null ? (
          <span className={foreignKey && value !== null ? "" : "ml-auto"}>
            <CopyIcon value={current} label={`Copy ${column.name}`} />
          </span>
        ) : null}
      </dt>
      <dd>
        {draft !== null ? (
          <div className="flex flex-col gap-1.5">
            <textarea
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={Math.min(14, Math.max(3, draft.split("\n").length + 1))}
              className="w-full rounded border border-primary/50 bg-background p-1.5 font-mono text-[11.5px] focus:outline-none"
              spellCheck={false}
            />
            <div className="flex gap-1.5">
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  onEdit({ kind: "value", text: draft });
                  setDraft(null);
                }}
              >
                Keep
              </Button>
              {column.nullable ? (
                <Button
                  size="xs"
                  onClick={() => {
                    onEdit({ kind: "null" });
                    setDraft(null);
                  }}
                >
                  Set NULL
                </Button>
              ) : null}
              {column.default ? (
                <Button
                  size="xs"
                  onClick={() => {
                    onEdit({ kind: "default" });
                    setDraft(null);
                  }}
                >
                  Default
                </Button>
              ) : null}
              <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="group flex items-start gap-2">
            <pre
              className={cn(
                "min-w-0 flex-1 font-mono text-[11.5px] break-all whitespace-pre-wrap",
                current === null && "text-muted-foreground/50",
                !multiline && "line-clamp-3",
              )}
            >
              {change?.kind === "default"
                ? "DEFAULT"
                : current === null
                  ? "NULL"
                  : readable(current, column.category)}
              {cut && full.isPending ? "…" : ""}
            </pre>
            {editable ? (
              <span className="flex shrink-0 gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                {change ? (
                  <Button size="xs" variant="ghost" onClick={() => onEdit("revert")}>
                    Revert
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={cut && full.isPending}
                  onClick={() =>
                    setDraft(current === null ? "" : readable(current, column.category))
                  }
                >
                  Edit
                </Button>
              </span>
            ) : null}
          </div>
        )}
      </dd>
    </div>
  );
}
