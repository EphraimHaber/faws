import type { SqlCell, SqlValueCategory } from "@faws/kit";

/** how a value reads in a single grid cell: one line, json compacted, bytes as hex. */
export function cellPreview(value: SqlCell, category: SqlValueCategory): string {
  if (value === null) return "NULL";
  if (category === "json") return value.replaceAll(/\s*\n\s*/g, " ");
  return value.replaceAll(/\r?\n/g, " ↵ ");
}

/** json pretty printed for reading; anything else unchanged. */
export function readable(value: string, category: SqlValueCategory): string {
  if (category !== "json") return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

export function rowCountLabel(count: number | null | undefined): string {
  if (count === null || count === undefined) return "-";
  return new Intl.NumberFormat(undefined, {
    notation: count >= 100_000 ? "compact" : "standard",
  }).format(count);
}

/** a value as a sql literal, for showing what a pending edit will run. */
export function literal(value: SqlCell): string {
  return value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;
}

export const KIND_LABELS = {
  table: "table",
  "partitioned-table": "partitioned",
  view: "view",
  "materialized-view": "mat. view",
  "foreign-table": "foreign",
} as const;
