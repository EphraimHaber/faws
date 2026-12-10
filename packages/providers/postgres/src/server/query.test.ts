import type { SqlColumn, SqlRelationDetail } from "@faws/kit";
import { describe, expect, it } from "vitest";

import { buildCountQuery, buildEdit, buildRowsQuery, splitList } from "./query.ts";

function column(name: string, extra: Partial<SqlColumn> = {}): SqlColumn {
  return {
    name,
    type: "text",
    category: "text",
    nullable: true,
    default: null,
    generated: false,
    identity: false,
    primaryKeyPosition: null,
    enumValues: null,
    comment: null,
    ...extra,
  };
}

const relation: SqlRelationDetail = {
  schema: "app",
  name: "users",
  kind: "table",
  estimatedRows: 10,
  sizeBytes: 0,
  canSelect: true,
  comment: null,
  columns: [
    column("id", { type: "integer", category: "number", nullable: false, primaryKeyPosition: 1 }),
    column("name"),
    column("avatar", { type: "bytea", category: "binary" }),
    column("full", { generated: true }),
  ],
  primaryKey: ["id"],
  foreignKeys: [],
  referencedBy: [],
  indexes: [],
  constraints: [],
  viewDefinition: null,
};

describe("buildRowsQuery", () => {
  it("quotes identifiers, parameterises values and orders by the key", () => {
    const query = buildRowsQuery(relation, {
      filter: {
        and: [
          { column: "name", op: "ilike", value: "%a%" },
          {
            or: [
              { column: "id", op: "in", value: "1, 2" },
              { column: "name", op: "isNull" },
            ],
          },
        ],
      },
      sort: [{ column: "name", direction: "desc" }],
      limit: 50,
      offset: 100,
    });
    expect(query.text).toBe(
      'SELECT "id", left("name"::text, 8193) AS "name", substring("avatar" from 1 for 4097) AS "avatar", left("full"::text, 8193) AS "full" FROM "app"."users" WHERE ("name"::text ILIKE $1 AND ("id" IN ($2, $3) OR "name" IS NULL)) ORDER BY "name" DESC, "id" ASC LIMIT $4 OFFSET $5',
    );
    expect(query.values).toEqual(["%a%", "1", "2", 51, 100]);
  });

  it("refuses a column that is not on the table", () => {
    expect(() =>
      buildRowsQuery(relation, {
        filter: { column: 'id" = 1 OR "1', op: "eq", value: "1" },
        sort: [],
        limit: 1,
        offset: 0,
      }),
    ).toThrow(/no column/);
  });

  it("matches nothing for an empty in list", () => {
    expect(buildCountQuery(relation, { column: "id", op: "in", value: " , " }).text).toContain(
      "WHERE false",
    );
  });
});

describe("splitList", () => {
  it("keeps escaped commas", () => {
    expect(splitList("a, b\\,c ,,d")).toEqual(["a", "b,c", "d"]);
  });
});

describe("buildEdit", () => {
  it("updates one row by its key", () => {
    expect(
      buildEdit(relation, {
        kind: "update",
        key: { id: "7" },
        values: { name: { kind: "value", text: "x" }, avatar: { kind: "null" } },
      }),
    ).toEqual({
      text: 'UPDATE "app"."users" SET "name" = $1, "avatar" = NULL WHERE "id" = $2',
      values: ["x", "7"],
    });
  });

  it("inserts defaults when nothing is given", () => {
    expect(buildEdit(relation, { kind: "insert", values: { id: { kind: "default" } } }).text).toBe(
      'INSERT INTO "app"."users" DEFAULT VALUES',
    );
  });

  it("refuses a key that is not the primary key", () => {
    expect(() => buildEdit(relation, { kind: "delete", key: { name: "x" } })).toThrow(
      /named by id/,
    );
  });

  it("refuses to set a generated column", () => {
    expect(() =>
      buildEdit(relation, {
        kind: "update",
        key: { id: "1" },
        values: { full: { kind: "value", text: "x" } },
      }),
    ).toThrow(/generated/);
  });
});
