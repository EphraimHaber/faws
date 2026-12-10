/**
 * a whole database as pg_dump writes it, streamed to the caller. pg_dump is
 * the user's own install, so its version must be at least the server's.
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import * as tls from "node:tls";

import type { PostgresConnection, PostgresSslMode } from "@faws/contracts";
import type { SqlBackupFormat } from "@faws/kit";
import { resolveBinary, type SqlBackup } from "@faws/kit/server";

import { PostgresBackupError, PostgresToolMissingError } from "./errors.ts";

const WELL_KNOWN = [
  "/opt/homebrew/opt/libpq/bin/pg_dump",
  "/usr/local/opt/libpq/bin/pg_dump",
  "/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump",
  ...["18", "17", "16", "15"].map((major) => `/usr/lib/postgresql/${major}/bin/pg_dump`),
  ...["18", "17", "16", "15"].map((major) => `/usr/pgsql-${major}/bin/pg_dump`),
];

const STDERR_LIMIT = 8192;

export function pgDumpPath(): string {
  const resolution = resolveBinary("pg_dump", {
    envVar: "FAWS_PG_DUMP",
    extraPaths: WELL_KNOWN,
    installHint:
      "pg_dump was not found. Install the PostgreSQL client tools (on macOS `brew install libpq`), or set FAWS_PG_DUMP to its path.",
  });
  if (!resolution.path) throw new PostgresToolMissingError("pg_dump", resolution.problem);
  return resolution.path;
}

export function pgDumpArgs(connection: PostgresConnection, format: SqlBackupFormat): string[] {
  return [
    "--host",
    connection.host,
    "--port",
    String(connection.port),
    "--username",
    connection.user,
    "--dbname",
    connection.database,
    "--no-password",
    format === "custom" ? "--format=custom" : "--format=plain",
  ];
}

const SSL_MODES: Record<PostgresSslMode, string> = {
  disable: "disable",
  require: "require",
  "verify-full": "verify-full",
};

/** libpq reads none of node's trust, so verify full gets the app's ca set written out for it. */
async function caFile(): Promise<{ file: string; remove: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "faws-pg-"));
  const file = path.join(dir, "ca.pem");
  await fs.writeFile(file, tls.getCACertificates("default").join("\n"), { mode: 0o600 });
  return { file, remove: () => fs.rm(dir, { recursive: true, force: true }) };
}

function childEnv(
  connection: PostgresConnection,
  password: string | null,
  rootCert: string | null,
): NodeJS.ProcessEnv {
  // inherited PG variables (a service file, another host) would quietly override the saved record
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("PG")),
  );
  return {
    ...env,
    PGSSLMODE: SSL_MODES[connection.sslMode],
    PGAPPNAME: "faws",
    PGCONNECT_TIMEOUT: "10",
    ...(password ? { PGPASSWORD: password } : {}),
    ...(rootCert ? { PGSSLROOTCERT: rootCert } : {}),
  };
}

function fileName(database: string, format: SqlBackupFormat): string {
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-").slice(0, 19);
  const safe = database.replaceAll(/[^A-Za-z0-9._-]/g, "_");
  return `${safe}-${stamp}.${format === "custom" ? "dump" : "sql"}`;
}

/**
 * resolves once pg_dump has written its first bytes, so a refused login or a
 * version mismatch is an error rather than an empty download; a failure after
 * that destroys the stream, so a cut short dump never looks complete.
 */
export async function pgDump(
  connection: PostgresConnection,
  password: string | null,
  options: { format: SqlBackupFormat; signal: AbortSignal },
): Promise<SqlBackup> {
  const binary = pgDumpPath();
  const ca = connection.sslMode === "verify-full" ? await caFile() : null;
  const child = spawn(binary, pgDumpArgs(connection, options.format), {
    env: childEnv(connection, password, ca?.file ?? null),
    stdio: ["ignore", "pipe", "pipe"],
    signal: options.signal,
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (stderr.length < STDERR_LIMIT) stderr += chunk;
  });

  const out = new PassThrough();
  // a dump refused before anyone reads it would otherwise raise an unhandled error
  out.on("error", () => undefined);
  child.stdout.pipe(out, { end: false });
  const failure = (code: number | null) =>
    new PostgresBackupError(
      stderr.trim().replace(/^pg_dump: (error: )?/gm, "") ||
        (code === null ? "pg_dump was stopped." : `pg_dump exited with code ${code}.`),
    );

  const exited = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
    child.once("error", () => resolve(null));
  });
  void exited.then(async (code) => {
    await ca?.remove().catch(() => undefined);
    if (code === 0) out.end();
    else out.destroy(failure(code));
  });

  await new Promise<void>((resolve, reject) => {
    child.stdout.once("data", () => resolve());
    void exited.then((code) => (code === 0 ? resolve() : reject(failure(code))));
  });

  return {
    fileName: fileName(connection.database, options.format),
    contentType: options.format === "custom" ? "application/octet-stream" : "application/sql",
    stream: out,
  };
}
