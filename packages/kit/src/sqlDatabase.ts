/**
 * values cross the wire as text or null: int8, numeric and microsecond timestamps
 * lose precision as js numbers, so the engine's own text form is shown and edited.
 */
import { z } from "zod";

/** one value, in the engine's own text form. */
export type SqlCell = string | null;

export type SqlRelationKind =
  | "table"
  | "partitioned-table"
  | "view"
  | "materialized-view"
  | "foreign-table";

/** how the renderer should display and edit a column's values. */
export type SqlValueCategory =
  | "text"
  | "number"
  | "boolean"
  | "json"
  | "datetime"
  | "uuid"
  | "binary"
  | "enum"
  | "array"
  | "other";

export interface SqlSchemaSummary {
  readonly name: string;
  readonly owner: string;
  readonly relationCount: number;
  /** catalog schemas the engine ships with, listed after the user's own. */
  readonly system: boolean;
}

export interface SqlDatabaseSummary {
  readonly name: string;
  readonly owner: string;
  readonly encoding: string;
  /** null when the user may not connect to it, which the size needs. */
  readonly sizeBytes: number | null;
  /** the database this connection reads. */
  readonly current: boolean;
  readonly canConnect: boolean;
  readonly isTemplate: boolean;
  readonly comment: string | null;
}

export interface SqlRole {
  readonly name: string;
  readonly canLogin: boolean;
  readonly superuser: boolean;
  readonly createDatabase: boolean;
  readonly createRole: boolean;
  readonly replication: boolean;
  readonly bypassRowSecurity: boolean;
  readonly inherit: boolean;
  /** null when unlimited. */
  readonly connectionLimit: number | null;
  readonly validUntil: string | null;
  readonly memberOf: string[];
  /** roles the engine ships with, such as `pg_read_all_data`. */
  readonly system: boolean;
  /** the role this connection signed in as. */
  readonly current: boolean;
  readonly comment: string | null;
}

export const SQL_BACKUP_FORMATS = ["plain", "custom"] as const;
export type SqlBackupFormat = (typeof SQL_BACKUP_FORMATS)[number];

export interface SqlRelationSummary {
  readonly schema: string;
  readonly name: string;
  readonly kind: SqlRelationKind;
  /** the planner's estimate; null when the engine has never analysed the table. */
  readonly estimatedRows: number | null;
  readonly sizeBytes: number | null;
  readonly canSelect: boolean;
  readonly comment: string | null;
}

export interface SqlColumn {
  readonly name: string;
  /** the type as the engine spells it, e.g. `character varying(64)`. */
  readonly type: string;
  readonly category: SqlValueCategory;
  readonly nullable: boolean;
  /** the default expression, as sql. */
  readonly default: string | null;
  readonly generated: boolean;
  readonly identity: boolean;
  /** 1 based position within the primary key, null when not part of it. */
  readonly primaryKeyPosition: number | null;
  readonly enumValues: ReadonlyArray<string> | null;
  readonly comment: string | null;
}

export interface SqlTableRef {
  readonly schema: string;
  readonly table: string;
}

export interface SqlForeignKey {
  readonly name: string;
  readonly source: SqlTableRef;
  readonly columns: ReadonlyArray<string>;
  readonly target: SqlTableRef;
  readonly targetColumns: ReadonlyArray<string>;
  readonly onUpdate: string;
  readonly onDelete: string;
}

export interface SqlIndex {
  readonly name: string;
  readonly definition: string;
  readonly unique: boolean;
  readonly primary: boolean;
  readonly sizeBytes: number | null;
}

export type SqlConstraintKind = "primary-key" | "unique" | "check" | "foreign-key" | "exclusion";

export interface SqlConstraint {
  readonly name: string;
  readonly kind: SqlConstraintKind;
  readonly definition: string;
}

export interface SqlRelationDetail extends SqlRelationSummary {
  readonly columns: ReadonlyArray<SqlColumn>;
  /** column names in key order; empty when the relation has no primary key. */
  readonly primaryKey: ReadonlyArray<string>;
  /** keys on this relation that point elsewhere. */
  readonly foreignKeys: ReadonlyArray<SqlForeignKey>;
  /** keys elsewhere that point at this relation. */
  readonly referencedBy: ReadonlyArray<SqlForeignKey>;
  readonly indexes: ReadonlyArray<SqlIndex>;
  readonly constraints: ReadonlyArray<SqlConstraint>;
  readonly viewDefinition: string | null;
}

/** every relation in one schema with its columns and keys, for a diagram. */
export interface SqlSchemaGraph {
  readonly schema: string;
  readonly relations: ReadonlyArray<{
    readonly name: string;
    readonly kind: SqlRelationKind;
    readonly columns: ReadonlyArray<
      Pick<SqlColumn, "name" | "type" | "nullable" | "primaryKeyPosition">
    >;
  }>;
  /** includes keys that leave the schema, so the diagram can show where they go. */
  readonly foreignKeys: ReadonlyArray<SqlForeignKey>;
}

export interface SqlResultColumn {
  readonly name: string;
  readonly type: string;
  readonly category: SqlValueCategory;
}

