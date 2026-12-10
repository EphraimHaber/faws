import type { SqlColumn, SqlFilter, SqlFilterCondition, SqlFilterOperator } from "@faws/kit";
import { Plus, X } from "lucide-react";
import * as React from "react";

import {
  isCondition,
  isUnary,
  OPERATOR_LABELS,
  operatorsFor,
} from "~/capabilities/sql-database/filters";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

type Combinator = "and" | "or";

interface Group {
  readonly combinator: Combinator;
  readonly items: ReadonlyArray<SqlFilterCondition | Group>;
}

function isGroup(item: SqlFilterCondition | Group): item is Group {
  return "combinator" in item;
}

function toGroup(filter: SqlFilter | null): Group {
  if (!filter) return { combinator: "and", items: [] };
  if (isCondition(filter)) return { combinator: "and", items: [filter] };
  const combinator: Combinator = "and" in filter ? "and" : "or";
  const parts = "and" in filter ? filter.and : filter.or;
  return {
    combinator,
    items: parts.map((part) => (isCondition(part) ? part : toGroup(part))),
  };
}

function fromGroup(group: Group): SqlFilter | null {
  const parts = group.items
    .map((item) => (isGroup(item) ? fromGroup(item) : item))
    .filter((part): part is SqlFilter => part !== null);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return group.combinator === "and" ? { and: parts } : { or: parts };
}

/** nested and/or conditions over a table's columns; applies only when asked. */
export function FilterBuilder({
  columns,
  filter,
  onApply,
  onClose,
}: {
  columns: ReadonlyArray<SqlColumn>;
  filter: SqlFilter | null;
  onApply: (next: SqlFilter | null) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = React.useState<Group>(() => {
    const group = toGroup(filter);
    return group.items.length > 0
      ? group
      : { combinator: "and", items: [{ column: columns[0]?.name ?? "", op: "eq", value: "" }] };
  });

  return (
    <div className="flex flex-col gap-2 border-b border-border bg-card/60 px-3.5 py-2.5">
      <GroupEditor group={draft} columns={columns} depth={0} onChange={setDraft} />
      <div className="flex items-center gap-2">
        <Button size="xs" variant="default" onClick={() => onApply(fromGroup(draft))}>
          Apply
        </Button>
        <Button size="xs" variant="ghost" onClick={() => onApply(null)}>
          Clear
        </Button>
        <Button size="xs" variant="ghost" className="ml-auto" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

function GroupEditor({
  group,
  columns,
  depth,
  onChange,
  onRemove,
}: {
  group: Group;
  columns: ReadonlyArray<SqlColumn>;
  depth: number;
  onChange: (next: Group) => void;
  onRemove?: () => void;
}) {
  const update = (index: number, item: SqlFilterCondition | Group) =>
    onChange({ ...group, items: group.items.map((current, i) => (i === index ? item : current)) });
  const remove = (index: number) =>
    onChange({ ...group, items: group.items.filter((_, i) => i !== index) });
  const blank: SqlFilterCondition = { column: columns[0]?.name ?? "", op: "eq", value: "" };

  return (
    <div
      className={cn("flex flex-col gap-1.5", depth > 0 && "rounded-md border border-border p-2")}
    >
      {group.items.map((item, index) => (
        // items are only appended and removed, and every field is controlled, so position is a stable key
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="flex items-start gap-2">
          <span className="w-10 shrink-0 pt-1 text-right font-mono text-[10.5px] text-muted-foreground uppercase">
            {index === 0 ? (
              "where"
            ) : index === 1 ? (
              <button
                type="button"
                className="cursor-pointer text-primary"
                onClick={() =>
                  onChange({ ...group, combinator: group.combinator === "and" ? "or" : "and" })
                }
                title="Switch between and and or"
              >
                {group.combinator}
              </button>
            ) : (
              group.combinator
            )}
          </span>
          {isGroup(item) ? (
            <div className="min-w-0 flex-1">
              <GroupEditor
                group={item}
                columns={columns}
                depth={depth + 1}
                onChange={(next) => update(index, next)}
                onRemove={() => remove(index)}
              />
            </div>
          ) : (
            <ConditionEditor
              condition={item}
              columns={columns}
              onChange={(next) => update(index, next)}
              onRemove={() => remove(index)}
            />
          )}
        </div>
      ))}
      <div className="flex items-center gap-1.5 pl-12">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => onChange({ ...group, items: [...group.items, blank] })}
        >
          <Plus className="size-3" /> Condition
        </Button>
        {depth === 0 ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              onChange({
                ...group,
                items: [
                  ...group.items,
                  { combinator: group.combinator === "and" ? "or" : "and", items: [blank] },
                ],
              })
            }
          >
            <Plus className="size-3" /> Group
          </Button>
        ) : null}
        {onRemove ? (
          <Button size="xs" variant="ghost" className="ml-auto" onClick={onRemove}>
            Remove group
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const control =
  "h-6 rounded border border-border bg-background/60 px-1.5 font-mono text-[11.5px] focus:border-primary/50 focus:outline-none";

function ConditionEditor({
  condition,
  columns,
  onChange,
  onRemove,
}: {
  condition: SqlFilterCondition;
  columns: ReadonlyArray<SqlColumn>;
  onChange: (next: SqlFilterCondition) => void;
  onRemove: () => void;
}) {
  const column = columns.find((candidate) => candidate.name === condition.column);
  const operators = operatorsFor(column?.category ?? "text");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <select
        className={cn(control, "max-w-56")}
        value={condition.column}
        onChange={(event) => {
          const next = columns.find((candidate) => candidate.name === event.target.value);
          const allowed = operatorsFor(next?.category ?? "text");
          onChange({
            ...condition,
            column: event.target.value,
            op: allowed.includes(condition.op) ? condition.op : allowed[0]!,
          });
        }}
      >
        {columns.map((option) => (
          <option key={option.name} value={option.name}>
            {option.name}
          </option>
        ))}
      </select>
      <select
        className={control}
        value={condition.op}
        onChange={(event) =>
          onChange({ ...condition, op: event.target.value as SqlFilterOperator })
        }
      >
        {operators.map((op) => (
          <option key={op} value={op}>
            {OPERATOR_LABELS[op]}
          </option>
        ))}
      </select>
      {isUnary(condition.op) ? null : column?.enumValues && condition.op !== "in" ? (
        <select
          className={cn(control, "min-w-32")}
          value={condition.value ?? ""}
          onChange={(event) => onChange({ ...condition, value: event.target.value })}
        >
          <option value="" />
          {column.enumValues.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={cn(control, "min-w-40 flex-1")}
          value={condition.value ?? ""}
          onChange={(event) => onChange({ ...condition, value: event.target.value })}
          placeholder={
            condition.op === "in"
              ? "a, b, c"
              : condition.op.toLowerCase().includes("like")
                ? "%text%"
                : "value"
          }
          spellCheck={false}
        />
      )}
      <button
        type="button"
        className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
        onClick={onRemove}
        aria-label="Remove condition"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
