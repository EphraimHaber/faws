/**
 * postgres as a `SqlDatabasePort`. browsing runs in read only transactions;
 * edits and the console check the write switches before they open one that
 * can write.
 */
import {
  type ConnectionRef,
  SQL_CONSOLE_ROW_LIMIT,
  type SqlCell,
  type SqlEditResult,
  type SqlExecution,
  type SqlRelationDetail,
  type SqlResultColumn,
  type SqlRowPage,
  type SqlStatementResult,
  type SqlTableRef,
} from "@faws/kit";
import {
  assertDestructive,
  assertMutable,
  isDestructiveAllowed,
  isReadOnly,
} from "@faws/kit/guard";
import type { SqlDatabasePort } from "@faws/kit/server";
import Cursor from "pg-cursor";
import type pg from "pg";

import { classifyPgError, PostgresRequestError, PostgresRowChangedError } from "./errors.ts";
import { pgDump } from "./backup.ts";
import {
  describeRelation,
  listDatabases,
  listRelations,
  listRoles,
  listSchemas,
  schemaGraph,
  typeCategories,
} from "./introspect.ts";
import { inTransaction, resolveConnection, textTypes, withSession, type Session } from "./pool.ts";
import {
  buildCellQuery,
  buildCountQuery,
  buildEdit,
  buildExportQuery,
  buildRowsQuery,
  CELL_TEXT_LIMIT,
  editableRelation,
} from "./query.ts";
import { splitStatements, statementEffect } from "./sqlText.ts";

const BROWSE_TIMEOUT_MS = 30_000;
/** exact counts stop here and fall back to the planner's estimate. */
const COUNT_TIMEOUT_MS = 5_000;
const EXACT_COUNT_BELOW = 100_000;
const DESCRIBE_TTL_MS = 15_000;

const describeCache = new Map<string, { at: number; detail: Promise<SqlRelationDetail> }>();

/** runs `fn` in a read only transaction, mapping every failure to a domain error. */
async function browse<T>(
  ref: ConnectionRef,
  fn: (session: Session) => Promise<T>,
  timeoutMs = BROWSE_TIMEOUT_MS,
): Promise<T> {
  return withSession(ref.id, async (session) => {
    try {
      return await inTransaction(session, { readOnly: true, timeoutMs }, () => fn(session));
    } catch (err) {
      throw classifyPgError(err, session.endpoint);
    }
  });
}

async function relationDetail(
  ref: ConnectionRef,
  session: Session,
  table: SqlTableRef,
): Promise<SqlRelationDetail> {
  const key = `${ref.id}\x00${session.connection.revision}\x00${table.schema}\x00${table.table}`;
  const cached = describeCache.get(key);
  if (cached && Date.now() - cached.at < DESCRIBE_TTL_MS) return cached.detail;
  const detail = describeRelation(session.client, table);
  describeCache.set(key, { at: Date.now(), detail });
  detail.catch(() => describeCache.delete(key));
  return detail;
}

function forgetDescriptions(ref: ConnectionRef): void {
  for (const key of describeCache.keys()) {
    if (key.startsWith(`${ref.id}\x00`)) describeCache.delete(key);
  }
}

function readCursor<T>(
  cursor: Cursor<T>,
  count: number,
): Promise<{ rows: T[]; result: pg.QueryResult }> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (err, rows, result) => (err ? reject(err) : resolve({ rows, result })));
  });
}

async function resultColumns(
  client: pg.ClientBase,
  fields: ReadonlyArray<pg.FieldDef>,
): Promise<SqlResultColumn[]> {
  const types = await typeCategories(
    client,
    fields.map((field) => field.dataTypeID),
  );
  return fields.map((field) => {
    const type = types.get(field.dataTypeID);
    return { name: field.name, type: type?.name ?? "unknown", category: type?.category ?? "other" };
  });
}

function cutCells(
  rows: ReadonlyArray<ReadonlyArray<SqlCell>>,
  columns: ReadonlyArray<SqlResultColumn>,
): { rows: SqlCell[][]; truncated: Array<readonly [number, number]> } {
  const truncated: Array<readonly [number, number]> = [];
  const cut = rows.map((row, r) =>
    row.map((cell, c) => {
      const limit = columns[c]?.category === "binary" ? CELL_TEXT_LIMIT + 2 : CELL_TEXT_LIMIT;
      if (cell !== null && cell.length > limit) {
        truncated.push([r, c]);
        return cell.slice(0, limit);
      }
      return cell;
    }),
  );
  return { rows: cut, truncated };
}

