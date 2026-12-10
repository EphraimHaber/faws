/**
 * structured requests to parameterised sql. identifiers are checked against
 * the relation's own columns before they are quoted, operators come from a
 * closed list, and every value is a parameter.
 */
import type {
  SqlColumn,
  SqlEdit,
  SqlFilter,
  SqlFilterOperator,
  SqlInputValue,
  SqlRelationDetail,
  SqlRowKey,
  SqlSort,
} from "@faws/kit";

import { PostgresRequestError } from "./errors.ts";
import { qualified, quoteIdent } from "./sqlText.ts";

export interface BuiltQuery {
  readonly text: string;
  readonly values: unknown[];
}

/** characters a grid cell carries before it is marked as cut short. */
export const CELL_TEXT_LIMIT = 8192;

const COMPARISON: Partial<Record<SqlFilterOperator, string>> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

const PATTERN: Partial<Record<SqlFilterOperator, string>> = {
  like: "LIKE",
  ilike: "ILIKE",
  notLike: "NOT LIKE",
};

class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

function columnOf(relation: SqlRelationDetail, name: string): SqlColumn {
  const column = relation.columns.find((candidate) => candidate.name === name);
  if (!column) {
    throw new PostgresRequestError(`${relation.schema}.${relation.name} has no column "${name}".`);
  }
  return column;
}

/** splits an `in` list on commas, trimming each item; `\,` keeps a literal comma. */
export function splitList(value: string): string[] {
  return value
    .split(/(?<!\\),/)
    .map((item) => item.trim().replaceAll("\\,", ","))
    .filter((item) => item.length > 0);
}

function condition(relation: SqlRelationDetail, filter: SqlFilter, params: Params): string | null {
  if ("and" in filter || "or" in filter) {
    const parts = ("and" in filter ? filter.and : filter.or)
      .map((part) => condition(relation, part, params))
      .filter((part): part is string => part !== null);
    if (parts.length === 0) return null;
    return `(${parts.join("and" in filter ? " AND " : " OR ")})`;
  }
  const column = columnOf(relation, filter.column);
  const ident = quoteIdent(column.name);
  if (filter.op === "isNull") return `${ident} IS NULL`;
  if (filter.op === "isNotNull") return `${ident} IS NOT NULL`;
  const value = filter.value ?? "";
  const comparison = COMPARISON[filter.op];
  if (comparison) return `${ident} ${comparison} ${params.add(value)}`;
  const pattern = PATTERN[filter.op];
  // patterns match the text form, so they work on numbers, dates and json too
  if (pattern) return `${ident}::text ${pattern} ${params.add(value)}`;
  if (filter.op === "in") {
    const items = splitList(value);
    if (items.length === 0) return "false";
    return `${ident} IN (${items.map((item) => params.add(item)).join(", ")})`;
  }
  throw new PostgresRequestError(`Unknown filter operator "${filter.op as string}".`);
}

export function whereClause(
  relation: SqlRelationDetail,
  filter: SqlFilter | null,
  params: Params,
): string {
  if (!filter) return "";
  const built = condition(relation, filter, params);
  return built ? ` WHERE ${built}` : "";
}

function orderClause(relation: SqlRelationDetail, sort: ReadonlyArray<SqlSort>): string {
  const terms = sort.map(
    (term) =>
      `${quoteIdent(columnOf(relation, term.column).name)} ${term.direction === "desc" ? "DESC" : "ASC"}`,
  );
  // the primary key breaks ties, so offset paging neither repeats nor skips rows
  for (const key of relation.primaryKey) {
    if (!sort.some((term) => term.column === key)) terms.push(`${quoteIdent(key)} ASC`);
  }
  return terms.length > 0 ? ` ORDER BY ${terms.join(", ")}` : "";
}

/** how a column is read for the grid: long text and binary are cut in the database. */
function gridExpression(column: SqlColumn): string {
  const ident = quoteIdent(column.name);
  switch (column.category) {
    case "binary":
      return `substring(${ident} from 1 for ${CELL_TEXT_LIMIT / 2 + 1}) AS ${ident}`;
    case "text":
    case "json":
    case "array":
    case "other":
      return `left(${ident}::text, ${CELL_TEXT_LIMIT + 1}) AS ${ident}`;
    default:
      return ident;
  }
}

export function buildRowsQuery(
  relation: SqlRelationDetail,
  request: {
    filter: SqlFilter | null;
    sort: ReadonlyArray<SqlSort>;
    limit: number;
    offset: number;
  },
): BuiltQuery {
  const params = new Params();
  const where = whereClause(relation, request.filter, params);
  const order = orderClause(relation, request.sort);
  const limit = params.add(request.limit + 1);
  const offset = params.add(request.offset);
  const select = relation.columns.map(gridExpression).join(", ");
  return {
    text: `SELECT ${select} FROM ${qualified(relation.schema, relation.name)}${where}${order} LIMIT ${limit} OFFSET ${offset}`,
    values: params.values,
  };
}

