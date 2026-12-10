/**
 * reading sql text without a parser: quoting identifiers, splitting a script
 * into statements, and telling what each statement does from its keywords.
 *
 * the keyword check is advisory. the guarantee in read only mode is the read
 * only transaction postgres enforces; the check only decides which write
 * switch a statement needs when writes are allowed.
 */

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export function qualified(schema: string, table: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(table)}`;
}

export interface SqlStatementText {
  readonly text: string;
  /** offset of `text` within the whole script, for mapping error positions back. */
  readonly offset: number;
  /** upper cased bare words outside strings, comments and quoted identifiers. */
  readonly keywords: ReadonlyArray<string>;
}

/**
 * splits on semicolons outside strings, quoted identifiers, dollar quotes and
 * comments. statements holding only comments are dropped.
 */
export function splitStatements(sql: string): SqlStatementText[] {
  const statements: SqlStatementText[] = [];
  let start = 0;
  let keywords: string[] = [];
  let i = 0;

  const push = (end: number) => {
    const raw = sql.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    if (keywords.length > 0) statements.push({ text: raw.trim(), offset: start + lead, keywords });
    keywords = [];
  };

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (ch === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      // postgres block comments nest
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const escapes =
        ch === "'" && i > 0 && /[eE]/.test(sql[i - 1]!) && !/\w/.test(sql[i - 2] ?? "");
      i += 1;
      while (i < sql.length) {
        if (escapes && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === ch) {
          if (sql[i + 1] === ch) {
            i += 2;
            continue;
          }
          break;
        }
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "$") {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? "")) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        i = close === -1 ? sql.length : close + tag[0].length;
        continue;
      }
    }
    if (ch === ";") {
      push(i);
      start = i + 1;
      i += 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))![0];
      keywords.push(word.toUpperCase());
      i += word.length;
      continue;
    }
    i += 1;
  }
  push(sql.length);
  return statements;
}

export type StatementEffect = "read" | "write" | "destructive" | "transaction";

const READ_LEADS = new Set(["SELECT", "WITH", "SHOW", "TABLE", "VALUES", "EXPLAIN", "FETCH"]);
const DESTROYING = new Set(["DROP", "TRUNCATE", "DELETE", "REVOKE"]);
const TRANSACTION_LEADS = new Set(["BEGIN", "START", "COMMIT", "END", "ABORT"]);
// `select ... into` creates a table; `for update` takes row locks
const WRITING_IN_A_READ = new Set(["INSERT", "UPDATE", "MERGE", "INTO", "FOR"]);

/** what a statement needs from the write switches, judged from its keywords. */
export function statementEffect(keywords: ReadonlyArray<string>): StatementEffect {
  const lead = keywords[0] ?? "";
  if (TRANSACTION_LEADS.has(lead)) return "transaction";
  if (lead === "ROLLBACK" && keywords[1] !== "TO") return "transaction";
  if (lead === "PREPARE" && keywords[1] === "TRANSACTION") return "transaction";
  if (keywords.some((word) => DESTROYING.has(word))) return "destructive";
  if ((lead === "UPDATE" || lead === "MERGE") && !keywords.includes("WHERE")) {
    return "destructive";
  }
  if (lead === "EXPLAIN" && !keywords.includes("ANALYZE") && !keywords.includes("ANALYSE")) {
    return "read";
  }
  if (READ_LEADS.has(lead) && lead !== "EXPLAIN") {
    return keywords.some((word) => WRITING_IN_A_READ.has(word)) ? "write" : "read";
  }
  return "write";
}