async function runStatement(
  client: pg.ClientBase,
  text: string,
  rowLimit: number,
): Promise<SqlStatementResult> {
  const started = performance.now();
  const cursor = client.query(
    new Cursor<SqlCell[]>(text, [], { rowMode: "array", types: textTypes }),
  );
  let read: { rows: SqlCell[][]; result: pg.QueryResult };
  try {
    read = await readCursor(cursor, rowLimit + 1);
  } finally {
    // the client queues every other query behind an open cursor, so it closes before the type lookup
    await cursor.close().catch(() => undefined);
  }
  const durationMs = Math.round(performance.now() - started);
  const { rows, result } = read;
  const columns = result.fields.length > 0 ? await resultColumns(client, result.fields) : [];
  const kept = rows.slice(0, rowLimit);
  return {
    command: result.command ?? (columns.length > 0 ? "SELECT" : ""),
    rowCount: rows.length > rowLimit ? null : (result.rowCount ?? kept.length),
    columns,
    rows: cutCells(kept, columns).rows,
    truncated: rows.length > rowLimit,
    durationMs,
  };
}

export const postgresPort: SqlDatabasePort = {
  ping: (ref) =>
    browse(ref, async ({ client }) => {
      const { rows } = await client.query<{ version: string; database: string; user: string }>(
        "SELECT pg_catalog.version() AS version, pg_catalog.current_database() AS database, current_user AS user",
      );
      return rows[0]!;
    }),

  databases: (ref) => browse(ref, ({ client }) => listDatabases(client)),

  roles: (ref) => browse(ref, ({ client }) => listRoles(client)),

  schemas: (ref) => browse(ref, ({ client }) => listSchemas(client)),

  relations: (ref, schema) => browse(ref, ({ client }) => listRelations(client, schema)),

  describe: (ref, table) => {
    forgetDescriptions(ref);
    return browse(ref, (session) => relationDetail(ref, session, table));
  },

  backup: async (ref, options) => {
    const { connection, password } = await resolveConnection(ref.id);
    return pgDump(connection, password, options);
  },

  graph: (ref, schema) => browse(ref, ({ client }) => schemaGraph(client, schema)),

  rows: (ref, request) =>
    browse(ref, async (session) => {
      const relation = await relationDetail(ref, session, request);
      const query = buildRowsQuery(relation, request);
      const result = await session.client.query<SqlCell[]>({
        text: query.text,
        values: query.values,
        rowMode: "array",
      });
      const columns: SqlResultColumn[] = relation.columns.map((column) => ({
        name: column.name,
        type: column.type,
        category: column.category,
      }));
      const hasMore = result.rows.length > request.limit;
      const { rows, truncated } = cutCells(result.rows.slice(0, request.limit), columns);
      return { columns, rows, truncated, hasMore } satisfies SqlRowPage;
    }),

  count: (ref, request) =>
    withSession(ref.id, async (session) => {
      const relation = await inTransaction(
        session,
        { readOnly: true, timeoutMs: BROWSE_TIMEOUT_MS },
        () => relationDetail(ref, session, request),
      ).catch((err: unknown) => {
        throw classifyPgError(err, session.endpoint);
      });
      const estimate = relation.estimatedRows;
      if (!request.filter && estimate !== null && estimate >= EXACT_COUNT_BELOW) {
        return { total: estimate, exact: false };
      }
      const query = buildCountQuery(relation, request.filter);
      try {
        const total = await inTransaction(
          session,
          { readOnly: true, timeoutMs: COUNT_TIMEOUT_MS },
          async () => {
            const { rows } = await session.client.query<{ total: string }>(
              query.text,
              query.values,
            );
            return Number(rows[0]?.total ?? 0);
          },
        );
        return { total, exact: true };
      } catch (err) {
        // 57014 is a cancelled statement, which here means the count ran out of time
        if ((err as { code?: string }).code === "57014") {
          return { total: request.filter ? null : estimate, exact: false };
        }
        throw classifyPgError(err, session.endpoint);
      }
    }),

  cell: (ref, request) =>
    browse(ref, async (session) => {
      const relation = await relationDetail(ref, session, request);
      const query = buildCellQuery(relation, request.column, request.key);
      const { rows } = await session.client.query<{ value: string | null }>(
        query.text,
        query.values,
      );
      if (rows.length !== 1) throw new PostgresRowChangedError("That row is no longer there.");
      return rows[0]!.value;
    }),

  applyEdits: async (ref, batch) => {
    const operation = `postgres:edit ${batch.schema}.${batch.table}`;
    assertMutable(operation);
    if (batch.edits.some((edit) => edit.kind === "delete")) assertDestructive(operation);
    return withSession(ref.id, async (session) => {
      try {
        forgetDescriptions(ref);
        const relation = await relationDetail(ref, session, batch);
        editableRelation(relation);
        const statements = batch.edits.map((edit) => ({ edit, query: buildEdit(relation, edit) }));
        return await inTransaction(
          session,
          { readOnly: false, timeoutMs: BROWSE_TIMEOUT_MS, commit: true },
          async (): Promise<SqlEditResult> => {
            const totals = { updated: 0, inserted: 0, deleted: 0 };
            for (const { edit, query } of statements) {
              const result = await session.client.query(query.text, query.values);
              if (edit.kind !== "insert" && result.rowCount !== 1) {
                throw new PostgresRowChangedError(
                  `A row to ${edit.kind} was changed or removed by someone else; nothing was saved.`,
                );
              }
              if (edit.kind === "update") totals.updated += 1;
              else if (edit.kind === "insert") totals.inserted += 1;
              else totals.deleted += 1;
            }
            return totals;
          },
        );
      } catch (err) {
        throw classifyPgError(err, session.endpoint);
      }
    });
  },

  execute: async (ref, request) => {
    const statements = splitStatements(request.sql);
    if (statements.length === 0) throw new PostgresRequestError("There is no statement to run.");
    const readOnly = isReadOnly();
    for (const statement of statements) {
      const effect = statementEffect(statement.keywords);
      if (effect === "transaction") {
        throw new PostgresRequestError(
          "Each run is its own transaction; leave out BEGIN, COMMIT and ROLLBACK.",
        );
      }
      if (readOnly && statement.keywords[0] === "COPY") {
        throw new PostgresRequestError("COPY needs write mode.");
      }
      if (!readOnly && effect === "destructive" && !isDestructiveAllowed()) {
        assertDestructive(`postgres:${statement.keywords[0]?.toLowerCase() ?? "statement"}`);
      }
    }

    return withSession(
      ref.id,
      async (session) => {
        const notices: string[] = [];
        const onNotice = (notice: { message?: string | undefined }) => {
          if (notice.message && notices.length < 200) notices.push(notice.message);
        };
        session.client.on("notice", onNotice);
        const results: SqlStatementResult[] = [];
        let index = 0;
        try {
          await inTransaction(
            session,
            { readOnly, timeoutMs: request.timeoutMs, commit: true },
            async () => {
              for (const [i, statement] of statements.entries()) {
                index = i;
                results.push(
                  await runStatement(
                    session.client,
                    statement.text,
                    request.rowLimit ?? SQL_CONSOLE_ROW_LIMIT,
                  ),
                );
              }
            },
          );
        } catch (err) {
          throw classifyPgError(err, session.endpoint, statements[index]!.offset, index);
        } finally {
          session.client.off("notice", onNotice);
        }
        forgetDescriptions(ref);
        return { results, notices, readOnly, committed: !readOnly } satisfies SqlExecution;
      },
      { fresh: true },
    );
  },

  exportRows: (ref, request) => exportGenerator(ref, request),
};

