import type {
  SqlCell,
  SqlColumn,
  SqlForeignKey,
  SqlInputValue,
  SqlResultColumn,
  SqlRowKey,
  SqlSort,
} from "@faws/kit";
import {
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  KeyRound,
  Link2,
  Scissors,
  Undo2,
} from "lucide-react";
import * as React from "react";

import { cellPreview } from "~/capabilities/sql-database/format";
import { inputText, keyId, type PendingEdits, rowKey } from "~/capabilities/sql-database/edits";
import { cn } from "~/lib/utils";

export interface GridColumn extends SqlResultColumn {
  /** present when the grid shows a table, absent for a console result. */
  readonly detail?: SqlColumn;
  /** a single column key this column belongs to, for following it. */
  readonly foreignKey?: SqlForeignKey;
}

const NO_KEY: ReadonlyArray<string> = [];

interface EditingCell {
  readonly row: number | `new:${number}`;
  readonly column: string;
}

/**
 * the grid shared by table browsing and console results. editing is on when
 * `edits` and `onEdit` are given and the table has a primary key.
 */
export function RowsGrid({
  columns,
  rows,
  truncated,
  hidden,
  primaryKey = NO_KEY,
  sort,
  onSort,
  edits,
  onEdit,
  onEditInsert,
  onOpenRow,
  onFollow,
  selected,
  onSelect,
  offset = 0,
}: {
  columns: ReadonlyArray<GridColumn>;
  rows: ReadonlyArray<ReadonlyArray<SqlCell>>;
  truncated?: ReadonlyArray<readonly [number, number]>;
  hidden?: ReadonlySet<string>;
  primaryKey?: ReadonlyArray<string>;
  sort?: ReadonlyArray<SqlSort>;
  onSort?: (column: string, additive: boolean) => void;
  edits?: PendingEdits;
  onEdit?: (key: SqlRowKey, column: string, value: SqlInputValue | "revert") => void;
  onEditInsert?: (id: number, column: string, value: SqlInputValue) => void;
  onOpenRow?: (row: number) => void;
  onFollow?: (foreignKey: SqlForeignKey, value: string) => void;
  selected?: ReadonlySet<string>;
  onSelect?: (key: SqlRowKey, additive: boolean) => void;
  offset?: number;
}) {
  const [editing, setEditing] = React.useState<EditingCell | null>(null);
  const visible = columns.filter((column) => !hidden?.has(column.name));
  const cut = React.useMemo(
    () => new Set((truncated ?? []).map(([r, c]) => `${r}:${c}`)),
    [truncated],
  );
  const editable = Boolean(edits && onEdit && primaryKey.length > 0);

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-max min-w-full border-separate border-spacing-0 font-mono text-[11.5px]">
        <thead className="sticky top-0 z-10 bg-card">
          <tr>
            <th className="sticky left-0 z-20 w-12 border-r border-b border-border bg-card px-2 py-1.5 text-right font-normal text-muted-foreground/60">
              #
            </th>
            {visible.map((column) => {
              const term = sort?.find((entry) => entry.column === column.name);
              const position = term ? sort!.indexOf(term) + 1 : 0;
              return (
                <th
                  key={column.name}
                  className="border-r border-b border-border px-2 py-1 text-left align-top font-normal"
                >
                  <button
                    type="button"
                    disabled={!onSort}
                    onClick={(event) => onSort?.(column.name, event.shiftKey)}
                    className="flex w-full min-w-24 max-w-72 cursor-pointer flex-col items-start gap-0.5 disabled:cursor-default"
                    title={onSort ? "Sort; shift adds to the current order" : undefined}
                  >
                    <span className="flex items-center gap-1 text-foreground">
                      {column.detail?.primaryKeyPosition ? (
                        <KeyRound className="size-3 text-warning" strokeWidth={2} />
                      ) : null}
                      {column.foreignKey ? (
                        <Link2 className="size-3 text-info" strokeWidth={2} />
                      ) : null}
                      <span className="truncate">{column.name}</span>
                      {term ? (
                        <span className="flex items-center text-primary">
                          {term.direction === "asc" ? (
                            <ArrowUp className="size-3" />
                          ) : (
                            <ArrowDown className="size-3" />
                          )}
                          {sort!.length > 1 ? <sup>{position}</sup> : null}
                        </span>
                      ) : null}
                    </span>
                    <span className="truncate text-[10px] text-muted-foreground/70">
                      {column.type}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {(edits?.inserts ?? []).map((insert) => (
            <tr key={`new:${insert.id}`} className="bg-success/6">
              <td className="sticky left-0 border-r border-b border-border bg-success/10 px-2 py-1 text-right text-success">
                new
              </td>
              {visible.map((column) => {
                const value = insert.values[column.name];
                const isEditing =
                  editing?.row === `new:${insert.id}` && editing.column === column.name;
                return (
                  <td
                    key={column.name}
                    className="max-w-72 border-r border-b border-border px-2 py-1"
                    onDoubleClick={() =>
                      setEditing({ row: `new:${insert.id}`, column: column.name })
                    }
                  >
                    {isEditing ? (
                      <CellEditor
                        value={inputText(value) ?? null}
                        column={column}
                        onDone={(next) => {
                          setEditing(null);
                          if (next) onEditInsert?.(insert.id, column.name, next);
                        }}
                      />
                    ) : value === undefined || value.kind === "default" ? (
                      <span className="text-muted-foreground/60 italic">
                        {column.detail?.default
                          ? "default"
                          : column.detail?.nullable
                            ? "NULL"
                            : "required"}
                      </span>
                    ) : value.kind === "null" ? (
                      <span className="text-muted-foreground/60">NULL</span>
                    ) : (
                      <span className="block truncate">{value.text}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          {rows.map((row, r) => {
            const key = editable ? rowKey(primaryKey, columns, row) : null;
            const id = key ? keyId(key) : null;
            const deleting = id !== null && Boolean(edits?.deletes.has(id));
            const changes = id !== null ? edits?.updates.get(id)?.values : undefined;
            const isSelected = id !== null && Boolean(selected?.has(id));
            return (
              <tr
                key={id ?? r}
                className={cn(
                  "group",
                  deleting && "opacity-50 line-through",
                  isSelected && "bg-primary/8",
                )}
              >
                <td
                  className={cn(
                    "sticky left-0 border-r border-b border-border px-2 py-1 text-right text-muted-foreground/60 tabular",
                    isSelected ? "bg-primary/12" : "bg-card group-hover:bg-accent",
                    (onOpenRow || onSelect) && "cursor-pointer",
                  )}
                  onClick={(event) => {
                    if (key && onSelect && (event.metaKey || event.ctrlKey || event.shiftKey))
                      onSelect(key, true);
                    else if (onOpenRow) onOpenRow(r);
                    else if (key) onSelect?.(key, false);
                  }}
                  title={onOpenRow ? "Open the row; cmd click to select" : undefined}
                >
                  {offset + r + 1}
                </td>
                {visible.map((column) => {
                  const c = columns.indexOf(column);
                  const original = row[c] ?? null;
                  const change = changes?.[column.name];
                  const shown = change ? (inputText(change) ?? null) : original;
                  const isEditing = editing?.row === r && editing.column === column.name;
                  const canEdit = key !== null && !column.detail?.generated && !deleting;
                  return (
                    <td
                      key={column.name}
                      className={cn(
                        "max-w-72 border-r border-b border-border px-2 py-1 group-hover:bg-accent/50",
                        change && "bg-warning/12",
                        column.category === "number" && "text-right tabular",
                      )}
                      onDoubleClick={() =>
                        canEdit ? setEditing({ row: r, column: column.name }) : onOpenRow?.(r)
                      }
                    >
                      {isEditing && key ? (
                        <CellEditor
                          value={shown}
                          column={column}
                          onDone={(next) => {
                            setEditing(null);
                            if (next) onEdit?.(key, column.name, next);
                          }}
                        />
                      ) : (
                        <span className="flex items-center gap-1">
                          <span
                            className={cn("truncate", shown === null && "text-muted-foreground/50")}
                          >
                            {change?.kind === "default"
                              ? "DEFAULT"
                              : cellPreview(shown, column.category)}
                          </span>
                          {cut.has(`${r}:${c}`) && !change ? (
                            <Scissors
                              className="size-3 shrink-0 text-muted-foreground"
                              aria-label="cut short"
                            />
                          ) : null}
                          {column.foreignKey && original !== null && onFollow ? (
                            <button
                              type="button"
                              className="ml-auto shrink-0 text-info opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                              title={`Open the ${column.foreignKey.target.table} row`}
                              onClick={() => onFollow(column.foreignKey!, original)}
                            >
                              <CornerDownRight className="size-3" />
                            </button>
                          ) : null}
                          {change && key ? (
                            <button
                              type="button"
                              className="ml-auto shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                              title={`Revert to ${cellPreview(original, column.category)}`}
                              onClick={() => onEdit?.(key, column.name, "revert")}
                            >
                              <Undo2 className="size-3" />
                            </button>
                          ) : null}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** an inline editor sized for one line: enter keeps, escape drops, alt+backspace sets null. */
function CellEditor({
  value,
  column,
  onDone,
}: {
  value: string | null;
  column: GridColumn;
  onDone: (next: SqlInputValue | null) => void;
}) {
  const [text, setText] = React.useState(value ?? "");
  const done = React.useRef(false);
  const finish = (next: SqlInputValue | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };

  if (column.category === "boolean" || column.detail?.enumValues) {
    const options = column.detail?.enumValues ?? ["true", "false"];
    return (
      <select
        autoFocus
        className="w-full rounded border border-primary/50 bg-background px-1 py-0.5"
        defaultValue={value ?? "\u0000"}
        onChange={(event) =>
          finish(
            event.target.value === "\u0000"
              ? { kind: "null" }
              : { kind: "value", text: event.target.value },
          )
        }
        onBlur={() => finish(null)}
        onKeyDown={(event) => event.key === "Escape" && finish(null)}
      >
        {column.detail?.nullable !== false ? <option value={"\u0000"}>NULL</option> : null}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      autoFocus
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => finish(text === (value ?? "") ? null : { kind: "value", text })}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(text === (value ?? "") ? null : { kind: "value", text });
        else if (event.key === "Escape") finish(null);
        else if (event.key === "Backspace" && event.altKey) {
          event.preventDefault();
          finish({ kind: "null" });
        }
      }}
      placeholder={value === null ? "NULL" : undefined}
      className="w-full min-w-24 rounded border border-primary/50 bg-background px-1 py-0.5 focus:outline-none"
    />
  );
}
