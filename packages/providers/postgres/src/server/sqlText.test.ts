import { describe, expect, it } from "vitest";

import { quoteIdent, splitStatements, statementEffect } from "./sqlText.ts";

const effect = (sql: string) => statementEffect(splitStatements(sql)[0]!.keywords);

describe("quoteIdent", () => {
  it("doubles embedded quotes", () => {
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
  });
});

describe("splitStatements", () => {
  it("splits on semicolons outside strings, comments and dollar quotes", () => {
    const sql = `select ';' as a; -- ; not here
      select $fn$ ; $fn$ /* ; /* nested ; */ */ ; select "a;b" from t;`;
    expect(splitStatements(sql).map((s) => s.keywords[0])).toEqual(["SELECT", "SELECT", "SELECT"]);
  });

  it("reports where each statement starts", () => {
    const sql = "select 1;\n  select 2";
    const [, second] = splitStatements(sql);
    expect(sql.slice(second!.offset)).toBe("select 2");
  });

  it("drops statements that are only comments", () => {
    expect(splitStatements("-- nothing\n; /* still nothing */")).toEqual([]);
  });

  it("reads escape strings", () => {
    expect(splitStatements("select E'it\\'s;'; select 2")).toHaveLength(2);
  });

  it("ignores keywords inside strings", () => {
    expect(splitStatements("select 'drop table x'")[0]!.keywords).toEqual(["SELECT"]);
  });
});

describe("statementEffect", () => {
  it.each([
    ["select 1", "read"],
    ["with x as (select 1) select * from x", "read"],
    ["explain select 1", "read"],
    ["show search_path", "read"],
    ["insert into t values (1)", "write"],
    ["update t set a = 1 where id = 2", "write"],
    ["update t set a = 1", "destructive"],
    ["delete from t where id = 1", "destructive"],
    ["with gone as (delete from t returning *) select * from gone", "destructive"],
    ["drop table t", "destructive"],
    ["truncate t", "destructive"],
    ["alter table t drop column a", "destructive"],
    ["alter table t add column a int", "write"],
    ["select * into copy_of_t from t", "write"],
    ["begin", "transaction"],
    ["commit", "transaction"],
    ["rollback", "transaction"],
    ["rollback to savepoint a", "write"],
  ])("%s is %s", (sql, expected) => {
    expect(effect(sql)).toBe(expected);
  });
});
