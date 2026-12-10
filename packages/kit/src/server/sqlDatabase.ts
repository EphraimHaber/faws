/**
 * the sql database capability on the server: providers register a port, the
 * host reaches it through `sqlDatabaseFor` without knowing which one answers.
 */
import type { Readable } from "node:stream";

import type { ConnectionRef } from "../connection.ts";
import { SqlDatabaseUnavailableError } from "../errors.ts";
import type {
  SqlBackupFormat,
  SqlCell,
  SqlCellRequest,
  SqlCountRequest,
  SqlDatabaseSummary,
  SqlEditBatch,
  SqlEditResult,
  SqlExecuteRequest,
  SqlExecution,
  SqlRelationDetail,
  SqlRelationSummary,
  SqlRole,
  SqlRowCount,
  SqlRowPage,
  SqlRowsRequest,
  SqlSchemaGraph,
  SqlSchemaSummary,
  SqlTableRef,
} from "../sqlDatabase.ts";

export interface SqlExportRequest {
  readonly table: SqlTableRef;
  readonly filter: SqlRowsRequest["filter"];
  readonly sort: SqlRowsRequest["sort"];
}

export interface SqlBackup {
  readonly fileName: string;
  readonly contentType: string;
  readonly stream: Readable;
}

export interface SqlDatabasePort {
  /** the server version string, proving the connection works. */
  ping(ref: ConnectionRef): Promise<{ version: string; database: string; user: string }>;
  /** every database on the server the connection reaches. */
  databases(ref: ConnectionRef): Promise<SqlDatabaseSummary[]>;
  roles(ref: ConnectionRef): Promise<SqlRole[]>;
  schemas(ref: ConnectionRef): Promise<SqlSchemaSummary[]>;
  /** null lists every schema that is not the engine's own. */
  relations(ref: ConnectionRef, schema: string | null): Promise<SqlRelationSummary[]>;
  describe(ref: ConnectionRef, table: SqlTableRef): Promise<SqlRelationDetail>;
  graph(ref: ConnectionRef, schema: string): Promise<SqlSchemaGraph>;
  rows(ref: ConnectionRef, request: SqlRowsRequest): Promise<SqlRowPage>;
  count(ref: ConnectionRef, request: SqlCountRequest): Promise<SqlRowCount>;
  /** one value in full, for a cell the grid cut short. */
  cell(ref: ConnectionRef, request: SqlCellRequest): Promise<SqlCell>;
  /** all or nothing; checks the write switches itself, deletes need the destructive one. */
  applyEdits(ref: ConnectionRef, batch: SqlEditBatch): Promise<SqlEditResult>;
  /** runs read only unless write mode is on; checks the write switches itself. */
  execute(ref: ConnectionRef, request: SqlExecuteRequest): Promise<SqlExecution>;
  /** a dump of the whole database from the engine's own tool; absent when there is none. */
  backup?(
    ref: ConnectionRef,
    options: { format: SqlBackupFormat; signal: AbortSignal },
  ): Promise<SqlBackup>;
  /** every row matching, one at a time, for a download. */
  exportRows(
    ref: ConnectionRef,
    request: SqlExportRequest,
  ): AsyncIterable<{ columns: string[]; row: SqlCell[] }>;
}

const ports = new Map<string, SqlDatabasePort>();

export function registerSqlDatabase(provider: string, port: SqlDatabasePort): void {
  ports.set(provider, port);
}

export function sqlDatabaseFor(ref: ConnectionRef): SqlDatabasePort {
  const port = ports.get(ref.provider);
  if (!port) throw new SqlDatabaseUnavailableError(ref.provider);
  return port;
}