export interface SqlRowPage {
  readonly columns: ReadonlyArray<SqlResultColumn>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqlCell>>;
  /** cells cut short for the grid, as `[row, column]`; `cell` reads one in full. */
  readonly truncated: ReadonlyArray<readonly [number, number]>;
  readonly hasMore: boolean;
}

export interface SqlRowCount {
  /** null when neither an exact count nor an estimate is available. */
  readonly total: number | null;
  readonly exact: boolean;
}

export interface SqlStatementResult {
  /** the command tag, such as `SELECT` or `UPDATE`. */
  readonly command: string;
  /** rows returned or affected, as the engine reports it. */
  readonly rowCount: number | null;
  readonly columns: ReadonlyArray<SqlResultColumn>;
  readonly rows: ReadonlyArray<ReadonlyArray<SqlCell>>;
  /** more rows existed than were read. */
  readonly truncated: boolean;
  readonly durationMs: number;
}

export interface SqlExecution {
  /** one per statement run, in order. */
  readonly results: ReadonlyArray<SqlStatementResult>;
  readonly notices: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly committed: boolean;
}

export const SQL_FILTER_OPERATORS = [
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
] as const;
export type SqlFilterOperator = (typeof SQL_FILTER_OPERATORS)[number];

/** operators that take no value. */
export const SQL_UNARY_OPERATORS: ReadonlySet<SqlFilterOperator> = new Set(["isNull", "isNotNull"]);

export interface SqlFilterCondition {
  readonly column: string;
  readonly op: SqlFilterOperator;
  /** for `in`, a list separated by commas; ignored by the unary operators. */
  readonly value?: string | undefined;
}

export type SqlFilter =
  | { readonly and: ReadonlyArray<SqlFilter> }
  | { readonly or: ReadonlyArray<SqlFilter> }
  | SqlFilterCondition;

const identifier = z.string().min(1).max(256);

export const sqlTableRefSchema = z.object({ schema: identifier, table: identifier });

export const sqlFilterConditionSchema = z.object({
  column: identifier,
  op: z.enum(SQL_FILTER_OPERATORS),
  value: z.string().max(65_536).optional(),
});

export const sqlFilterSchema: z.ZodType<SqlFilter> = z.lazy(() =>
  z.union([
    z.object({ and: z.array(sqlFilterSchema).max(64) }),
    z.object({ or: z.array(sqlFilterSchema).max(64) }),
    sqlFilterConditionSchema,
  ]),
);

export const sqlSortSchema = z.object({
  column: identifier,
  direction: z.enum(["asc", "desc"]),
});
export type SqlSort = z.infer<typeof sqlSortSchema>;

export const SQL_PAGE_SIZES = [50, 100, 250, 500] as const;
export const SQL_MAX_PAGE_SIZE = 500;

export const sqlRowsRequestSchema = sqlTableRefSchema.extend({
  filter: sqlFilterSchema.nullable().default(null),
  sort: z.array(sqlSortSchema).max(16).default([]),
  limit: z.number().int().min(1).max(SQL_MAX_PAGE_SIZE).default(100),
  offset: z.number().int().min(0).default(0),
});
export type SqlRowsRequest = z.infer<typeof sqlRowsRequestSchema>;

export const sqlCountRequestSchema = sqlTableRefSchema.extend({
  filter: sqlFilterSchema.nullable().default(null),
});
export type SqlCountRequest = z.infer<typeof sqlCountRequestSchema>;

/** primary key column to its value, which is how a row is named for edits and full reads. */
export const sqlRowKeySchema = z.record(identifier, z.string().nullable());
export type SqlRowKey = z.infer<typeof sqlRowKeySchema>;

export const sqlCellRequestSchema = sqlTableRefSchema.extend({
  column: identifier,
  key: sqlRowKeySchema,
});
export type SqlCellRequest = z.infer<typeof sqlCellRequestSchema>;

export const sqlInputValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("value"), text: z.string() }),
  z.object({ kind: z.literal("null") }),
  z.object({ kind: z.literal("default") }),
]);
export type SqlInputValue = z.infer<typeof sqlInputValueSchema>;

export const sqlEditSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("update"),
    key: sqlRowKeySchema,
    values: z.record(identifier, sqlInputValueSchema),
  }),
  z.object({ kind: z.literal("insert"), values: z.record(identifier, sqlInputValueSchema) }),
  z.object({ kind: z.literal("delete"), key: sqlRowKeySchema }),
]);
export type SqlEdit = z.infer<typeof sqlEditSchema>;

export const sqlEditBatchSchema = sqlTableRefSchema.extend({
  edits: z.array(sqlEditSchema).min(1).max(1000),
});
export type SqlEditBatch = z.infer<typeof sqlEditBatchSchema>;

export interface SqlEditResult {
  readonly updated: number;
  readonly inserted: number;
  readonly deleted: number;
}

export const SQL_CONSOLE_ROW_LIMIT = 1000;

export const sqlExecuteRequestSchema = z.object({
  sql: z.string().min(1).max(1_000_000),
  rowLimit: z.number().int().min(1).max(10_000).default(SQL_CONSOLE_ROW_LIMIT),
  timeoutMs: z.number().int().min(100).max(600_000).default(30_000),
});
export type SqlExecuteRequest = z.infer<typeof sqlExecuteRequestSchema>;
