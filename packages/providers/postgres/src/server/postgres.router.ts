/**
 * saved postgres connections. these edit local configuration, so the write
 * switches do not apply; the password goes in and never comes back out.
 */
import {
  postgresConnectionIdSchema,
  postgresConnectionInputSchema,
  type PostgresConnection,
  type PostgresConnectionValues,
  type PostgresCredentialSummary,
  type PostgresProbe,
} from "@faws/contracts";
import { createLogger, guard, providerProcedure, router } from "@faws/kit/server";
import pg from "pg";

import { classifyPgError, PostgresConnectionNotFoundError } from "./errors.ts";
import { clientConfig, endpointOf, invalidatePool } from "./pool.ts";
import { postgresConnections, postgresPasswords } from "./stores.ts";

const log = createLogger("postgres-connections");

const postgresProcedure = providerProcedure("postgres");

export async function savePostgresConnection(
  input: PostgresConnectionValues,
  now: () => Date = () => new Date(),
): Promise<PostgresConnection> {
  const existing = input.id ? await postgresConnections().get(input.id) : null;
  if (input.id && !existing) throw new PostgresConnectionNotFoundError(input.id);
  const at = now().toISOString();
  const connection: PostgresConnection = {
    id: existing?.id ?? crypto.randomUUID(),
    name: input.name,
    host: input.host,
    port: input.port,
    database: input.database,
    user: input.user,
    sslMode: input.sslMode,
    revision: (existing?.revision ?? 0) + 1,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  if (input.password) await postgresPasswords().write(connection.id, input.password);
  else if (input.clearPassword) await postgresPasswords().remove(connection.id);
  await postgresConnections().put(connection);
  await invalidatePool(connection.id);
  return connection;
}

/** connects with what is in the form, falling back to the stored password when it is blank. */
export async function probePostgresConnection(
  input: PostgresConnectionValues,
): Promise<PostgresProbe> {
  const stored = input.id && !input.clearPassword ? await postgresPasswords().read(input.id) : null;
  const client = new pg.Client(clientConfig(input, input.password || stored));
  try {
    await client.connect();
    const { rows } = await client.query<{ version: string }>(
      "SELECT pg_catalog.version() AS version",
    );
    return { ok: true, version: rows[0]?.version ?? null, error: null, code: null };
  } catch (err) {
    const classified = classifyPgError(err, endpointOf(input));
    const code = (classified as { code?: unknown }).code;
    return {
      ok: false,
      version: null,
      error: classified.message,
      code: typeof code === "string" ? code : ((classified as { reason?: string }).reason ?? null),
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export const postgresRouter = router({
  /** which saved connections have a stored password; never the password. */
  credentials: postgresProcedure.query(() =>
    guard(async (): Promise<PostgresCredentialSummary[]> => {
      const withPassword = new Set(await postgresPasswords().ids());
      const connections = await postgresConnections().list();
      return connections.map((connection) => ({
        id: connection.id,
        hasPassword: withPassword.has(connection.id),
      }));
    }),
  ),

  save: postgresProcedure
    .meta({ effect: "local" })
    .input(postgresConnectionInputSchema)
    .mutation(({ input }) =>
      guard(async () => {
        const connection = await savePostgresConnection(input);
        log.info(
          { id: connection.id, endpoint: endpointOf(connection) },
          "postgres connection saved",
        );
        return connection;
      }),
    ),

  remove: postgresProcedure
    .meta({ effect: "local" })
    .input(postgresConnectionIdSchema)
    .mutation(({ input }) =>
      guard(async () => {
        await postgresConnections().remove(input.id);
        await postgresPasswords().remove(input.id);
        await invalidatePool(input.id);
        return { ok: true } as const;
      }),
    ),

  test: postgresProcedure
    .meta({ effect: "local" })
    .input(postgresConnectionInputSchema)
    .mutation(({ input }) => guard(() => probePostgresConnection(input))),
});
