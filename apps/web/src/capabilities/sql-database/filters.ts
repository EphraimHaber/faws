import {
  SQL_UNARY_OPERATORS,
  type SqlFilter,
  type SqlFilterCondition,
  type SqlFilterOperator,
  type SqlSort,
  type SqlValueCategory,
} from "@faws/kit";

export const OPERATOR_LABELS: Record<SqlFilterOperator, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  like: "like",
  ilike: "ilike",
  notLike: "not like",
  in: "in",
  isNull: "is null",
  isNotNull: "is not null",
};

/** the operators worth offering for a column; ordering ones make no sense on json or binary. */
export function operatorsFor(category: SqlValueCategory): SqlFilterOperator[] {
  const all: SqlFilterOperator[] = [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "like",
    "ilike",
    "notLike",
    "in",
    "isNull",
    "isNotNull",
  ];
  if (category === "boolean") return ["eq", "neq", "isNull", "isNotNull"];
  if (category === "json" || category === "binary" || category === "array") {
    return ["like", "ilike", "notLike", "isNull", "isNotNull"];
  }
  return all;
}

export function isUnary(op: SqlFilterOperator): boolean {
  return SQL_UNARY_OPERATORS.has(op);
}

export function isCondition(filter: SqlFilter): filter is SqlFilterCondition {
  return "column" in filter;
}

/** clicking a header cycles ascending, descending, unsorted; shift adds to the existing order. */
export function cycleSort(
  sort: ReadonlyArray<SqlSort>,
  column: string,
  additive: boolean,
): SqlSort[] {
  const current = sort.find((term) => term.column === column);
  const others = additive ? sort.filter((term) => term.column !== column) : [];
  if (!current) return [...others, { column, direction: "asc" }];
  if (current.direction === "asc") return [...others, { column, direction: "desc" }];
  return others;
}

/** a one line description of a filter, for a chip. */
export function describeFilter(filter: SqlFilter): string {
  if (isCondition(filter)) {
    const label = OPERATOR_LABELS[filter.op];
    return isUnary(filter.op)
      ? `${filter.column} ${label}`
      : `${filter.column} ${label} ${filter.value ?? ""}`;
  }
  const joiner = "and" in filter ? " and " : " or ";
  const parts = ("and" in filter ? filter.and : filter.or).map(describeFilter);
  return parts.length > 1 ? `(${parts.join(joiner)})` : (parts[0] ?? "");
}

export function equalsFilter(column: string, value: string | null): SqlFilter {
  return value === null ? { column, op: "isNull" } : { column, op: "eq", value };
}
