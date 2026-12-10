/**
 * catalog reads. only `pg_catalog` is consulted, with qualified operators, so
 * a hostile `search_path` cannot change what these queries mean.
 */
import type {
  SqlColumn,
  SqlConstraint,
  SqlConstraintKind,
  SqlDatabaseSummary,
  SqlForeignKey,
  SqlIndex,
  SqlRelationDetail,
  SqlRelationKind,
  SqlRelationSummary,
  SqlRole,
  SqlSchemaGraph,
  SqlSchemaSummary,
  SqlTableRef,
  SqlValueCategory,
} from "@faws/kit";
import type pg from "pg";

import { PostgresRequestError } from "./errors.ts";

const RELKINDS: Record<string, SqlRelationKind> = {
  r: "table",
  p: "partitioned-table",
  v: "view",
  m: "materialized-view",
  f: "foreign-table",
};

const SYSTEM_SCHEMA = `(n.nspname OPERATOR(pg_catalog.=) 'information_schema' OR n.nspname OPERATOR(pg_catalog.~) '^pg_')`;

/** one client runs one query at a time; pg 9 refuses overlapping ones. */
async function inOrder<T extends Array<() => Promise<unknown>>>(
  steps: [...T],
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const results: unknown[] = [];
  for (const step of steps) results.push(await step());
  return results as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

/** maps a type to how the renderer shows it, from its name and `typcategory`. */
export function categorize(typname: string, typcategory: string): SqlValueCategory {
  if (typname === "json" || typname === "jsonb") return "json";
  if (typname === "uuid") return "uuid";
  if (typname === "bytea") return "binary";
  switch (typcategory) {
    case "B":
      return "boolean";
    case "N":
      return "number";
    case "S":
      return "text";
    case "D":
      return "datetime";
    case "E":
      return "enum";
    case "A":
      return "array";
    default:
      return "other";
  }
}

function num(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function listSchemas(client: pg.ClientBase): Promise<SqlSchemaSummary[]> {
  const { rows } = await client.query<{
    name: string;
    owner: string;
    relations: string;
    system: string;
  }>(`
    SELECT n.nspname AS name,
           pg_catalog.pg_get_userbyid(n.nspowner) AS owner,
           (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class c
             WHERE c.relnamespace OPERATOR(pg_catalog.=) n.oid
               AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r','p','v','m','f']::"char"[])
               AND NOT c.relispartition) AS relations,
           ${SYSTEM_SCHEMA} AS system
      FROM pg_catalog.pg_namespace n
     WHERE n.nspname OPERATOR(pg_catalog.!~) '^pg_(toast|temp_)'
       AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
     ORDER BY ${SYSTEM_SCHEMA}, n.nspname`);
  return rows.map((row) => ({
    name: row.name,
    owner: row.owner,
    relationCount: Number(row.relations),
    system: row.system === "true",
  }));
}

const RELATION_COLUMNS = `
  n.nspname AS schema,
  c.relname AS name,
  c.relkind AS kind,
  CASE WHEN c.reltuples OPERATOR(pg_catalog.<) 0 THEN NULL ELSE c.reltuples::bigint END AS estimate,
  CASE WHEN c.relkind OPERATOR(pg_catalog.=) 'p'
       THEN (SELECT pg_catalog.sum(pg_catalog.pg_total_relation_size(i.inhrelid))
               FROM pg_catalog.pg_inherits i WHERE i.inhparent OPERATOR(pg_catalog.=) c.oid)
       WHEN c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r','m']::"char"[])
       THEN pg_catalog.pg_total_relation_size(c.oid) END AS size,
  pg_catalog.has_table_privilege(c.oid, 'SELECT') AS can_select,
  pg_catalog.obj_description(c.oid, 'pg_class') AS comment`;

interface RelationRow {
  schema: string;
  name: string;
  kind: string;
  estimate: string | null;
  size: string | null;
  can_select: string;
  comment: string | null;
  oid?: string;
}

function toSummary(row: RelationRow): SqlRelationSummary {
  return {
    schema: row.schema,
    name: row.name,
    kind: RELKINDS[row.kind] ?? "table",
    estimatedRows: num(row.estimate),
    sizeBytes: num(row.size),
    canSelect: row.can_select === "true",
    comment: row.comment,
  };
}

export async function listRelations(
  client: pg.ClientBase,
  schema: string | null,
): Promise<SqlRelationSummary[]> {
  const { rows } = await client.query<RelationRow>(
    `SELECT ${RELATION_COLUMNS}
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
      WHERE ($1::text IS NULL AND NOT ${SYSTEM_SCHEMA} OR n.nspname OPERATOR(pg_catalog.=) $1)
        AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r','p','v','m','f']::"char"[])
        AND NOT c.relispartition
        AND n.nspname OPERATOR(pg_catalog.!~) '^pg_(toast|temp_)'
      ORDER BY n.nspname, c.relname`,
    [schema],
  );
  return rows.map(toSummary);
}

interface ColumnRow {
  relation: string;
  name: string;
  type: string;
  typname: string;
  typcategory: string;
  nullable: string;
  default: string | null;
  generated: string;
  identity: string;
  pk_position: string | null;
  enum_values: string | null;
  comment: string | null;
}

const COLUMN_QUERY = `
  SELECT a.attrelid::text AS relation,
         a.attname AS name,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
         t.typname,
         t.typcategory,
         NOT a.attnotnull AS nullable,
         CASE WHEN a.attgenerated OPERATOR(pg_catalog.=) '' THEN pg_catalog.pg_get_expr(d.adbin, d.adrelid) END AS default,
         a.attgenerated OPERATOR(pg_catalog.<>) '' AS generated,
         a.attidentity OPERATOR(pg_catalog.<>) '' AS identity,
         (SELECT k.pos FROM pg_catalog.pg_constraint pk,
                 LATERAL pg_catalog.unnest(pk.conkey) WITH ORDINALITY AS k(attnum, pos)
           WHERE pk.conrelid OPERATOR(pg_catalog.=) a.attrelid
             AND pk.contype OPERATOR(pg_catalog.=) 'p'
             AND k.attnum OPERATOR(pg_catalog.=) a.attnum) AS pk_position,
         CASE WHEN t.typtype OPERATOR(pg_catalog.=) 'e' THEN
           (SELECT pg_catalog.array_to_json(pg_catalog.array_agg(e.enumlabel ORDER BY e.enumsortorder))::text
              FROM pg_catalog.pg_enum e WHERE e.enumtypid OPERATOR(pg_catalog.=) t.oid) END AS enum_values,
         pg_catalog.col_description(a.attrelid, a.attnum) AS comment
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_type t ON t.oid OPERATOR(pg_catalog.=) a.atttypid
    LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid OPERATOR(pg_catalog.=) a.attrelid AND d.adnum OPERATOR(pg_catalog.=) a.attnum
   WHERE a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped`;

function toColumn(row: ColumnRow): SqlColumn {
  return {
    name: row.name,
    type: row.type,
    category: categorize(row.typname, row.typcategory),
    nullable: row.nullable === "true",
    default: row.default,
    generated: row.generated === "true",
    identity: row.identity === "true",
    primaryKeyPosition: num(row.pk_position),
    enumValues: row.enum_values ? (JSON.parse(row.enum_values) as string[]) : null,
    comment: row.comment,
  };
}

const ACTIONS: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
};

interface ForeignKeyRow {
  name: string;
  source_schema: string;
  source_table: string;
  columns: string;
  target_schema: string;
  target_table: string;
  target_columns: string;
  on_update: string;
  on_delete: string;
}

const FOREIGN_KEY_QUERY = `
  SELECT con.conname AS name,
         sn.nspname AS source_schema, sc.relname AS source_table,
         (SELECT pg_catalog.array_to_json(pg_catalog.array_agg(a.attname ORDER BY k.pos))::text
            FROM pg_catalog.unnest(con.conkey) WITH ORDINALITY AS k(attnum, pos)
            JOIN pg_catalog.pg_attribute a ON a.attrelid OPERATOR(pg_catalog.=) con.conrelid AND a.attnum OPERATOR(pg_catalog.=) k.attnum) AS columns,
         tn.nspname AS target_schema, tc.relname AS target_table,
         (SELECT pg_catalog.array_to_json(pg_catalog.array_agg(a.attname ORDER BY k.pos))::text
            FROM pg_catalog.unnest(con.confkey) WITH ORDINALITY AS k(attnum, pos)
            JOIN pg_catalog.pg_attribute a ON a.attrelid OPERATOR(pg_catalog.=) con.confrelid AND a.attnum OPERATOR(pg_catalog.=) k.attnum) AS target_columns,
         con.confupdtype AS on_update, con.confdeltype AS on_delete
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class sc ON sc.oid OPERATOR(pg_catalog.=) con.conrelid
    JOIN pg_catalog.pg_namespace sn ON sn.oid OPERATOR(pg_catalog.=) sc.relnamespace
    JOIN pg_catalog.pg_class tc ON tc.oid OPERATOR(pg_catalog.=) con.confrelid
    JOIN pg_catalog.pg_namespace tn ON tn.oid OPERATOR(pg_catalog.=) tc.relnamespace
   WHERE con.contype OPERATOR(pg_catalog.=) 'f'
     AND con.conparentid OPERATOR(pg_catalog.=) 0`;

function toForeignKey(row: ForeignKeyRow): SqlForeignKey {
  return {
    name: row.name,
    source: { schema: row.source_schema, table: row.source_table },
    columns: JSON.parse(row.columns) as string[],
    target: { schema: row.target_schema, table: row.target_table },
    targetColumns: JSON.parse(row.target_columns) as string[],
    onUpdate: ACTIONS[row.on_update] ?? row.on_update,
    onDelete: ACTIONS[row.on_delete] ?? row.on_delete,
  };
}

const CONSTRAINT_KINDS: Record<string, SqlConstraintKind> = {
  p: "primary-key",
  u: "unique",
  c: "check",
  f: "foreign-key",
  x: "exclusion",
};

export async function describeRelation(
  client: pg.ClientBase,
  ref: SqlTableRef,
): Promise<SqlRelationDetail> {
  const relation = await client.query<RelationRow & { oid: string }>(
    `SELECT c.oid::text AS oid, ${RELATION_COLUMNS}
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
      WHERE n.nspname OPERATOR(pg_catalog.=) $1 AND c.relname OPERATOR(pg_catalog.=) $2
        AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r','p','v','m','f']::"char"[])`,
    [ref.schema, ref.table],
  );
  const row = relation.rows[0];
  if (!row) throw new PostgresRequestError(`${ref.schema}.${ref.table} does not exist.`);
  const oid = row.oid;

  const [columns, foreignKeys, referencedBy, indexes, constraints, view] = await inOrder([
    () =>
      client.query<ColumnRow>(
        `${COLUMN_QUERY} AND a.attrelid OPERATOR(pg_catalog.=) $1::oid ORDER BY a.attnum`,
        [oid],
      ),
    () =>
      client.query<ForeignKeyRow>(
        `${FOREIGN_KEY_QUERY} AND con.conrelid OPERATOR(pg_catalog.=) $1::oid ORDER BY con.conname`,
        [oid],
      ),
    () =>
      client.query<ForeignKeyRow>(
        `${FOREIGN_KEY_QUERY} AND con.confrelid OPERATOR(pg_catalog.=) $1::oid ORDER BY sn.nspname, sc.relname, con.conname`,
        [oid],
      ),
    () =>
      client.query<{
        name: string;
        definition: string;
        unique: string;
        primary: string;
        size: string | null;
      }>(
        `SELECT ic.relname AS name, pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,
              i.indisunique AS unique, i.indisprimary AS primary,
              pg_catalog.pg_relation_size(i.indexrelid) AS size
         FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class ic ON ic.oid OPERATOR(pg_catalog.=) i.indexrelid
        WHERE i.indrelid OPERATOR(pg_catalog.=) $1::oid
        ORDER BY i.indisprimary DESC, ic.relname`,
        [oid],
      ),
    () =>
      client.query<{ name: string; kind: string; definition: string }>(
        `SELECT conname AS name, contype AS kind, pg_catalog.pg_get_constraintdef(oid) AS definition
         FROM pg_catalog.pg_constraint
        WHERE conrelid OPERATOR(pg_catalog.=) $1::oid
        ORDER BY contype, conname`,
        [oid],
      ),
    () =>
      row.kind === "v" || row.kind === "m"
        ? client.query<{ definition: string }>(
            `SELECT pg_catalog.pg_get_viewdef($1::oid, true) AS definition`,
            [oid],
          )
        : Promise.resolve(null),
  ]);

  const detailColumns = columns.rows.map(toColumn);
  const primaryKey = detailColumns
    .filter((column) => column.primaryKeyPosition !== null)
    .toSorted((a, b) => a.primaryKeyPosition! - b.primaryKeyPosition!)
    .map((column) => column.name);

  return {
    ...toSummary(row),
    columns: detailColumns,
    primaryKey,
    foreignKeys: foreignKeys.rows.map(toForeignKey),
    referencedBy: referencedBy.rows.map(toForeignKey),
    indexes: indexes.rows.map((index): SqlIndex => ({
      name: index.name,
      definition: index.definition,
      unique: index.unique === "true",
      primary: index.primary === "true",
      sizeBytes: num(index.size),
    })),
    constraints: constraints.rows.flatMap((constraint): SqlConstraint[] => {
      const kind = CONSTRAINT_KINDS[constraint.kind];
      return kind ? [{ name: constraint.name, kind, definition: constraint.definition }] : [];
    }),
    viewDefinition: view?.rows[0]?.definition ?? null,
  };
}

export async function schemaGraph(client: pg.ClientBase, schema: string): Promise<SqlSchemaGraph> {
  const [relations, columns, foreignKeys] = await inOrder([
    () =>
      client.query<{ oid: string; name: string; kind: string }>(
        `SELECT c.oid::text AS oid, c.relname AS name, c.relkind AS kind
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
        WHERE n.nspname OPERATOR(pg_catalog.=) $1
          AND c.relkind OPERATOR(pg_catalog.=) ANY (ARRAY['r','p','v','m','f']::"char"[])
          AND NOT c.relispartition
        ORDER BY c.relname`,
        [schema],
      ),
    () =>
      client.query<ColumnRow>(
        `${COLUMN_QUERY}
         AND a.attrelid OPERATOR(pg_catalog.=) ANY (
           SELECT c.oid FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
            WHERE n.nspname OPERATOR(pg_catalog.=) $1)
       ORDER BY a.attrelid, a.attnum`,
        [schema],
      ),
    () =>
      client.query<ForeignKeyRow>(
        `${FOREIGN_KEY_QUERY} AND (sn.nspname OPERATOR(pg_catalog.=) $1 OR tn.nspname OPERATOR(pg_catalog.=) $1)
       ORDER BY sc.relname, con.conname`,
        [schema],
      ),
  ]);

  const byRelation = new Map<string, ColumnRow[]>();
  for (const column of columns.rows) {
    const list = byRelation.get(column.relation) ?? [];
    list.push(column);
    byRelation.set(column.relation, list);
  }

  return {
    schema,
    relations: relations.rows.map((relation) => ({
      name: relation.name,
      kind: RELKINDS[relation.kind] ?? "table",
      columns: (byRelation.get(relation.oid) ?? []).map((column) => {
        const full = toColumn(column);
        return {
          name: full.name,
          type: full.type,
          nullable: full.nullable,
          primaryKeyPosition: full.primaryKeyPosition,
        };
      }),
    })),
    foreignKeys: foreignKeys.rows.map(toForeignKey),
  };
}

/** categories for result columns the console did not get from a table description. */
export async function typeCategories(
  client: pg.ClientBase,
  oids: ReadonlyArray<number>,
): Promise<Map<number, { name: string; category: SqlValueCategory }>> {
  const unique = [...new Set(oids)];
  if (unique.length === 0) return new Map();
  const { rows } = await client.query<{
    oid: string;
    name: string;
    typname: string;
    typcategory: string;
  }>(
    `SELECT t.oid::text AS oid, pg_catalog.format_type(t.oid, NULL) AS name, t.typname, t.typcategory
       FROM pg_catalog.pg_type t WHERE t.oid OPERATOR(pg_catalog.=) ANY ($1::oid[])`,
    [unique],
  );
  return new Map(
    rows.map((row) => [
      Number(row.oid),
      { name: row.name, category: categorize(row.typname, row.typcategory) },
    ]),
  );
}

export async function listDatabases(client: pg.ClientBase): Promise<SqlDatabaseSummary[]> {
  const { rows } = await client.query<{
    name: string;
    owner: string;
    encoding: string;
    size: string | null;
    current: string;
    can_connect: string;
    is_template: string;
    comment: string | null;
  }>(`
    SELECT d.datname AS name,
           pg_catalog.pg_get_userbyid(d.datdba) AS owner,
           pg_catalog.pg_encoding_to_char(d.encoding) AS encoding,
           CASE WHEN pg_catalog.has_database_privilege(d.oid, 'CONNECT')
                THEN pg_catalog.pg_database_size(d.oid) END AS size,
           d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database() AS current,
           d.datallowconn AND pg_catalog.has_database_privilege(d.oid, 'CONNECT') AS can_connect,
           d.datistemplate AS is_template,
           pg_catalog.shobj_description(d.oid, 'pg_database') AS comment
      FROM pg_catalog.pg_database d
     ORDER BY d.datistemplate, d.datname`);
  return rows.map((row) => ({
    name: row.name,
    owner: row.owner,
    encoding: row.encoding,
    sizeBytes: row.size === null ? null : Number(row.size),
    current: row.current === "true",
    canConnect: row.can_connect === "true",
    isTemplate: row.is_template === "true",
    comment: row.comment,
  }));
}

export async function listRoles(client: pg.ClientBase): Promise<SqlRole[]> {
  const { rows } = await client.query<{
    name: string;
    can_login: string;
    superuser: string;
    create_db: string;
    create_role: string;
    replication: string;
    bypass_rls: string;
    inherit: string;
    connection_limit: string;
    valid_until: string | null;
    member_of: string;
    current: string;
    comment: string | null;
  }>(`
    SELECT r.rolname AS name,
           r.rolcanlogin AS can_login,
           r.rolsuper AS superuser,
           r.rolcreatedb AS create_db,
           r.rolcreaterole AS create_role,
           r.rolreplication AS replication,
           r.rolbypassrls AS bypass_rls,
           r.rolinherit AS inherit,
           r.rolconnlimit AS connection_limit,
           r.rolvaliduntil AS valid_until,
           pg_catalog.to_json(ARRAY(SELECT g.rolname FROM pg_catalog.pg_auth_members m
                   JOIN pg_catalog.pg_roles g ON g.oid OPERATOR(pg_catalog.=) m.roleid
                  WHERE m.member OPERATOR(pg_catalog.=) r.oid
                  ORDER BY g.rolname)::text[]) AS member_of,
           r.rolname OPERATOR(pg_catalog.=) current_user AS current,
           pg_catalog.shobj_description(r.oid, 'pg_authid') AS comment
      FROM pg_catalog.pg_roles r
     ORDER BY r.rolname OPERATOR(pg_catalog.~) '^pg_', r.rolname`);
  return rows.map((row) => ({
    name: row.name,
    canLogin: row.can_login === "true",
    superuser: row.superuser === "true",
    createDatabase: row.create_db === "true",
    createRole: row.create_role === "true",
    replication: row.replication === "true",
    bypassRowSecurity: row.bypass_rls === "true",
    inherit: row.inherit === "true",
    connectionLimit: Number(row.connection_limit) < 0 ? null : Number(row.connection_limit),
    validUntil: row.valid_until === "infinity" ? null : row.valid_until,
    memberOf: JSON.parse(row.member_of) as string[],
    system: row.name.startsWith("pg_"),
    current: row.current === "true",
    comment: row.comment,
  }));
}
