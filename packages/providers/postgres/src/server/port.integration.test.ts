/**
 * runs the sql database contract against a real postgres. skipped unless
 * `FAWS_TEST_PG_URL` names one, e.g.
 * `postgres://postgres:faws@127.0.0.1:55432/postgres`; the fixture schema in it
 * is dropped and recreated.
 */
import { postgresConnectionRef } from "@faws/contracts";
import { describeSqlDatabasePort, SQL_DATABASE_FIXTURE } from "@faws/kit/testing";
import pg from "pg";
import { afterAll, beforeAll, describe } from "vitest";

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
});