export function buildExportQuery(
  relation: SqlRelationDetail,
  request: { filter: SqlFilter | null; sort: ReadonlyArray<SqlSort> },
): BuiltQuery {
  const params = new Params();
  const where = whereClause(relation, request.filter, params);
  const order = orderClause(relation, request.sort);
  const select = relation.columns.map((column) => quoteIdent(column.name)).join(", ");
  return {
    text: `SELECT ${select} FROM ${qualified(relation.schema, relation.name)}${where}${order}`,
    values: params.values,
  };
}

export function buildCountQuery(relation: SqlRelationDetail, filter: SqlFilter | null): BuiltQuery {
  const params = new Params();
  const where = whereClause(relation, filter, params);
  return {
    text: `SELECT count(*) AS total FROM ${qualified(relation.schema, relation.name)}${where}`,
    values: params.values,
  };
}

function keyClause(relation: SqlRelationDetail, key: SqlRowKey, params: Params): string {
  if (relation.primaryKey.length === 0) {
    throw new PostgresRequestError(
      `${relation.schema}.${relation.name} has no primary key, so its rows cannot be named one at a time.`,
    );
  }
  const given = Object.keys(key);
  if (
    given.length !== relation.primaryKey.length ||
    !relation.primaryKey.every((column) => given.includes(column))
  ) {
    throw new PostgresRequestError(
      `A row of ${relation.schema}.${relation.name} is named by ${relation.primaryKey.join(", ")}.`,
    );
  }
  return relation.primaryKey
    .map((column) => {
      const value = key[column];
      return value === null || value === undefined
        ? `${quoteIdent(column)} IS NULL`
        : `${quoteIdent(column)} = ${params.add(value)}`;
    })
    .join(" AND ");
}

export function buildCellQuery(
  relation: SqlRelationDetail,
  column: string,
  key: SqlRowKey,
): BuiltQuery {
  const params = new Params();
  const target = columnOf(relation, column);
  const where = keyClause(relation, key, params);
  return {
    text: `SELECT ${quoteIdent(target.name)}::text AS value FROM ${qualified(relation.schema, relation.name)} WHERE ${where} LIMIT 2`,
    values: params.values,
  };
}

function valueExpression(value: SqlInputValue, params: Params): string {
  if (value.kind === "null") return "NULL";
  if (value.kind === "default") return "DEFAULT";
  return params.add(value.text);
}

function writableColumn(relation: SqlRelationDetail, name: string): SqlColumn {
  const column = columnOf(relation, name);
  if (column.generated) throw new PostgresRequestError(`"${name}" is generated and cannot be set.`);
  return column;
}

export function editableRelation(relation: SqlRelationDetail): void {
  if (relation.kind !== "table" && relation.kind !== "partitioned-table") {
    throw new PostgresRequestError(
      `${relation.schema}.${relation.name} is a ${relation.kind.replace("-", " ")}; only tables are edited here.`,
    );
  }
}

/** one edit as one statement; updates and deletes name a single row by primary key. */
export function buildEdit(relation: SqlRelationDetail, edit: SqlEdit): BuiltQuery {
  const params = new Params();
  const table = qualified(relation.schema, relation.name);
  switch (edit.kind) {
    case "update": {
      const entries = Object.entries(edit.values);
      if (entries.length === 0)
        throw new PostgresRequestError("An update needs at least one value.");
      const sets = entries.map(
        ([name, value]) =>
          `${quoteIdent(writableColumn(relation, name).name)} = ${valueExpression(value, params)}`,
      );
      const where = keyClause(relation, edit.key, params);
      return {
        text: `UPDATE ${table} SET ${sets.join(", ")} WHERE ${where}`,
        values: params.values,
      };
    }
    case "insert": {
      const entries = Object.entries(edit.values).filter(([, value]) => value.kind !== "default");
      if (entries.length === 0) return { text: `INSERT INTO ${table} DEFAULT VALUES`, values: [] };
      const columns = entries.map(([name]) => quoteIdent(writableColumn(relation, name).name));
      const values = entries.map(([, value]) => valueExpression(value, params));
      return {
        text: `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.join(", ")})`,
        values: params.values,
      };
    }
    case "delete": {
      const where = keyClause(relation, edit.key, params);
      return { text: `DELETE FROM ${table} WHERE ${where}`, values: params.values };
    }
  }
}
