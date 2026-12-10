/**
 * the behaviour every sql database port owes the browser. a provider runs
 * `describeSqlDatabasePort` against a backend whose `reset` loads the data
 * `SQL_DATABASE_FIXTURE` describes, in its own dialect.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ConnectionRef } from "../connection.ts";
import { ReadOnlyModeError } from "../errors.ts";
import { setDestructiveAllowed, setReadOnly } from "../guard.ts";
import type { SqlDatabasePort } from "../server/sqlDatabase.ts";
import type { SqlCell, SqlFilter } from "../sqlDatabase.ts";

export const SQL_DATABASE_FIXTURE = {
  schema: "faws_fixture",
  /** id integer primary key, name text not null, age integer null, data json null */
  people: [
    { id: 1, name: "Ada", age: 36, data: '{"a": 1}' },
    { id: 2, name: "Brendan", age: null, data: null },
    { id: 3, name: "Cleo", age: 29, data: "[]" },
    { id: 4, name: "Dmitri", age: 51, data: '{"b": 2}' },
    { id: 5, name: "Eve", age: 29, data: null },
  ],
  /** id integer primary key, owner_id integer references people(id), name text */
  pets: [
    { id: 1, owner_id: 1, name: "Rex" },
    { id: 2, owner_id: 1, name: "Tom" },
    { id: 3, owner_id: 3, name: "Kit" },
  ],
  /** body text, and no primary key */
  notes: ["first", "second"],
  /** a view over people with age >= 30 */
  view: "adults",
} as const;

export interface SqlDatabasePortHarness {
  readonly port: SqlDatabasePort;
  readonly ref: ConnectionRef;
  /** puts the fixture back exactly as described. */
  readonly reset: () => Promise<void>;
}

const people = { schema: SQL_DATABASE_FIXTURE.schema, table: "people" };
const pets = { schema: SQL_DATABASE_FIXTURE.schema, table: "pets" };
const notes = { schema: SQL_DATABASE_FIXTURE.schema, table: "notes" };