async function* exportGenerator(
  ref: ConnectionRef,
  request: Parameters<SqlDatabasePort["exportRows"]>[1],
): AsyncGenerator<{ columns: string[]; row: SqlCell[] }> {
  // a generator cannot yield from inside the session callback, so batches are handed out through a queue
  const queue: Array<{ columns: string[]; rows: SqlCell[][] } | null> = [];
  let wake: (() => void) | null = null;
  let failure: unknown = null;
  let resume: (() => void) | null = null;
  let stopped = false;
  const BATCH = 500;

  const done = withSession(ref.id, async (session) => {
    try {
      await inTransaction(session, { readOnly: true, timeoutMs: 10 * 60_000 }, async () => {
        const relation = await relationDetail(ref, session, request.table);
        const query = buildExportQuery(relation, request);
        const cursor = session.client.query(
          new Cursor<SqlCell[]>(query.text, query.values, { rowMode: "array", types: textTypes }),
        );
        const columns = relation.columns.map((column) => column.name);
        try {
          for (;;) {
            const { rows } = await readCursor(cursor, BATCH);
            if (rows.length === 0) break;
            queue.push({ columns, rows });
            wake?.();
            // wait for the consumer before reading more, so a slow download holds one batch at a time
            await new Promise<void>((resolve) => (resume = resolve));
            if (stopped) break;
          }
        } finally {
          await cursor.close().catch(() => undefined);
        }
      });
    } catch (err) {
      failure = classifyPgError(err, session.endpoint);
    } finally {
      queue.push(null);
      wake?.();
    }
  }).catch((err: unknown) => {
    failure = err;
    queue.push(null);
    wake?.();
  });

  try {
    for (;;) {
      if (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      const batch = queue.shift();
      if (batch === undefined) continue;
      if (batch === null) break;
      for (const row of batch.rows) yield { columns: batch.columns, row };
      const next = resume as (() => void) | null;
      resume = null;
      next?.();
    }
    if (failure) throw failure;
  } finally {
    stopped = true;
    const next = resume as (() => void) | null;
    next?.();
    await done;
  }
}
