/**
 * saved postgres connections. a record names where a database is and never
 * carries its password, which lives in the credential store keyed by the
 * record id, so the record is safe in the settings file and on the wire.
 */
import type { ConnectionRef } from "@faws/kit";
import { z } from "zod";

export const POSTGRES_PROVIDER = "postgres";

/** a database other than the saved one rides in the id after a slash; connection ids never hold one. */
export function postgresConnectionRef(id: string, database?: string | null): ConnectionRef {
  return { provider: POSTGRES_PROVIDER, id: database ? `${id}/${database}` : id };
}

export function parsePostgresRefId(id: string): { connection: string; database: string | null } {
  const slash = id.indexOf("/");
  return slash === -1
    ? { connection: id, database: null }
    : { connection: id.slice(0, slash), database: id.slice(slash + 1) || null };
}

/**
 * `require` encrypts without checking the certificate, as libpq's mode of the
 * same name does; `verify-full` checks the chain against the app's trust store
 * and the host name.
 */
export const POSTGRES_SSL_MODES = ["disable", "require", "verify-full"] as const;
export type PostgresSslMode = (typeof POSTGRES_SSL_MODES)[number];

export interface PostgresConnection {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly sslMode: PostgresSslMode;
  /** bumped on every save, so a pool built from an older record is replaced. */
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const postgresConnectionSchema: z.ZodType<PostgresConnection, unknown> = z.object({
  id: z.string().min(1),
  name: z.string().min(1).catch("Unnamed"),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65_535).catch(5432),
  database: z.string().min(1).catch("postgres"),
  user: z.string().min(1).catch("postgres"),
  // an unreadable mode falls back to verifying, never to plain text
  sslMode: z.enum(POSTGRES_SSL_MODES).catch("verify-full"),
  revision: z.number().int().nonnegative().catch(1),
  createdAt: z.string().catch(""),
  updatedAt: z.string().catch(""),
});

/** parses entry by entry, so one broken record costs only itself. */
export const postgresConnectionListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = postgresConnectionSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );

/**
 * saving a connection. the password is write only: blank keeps what is stored,
 * so a form that was never shown it cannot erase it by submitting the field.
 */
export const postgresConnectionInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Give the connection a name.").max(64),
  host: z
    .string()
    .trim()
    .min(1, "Enter a host name or address.")
    .max(253)
    .refine((value) => !/[\s/@]/.test(value), "Enter the host alone, without a scheme or path."),
  port: z.coerce.number().int().min(1, "Ports run from 1 to 65535.").max(65_535).default(5432),
  database: z.string().trim().min(1, "Enter a database name.").max(63),
  user: z.string().trim().min(1, "Enter a user name.").max(63),
  password: z.string().max(1024).optional(),
  clearPassword: z.boolean().default(false),
  sslMode: z.enum(POSTGRES_SSL_MODES).default("verify-full"),
});

export type PostgresConnectionInput = z.input<typeof postgresConnectionInputSchema>;
export type PostgresConnectionValues = z.output<typeof postgresConnectionInputSchema>;

export const postgresConnectionIdSchema = z.object({ id: z.string().min(1) });

export interface PostgresCredentialSummary {
  readonly id: string;
  readonly hasPassword: boolean;
}

export const postgresConnectionOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("save"), connection: postgresConnectionSchema }),
  z.object({ op: z.literal("remove"), id: z.string().min(1) }),
]);
export type PostgresConnectionOp = z.infer<typeof postgresConnectionOpSchema>;

export function applyPostgresConnectionOp(
  current: ReadonlyArray<PostgresConnection>,
  op: PostgresConnectionOp,
): PostgresConnection[] {
  if (op.op === "remove") return current.filter((entry) => entry.id !== op.id);
  return [...current.filter((entry) => entry.id !== op.connection.id), op.connection];
}

export interface PostgresProbe {
  readonly ok: boolean;
  readonly version: string | null;
  readonly error: string | null;
  /** the sqlstate or node error code, when the server or socket gave one. */
  readonly code: string | null;
}

/**
 * reads a `postgres://` url into form fields, for pasting a connection string.
 * returns null for anything that is not one.
 */
export function parsePostgresUrl(text: string): Partial<PostgresConnectionValues> | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
  const sslmode = url.searchParams.get("sslmode");
  const sslMode: PostgresSslMode | undefined =
    sslmode === "disable"
      ? "disable"
      : sslmode === "verify-full" || sslmode === "verify-ca"
        ? "verify-full"
        : sslmode
          ? "require"
          : undefined;
  return {
    ...(url.hostname ? { host: decodeURIComponent(url.hostname) } : {}),
    ...(url.port ? { port: Number(url.port) } : {}),
    ...(url.pathname.length > 1 ? { database: decodeURIComponent(url.pathname.slice(1)) } : {}),
    ...(url.username ? { user: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(sslMode ? { sslMode } : {}),
  };
}