export function describeSqlDatabasePort(name: string, harness: () => SqlDatabasePortHarness): void {
  describe(`${name} as a sql database port`, () => {
    let port: SqlDatabasePort;
    let ref: ConnectionRef;

    async function ids(
      filter: SqlFilter | null,
      sort: Array<{ column: string; direction: "asc" | "desc" }> = [],
    ) {
      const page = await port.rows(ref, { ...people, filter, sort, limit: 100, offset: 0 });
      const at = page.columns.findIndex((column) => column.name === "id");
      return page.rows.map((row) => Number(row[at]));
    }

    beforeEach(async () => {
      ({ port, ref } = harness());
      await harness().reset();
      setReadOnly(true);
      setDestructiveAllowed(false);
    });

    afterEach(() => {
      setReadOnly(true);
      setDestructiveAllowed(false);
    });

    it("lists the fixture schema and its relations", async () => {
      const schemas = await port.schemas(ref);
      expect(schemas.map((schema) => schema.name)).toContain(SQL_DATABASE_FIXTURE.schema);
      const relations = await port.relations(ref, SQL_DATABASE_FIXTURE.schema);
      expect(relations.map((relation) => [relation.name, relation.kind])).toEqual([
        ["adults", "view"],
        ["notes", "table"],
        ["people", "table"],
        ["pets", "table"],
      ]);
    });

    it("lists relations across every schema that is not the engine's own", async () => {
      const relations = await port.relations(ref, null);
      const fixture = relations.filter(
        (relation) => relation.schema === SQL_DATABASE_FIXTURE.schema,
      );
      expect(fixture.map((relation) => relation.name)).toEqual([
        "adults",
        "notes",
        "people",
        "pets",
      ]);
      const schemas = await port.schemas(ref);
      const system = new Set(
        schemas.filter((schema) => schema.system).map((schema) => schema.name),
      );
      expect(relations.some((relation) => system.has(relation.schema))).toBe(false);
    });

    it("lists the server's databases and roles, marking the current ones", async () => {
      const databases = await port.databases(ref);
      expect(databases.filter((database) => database.current)).toHaveLength(1);
      const roles = await port.roles(ref);
      const current = roles.filter((role) => role.current);
      expect(current).toHaveLength(1);
      expect(current[0]!.canLogin).toBe(true);
    });

    it("describes keys in both directions", async () => {
      const detail = await port.describe(ref, people);
      expect(detail.primaryKey).toEqual(["id"]);
      expect(detail.columns.map((column) => column.name)).toEqual(["id", "name", "age", "data"]);
      expect(detail.columns.find((column) => column.name === "data")?.category).toBe("json");
      expect(detail.referencedBy).toHaveLength(1);
      expect(detail.referencedBy[0]).toMatchObject({
        source: pets,
        columns: ["owner_id"],
        targetColumns: ["id"],
      });
      const graph = await port.graph(ref, SQL_DATABASE_FIXTURE.schema);
      expect(graph.foreignKeys.map((key) => `${key.source.table}->${key.target.table}`)).toEqual([
        "pets->people",
      ]);
    });

    it("pages in primary key order by default", async () => {
      const first = await port.rows(ref, {
        ...people,
        filter: null,
        sort: [],
        limit: 2,
        offset: 0,
      });
      expect(first.rows.map((row) => row[0])).toEqual(["1", "2"]);
      expect(first.hasMore).toBe(true);
      const last = await port.rows(ref, { ...people, filter: null, sort: [], limit: 2, offset: 4 });
      expect(last.rows.map((row) => row[0])).toEqual(["5"]);
      expect(last.hasMore).toBe(false);
    });

    it("sorts, breaking ties by primary key", async () => {
      expect(await ids(null, [{ column: "name", direction: "desc" }])).toEqual([5, 4, 3, 2, 1]);
      expect(
        await ids({ column: "age", op: "eq", value: "29" }, [{ column: "age", direction: "asc" }]),
      ).toEqual([3, 5]);
    });

    it("filters with every operator and nested groups", async () => {
      expect(await ids({ column: "age", op: "eq", value: "29" })).toEqual([3, 5]);
      expect(await ids({ column: "age", op: "neq", value: "29" })).toEqual([1, 4]);
      expect(await ids({ column: "age", op: "gt", value: "36" })).toEqual([4]);
      expect(await ids({ column: "age", op: "gte", value: "36" })).toEqual([1, 4]);
      expect(await ids({ column: "age", op: "lt", value: "36" })).toEqual([3, 5]);
      expect(await ids({ column: "age", op: "lte", value: "36" })).toEqual([1, 3, 5]);
      expect(await ids({ column: "name", op: "like", value: "%d%" })).toEqual([1, 2]);
      expect(await ids({ column: "name", op: "ilike", value: "%d%" })).toEqual([1, 2, 4]);
      expect(await ids({ column: "name", op: "notLike", value: "%d%" })).toEqual([3, 4, 5]);
      expect(await ids({ column: "id", op: "in", value: "1, 4" })).toEqual([1, 4]);
      expect(await ids({ column: "age", op: "isNull" })).toEqual([2]);
      expect(await ids({ column: "data", op: "isNotNull" })).toEqual([1, 3, 4]);
      expect(
        await ids({
          or: [
            { column: "age", op: "gt", value: "50" },
            {
              and: [
                { column: "name", op: "eq", value: "Ada" },
                { column: "age", op: "isNotNull" },
              ],
            },
          ],
        }),
      ).toEqual([1, 4]);
    });

    it("counts what a filter matches", async () => {
      expect(await port.count(ref, { ...people, filter: null })).toEqual({ total: 5, exact: true });
      expect(
        await port.count(ref, { ...people, filter: { column: "age", op: "eq", value: "29" } }),
      ).toEqual({
        total: 2,
        exact: true,
      });
    });

    it("refuses a column the table does not have", async () => {
      await expect(
        port.rows(ref, {
          ...people,
          filter: { column: 'name" OR 1=1 --', op: "eq", value: "x" },
          sort: [],
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(/no column/);
    });

    it("treats values as values, never as sql", async () => {
      expect(await ids({ column: "name", op: "eq", value: "Ada' OR '1'='1" })).toEqual([]);
    });

    it("reads one cell in full by primary key", async () => {
      expect(await port.cell(ref, { ...people, column: "name", key: { id: "4" } })).toBe("Dmitri");
    });

    it("refuses edits in read only mode", async () => {
      await expect(
        port.applyEdits(ref, {
          ...people,
          edits: [
            { kind: "update", key: { id: "1" }, values: { name: { kind: "value", text: "X" } } },
          ],
        }),
      ).rejects.toBeInstanceOf(ReadOnlyModeError);
    });

    it("applies updates and inserts together, and needs the destructive switch to delete", async () => {
      setReadOnly(false);
      const result = await port.applyEdits(ref, {
        ...people,
        edits: [
          { kind: "update", key: { id: "2" }, values: { age: { kind: "value", text: "40" } } },
          {
            kind: "insert",
            values: {
              id: { kind: "value", text: "6" },
              name: { kind: "value", text: "Fay" },
              age: { kind: "null" },
            },
          },
        ],
      });
      expect(result).toEqual({ updated: 1, inserted: 1, deleted: 0 });
      expect(await ids({ column: "age", op: "gte", value: "40" })).toEqual([2, 4]);
      const remove = { ...people, edits: [{ kind: "delete" as const, key: { id: "6" } }] };
      await expect(port.applyEdits(ref, remove)).rejects.toBeInstanceOf(ReadOnlyModeError);
      setDestructiveAllowed(true);
      await expect(port.applyEdits(ref, remove)).resolves.toEqual({
        updated: 0,
        inserted: 0,
        deleted: 1,
      });
    });

    it("rolls back a whole batch when one row is gone", async () => {
      setReadOnly(false);
      await expect(
        port.applyEdits(ref, {
          ...people,
          edits: [
            {
              kind: "update",
              key: { id: "1" },
              values: { name: { kind: "value", text: "Changed" } },
            },
            {
              kind: "update",
              key: { id: "99" },
              values: { name: { kind: "value", text: "Nobody" } },
            },
          ],
        }),
      ).rejects.toThrow();
      expect(await port.cell(ref, { ...people, column: "name", key: { id: "1" } })).toBe("Ada");
    });

    it("refuses to edit a table without a primary key", async () => {
      setReadOnly(false);
      await expect(
        port.applyEdits(ref, {
          ...notes,
          edits: [
            {
              kind: "update",
              key: { body: "first" },
              values: { body: { kind: "value", text: "x" } },
            },
          ],
        }),
      ).rejects.toThrow(/primary key/);
    });

    it("runs the console read only while write mode is off", async () => {
      const read = await port.execute(ref, {
        sql: "select name from faws_fixture.people order by id limit 2",
        rowLimit: 1000,
        timeoutMs: 10_000,
      });
      expect(read.readOnly).toBe(true);
      expect(read.results[0]?.rows).toEqual([["Ada"], ["Brendan"]]);
      await expect(
        port.execute(ref, {
          sql: "insert into faws_fixture.pets values (9, 1, 'Sneaky')",
          rowLimit: 1000,
          timeoutMs: 10_000,
        }),
      ).rejects.toThrow();
      await expect(
        port.execute(ref, {
          sql: "commit; insert into faws_fixture.pets values (9, 1, 'Sneaky')",
          rowLimit: 1000,
          timeoutMs: 10_000,
        }),
      ).rejects.toThrow();
      const count = await port.count(ref, { ...pets, filter: null });
      expect(count.total).toBe(3);
    });

    it("runs a script in one transaction once write mode is on", async () => {
      setReadOnly(false);
      const run = await port.execute(ref, {
        sql: "insert into faws_fixture.pets values (9, 1, 'Pip'); select count(*) from faws_fixture.pets",
        rowLimit: 1000,
        timeoutMs: 10_000,
      });
      expect(run.committed).toBe(true);
      expect(run.results.map((result) => result.command)).toEqual(["INSERT", "SELECT"]);
      expect(run.results[1]?.rows).toEqual([["4"]]);
      await expect(
        port.execute(ref, {
          sql: "delete from faws_fixture.pets where id = 9",
          rowLimit: 1000,
          timeoutMs: 10_000,
        }),
      ).rejects.toBeInstanceOf(ReadOnlyModeError);
    });

    it("caps the rows a console statement returns", async () => {
      const run = await port.execute(ref, {
        sql: "select * from faws_fixture.people",
        rowLimit: 2,
        timeoutMs: 10_000,
      });
      expect(run.results[0]?.rows).toHaveLength(2);
      expect(run.results[0]?.truncated).toBe(true);
    });

    it("exports every matching row", async () => {
      const rows: SqlCell[][] = [];
      for await (const entry of port.exportRows(ref, {
        table: people,
        filter: { column: "age", op: "eq", value: "29" },
        sort: [],
      })) {
        rows.push(entry.row);
      }
      expect(rows.map((row) => row[1])).toEqual(["Cleo", "Eve"]);
    });
  });
}
