/**
 * runs the sql database contract against a real postgres. skipped unless
 * `FAWS_TEST_PG_URL` names one, e.g.
 * `postgres://postgres:faws@127.0.0.1:55432/postgres`; the fixture schema in it
 * is dropped and recreated.
 */
import { postgresConnectionRef } from "@faws/contracts";
import { describeSqlDatabasePort, SQL_DATABASE_FIXTURE } from "@faws/kit/testing";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pgDumpPath } from "./backup.ts";
import { closeAllPools } from "./pool.ts";
import { postgresPort } from "./port.ts";
import { createMemoryPostgresStores, registerPostgresStores } from "./stores.ts";

const url = process.env["FAWS_TEST_PG_URL"];

function text(value: string | null): string {
  return value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;
}

function seed(): string {
  const { schema, people, pets, notes } = SQL_DATABASE_FIXTURE;
  return `
    DROP SCHEMA IF EXISTS ${schema} CASCADE;
    CREATE SCHEMA ${schema};
    CREATE TABLE ${schema}.people (id integer PRIMARY KEY, name text NOT NULL, age integer, data jsonb);
    CREATE TABLE ${schema}.pets (id integer PRIMARY KEY, owner_id integer REFERENCES ${schema}.people(id), name text);
    CREATE TABLE ${schema}.notes (body text);
    CREATE VIEW ${schema}.adults AS SELECT * FROM ${schema}.people WHERE age >= 30;
    INSERT INTO ${schema}.people VALUES ${people
      .map((p) => `(${p.id}, ${text(p.name)}, ${p.age ?? "NULL"}, ${text(p.data)})`)
      .join(", ")};
    INSERT INTO ${schema}.pets VALUES ${pets.map((p) => `(${p.id}, ${p.owner_id}, ${text(p.name)})`).join(", ")};
    INSERT INTO ${schema}.notes VALUES ${notes.map((n) => `(${text(n)})`).join(", ")};
    ANALYZE ${schema}.people;
  `;
}

describe.skipIf(!url)("postgres against a real server", () => {
  const ref = postgresConnectionRef("integration");
  let admin: pg.Client;

  beforeAll(async () => {
    const parsed = new URL(url!);
    const stores = createMemoryPostgresStores();
    await stores.connections.put({
      id: ref.id,
      name: "integration",
      host: parsed.hostname,
      port: Number(parsed.port || 5432),
      database: parsed.pathname.slice(1) || "postgres",
      user: decodeURIComponent(parsed.username),
      sslMode: "disable",
      revision: 1,
      createdAt: "",
      updatedAt: "",
    });
    if (parsed.password) await stores.passwords.write(ref.id, decodeURIComponent(parsed.password));
    registerPostgresStores(stores);
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
  });

  afterAll(async () => {
    await admin?.end();
    await closeAllPools();
  });

  describeSqlDatabasePort("postgres", () => ({
    port: postgresPort,
    ref,
    reset: async () => {
      await admin.query(seed());
    },
  }));
  describe("another database on the same server", () => {
    const other = "faws_integration_other";

    beforeAll(async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${other}`);
      await admin.query(`CREATE DATABASE ${other}`);
    });

    afterAll(async () => {
      await closeAllPools();
      await admin.query(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`);
    });

    it("opens it through the same saved connection", async () => {
      const otherRef = postgresConnectionRef(ref.id, other);
      const ping = await postgresPort.ping(otherRef);
      expect(ping.database).toBe(other);
      const databases = await postgresPort.databases(otherRef);
      expect(databases.find((database) => database.current)?.name).toBe(other);
    });
  });

  let dumpable = true;
  try {
    pgDumpPath();
  } catch {
    dumpable = false;
  }

  it.skipIf(!dumpable)("dumps the database with pg_dump", async () => {
    await admin.query(seed());
    const backup = await postgresPort.backup!(ref, {
      format: "plain",
      signal: new AbortController().signal,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of backup.stream) chunks.push(chunk as Buffer);
    const script = Buffer.concat(chunks).toString("utf8");
    expect(backup.fileName).toMatch(/\.sql$/);
    expect(script).toContain(`CREATE TABLE ${SQL_DATABASE_FIXTURE.schema}.people`);
  });

  it.skipIf(!dumpable)("reports what pg_dump printed when it fails", async () => {
    await expect(
      postgresPort.backup!(postgresConnectionRef(ref.id, "faws_no_such_database"), {
        format: "custom",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/faws_no_such_database/);
  });
});
