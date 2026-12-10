/**
 * one pool per saved connection, rebuilt when the record or its password
 * changes. every value comes back as postgres's own text, so int8, numeric and
 * timestamps keep their precision on the way to the renderer.
 */
import { isIP } from "node:net";

import { parsePostgresRefId, type PostgresConnection } from "@faws/contracts";
import { DomainError } from "@faws/kit";
import { createLogger } from "@faws/kit/server";
import pg from "pg";

import { classifyPgError, PostgresConnectionNotFoundError } from "./errors.ts";
import { postgresConnections, postgresPasswords } from "./stores.ts";

const log = createLogger("postgres");

const BOOL_OID = 16;

export const textTypes = {
  getTypeParser: (oid: number) =>
    oid === BOOL_OID
      ? (value: string) => (value === "t" ? "true" : "false")
      : (value: string) => value,
};

export function endpointOf(connection: Pick<PostgresConnection, "host" | "port">): string {
  return `postgres://${connection.host.includes(":") ? `[${connection.host}]` : connection.host}:${connection.port}`;
}

export function clientConfig(
  connection: Pick<PostgresConnection, "host" | "port" | "database" | "user" | "sslMode">,
  password: string | null,
): pg.ClientConfig {
  return {
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    ...(password ? { password } : {}),
    ssl:
      connection.sslMode === "disable"
        ? false
        : connection.sslMode === "require"
          ? { rejectUnauthorized: false }
          : // node refuses an ip address as a server name; the address is then checked against the certificate
            {
              rejectUnauthorized: true,
              ...(isIP(connection.host) ? {} : { servername: connection.host }),
            },
    application_name: "faws",
    connectionTimeoutMillis: 10_000,
    types: textTypes,
  };
}

interface Entry {
  readonly pool: pg.Pool;
  readonly revision: number;
  readonly connection: PostgresConnection;
}

const pools = new Map<string, Promise<Entry>>();

/** keyed by the ref id, so each database on one server gets its own pool. */
async function build(refId: string): Promise<Entry> {
  const { connection, password } = await resolveConnection(refId);
  const pool = new pg.Pool({
    ...clientConfig(connection, password),
    max: 4,
    idleTimeoutMillis: 30_000,
  });
  // an idle client losing its socket is reported here; without a listener it would crash the server
  pool.on("error", (err) =>
    log.warn({ id: connection.id, err: err.message }, "idle postgres client failed"),
  );
  return { pool, revision: connection.revision, connection };
}

async function entryFor(refId: string): Promise<Entry> {
  const { connection: id } = parsePostgresRefId(refId);
  const current = await postgresConnections().get(id);
  if (!current) {
    await invalidatePool(id);
    throw new PostgresConnectionNotFoundError(id);
  }
  const cached = pools.get(refId);
  if (cached) {
    const entry = await cached.catch(() => null);
    if (entry && entry.revision === current.revision) return entry;
    await closePool(refId);
  }
  const next = build(refId);
  pools.set(refId, next);
  next.catch(() => pools.delete(refId));
  return next;
}

export interface Session {
  readonly client: pg.PoolClient;
  readonly connection: PostgresConnection;
  readonly endpoint: string;
}

/**
 * runs `fn` on one client. `fresh` resets the session afterwards, for callers
 * that run arbitrary sql which could change settings or roles.
 */
export async function withSession<T>(
  id: string,
  fn: (session: Session) => Promise<T>,
  options: { fresh?: boolean } = {},
): Promise<T> {
  const entry = await entryFor(id);
  const endpoint = endpointOf(entry.connection);
  let client: pg.PoolClient;
  try {
    client = await entry.pool.connect();
  } catch (err) {
    throw classifyPgError(err, endpoint);
  }
  let broken: Error | undefined;
  try {
    return await fn({ client, connection: entry.connection, endpoint });
  } catch (err) {
    // a statement postgres refused, or a request we refused, leaves the socket usable
    const usable = err instanceof DomainError || (err as { severity?: string }).severity;
    if (!usable) broken = err instanceof Error ? err : new Error(String(err));
    throw err;
  } finally {
    if (options.fresh && !broken) {
      try {
        await client.query("DISCARD ALL");
      } catch (err) {
        broken = err instanceof Error ? err : new Error(String(err));
      }
    }
    client.release(broken);
  }
}

/**
 * runs `fn` inside a transaction that is always rolled back unless `commit`
 * is set, with a statement timeout scoped to it.
 */
export async function inTransaction<T>(
  session: Session,
  options: { readOnly: boolean; timeoutMs: number; commit?: boolean },
  fn: () => Promise<T>,
): Promise<T> {
  const { client } = session;
  await client.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
  try {
    await client.query(`SET LOCAL statement_timeout = ${Math.trunc(options.timeoutMs)}`);
    const result = await fn();
    await client.query(options.commit && !options.readOnly ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

async function closePool(refId: string): Promise<void> {
  const cached = pools.get(refId);
  pools.delete(refId);
  if (!cached) return;
  const entry = await cached.catch(() => null);
  await entry?.pool.end().catch(() => undefined);
}

/** closes the saved connection's pools, one per database it was opened on. */
export async function invalidatePool(id: string): Promise<void> {
  const keys = [...pools.keys()].filter((key) => parsePostgresRefId(key).connection === id);
  await Promise.all(keys.map((key) => closePool(key)));
}

export async function closeAllPools(): Promise<void> {
  await Promise.all([...pools.keys()].map((key) => closePool(key)));
}

/** the saved record with the ref's database in place of the saved one, for tools outside the pool. */
export async function resolveConnection(
  refId: string,
): Promise<{ connection: PostgresConnection; password: string | null }> {
  const { connection: id, database } = parsePostgresRefId(refId);
  const saved = await postgresConnections().get(id);
  if (!saved) throw new PostgresConnectionNotFoundError(id);
  return {
    connection: database ? { ...saved, database } : saved,
    password: await postgresPasswords().read(id),
  };
}
