import { EndpointTrustError } from "@faws/contracts";
import { DomainError } from "@faws/kit";
import { trustReason } from "@faws/shared";

export class PostgresConnectionNotFoundError extends DomainError {
  readonly kind = "PostgresConnectionNotFoundError";
  readonly status = "NOT_FOUND";
  readonly id: string;

  constructor(id: string) {
    super("That PostgreSQL connection is no longer saved.");
    this.name = "PostgresConnectionNotFoundError";
    this.id = id;
  }

  protected override details() {
    return { id: this.id };
  }
}

/** the server could not be reached, or refused to let us in. */
export class PostgresConnectError extends DomainError {
  readonly kind = "PostgresConnectError";
  readonly status = "PRECONDITION_FAILED";
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = "PostgresConnectError";
    this.code = code;
  }

  protected override details() {
    return { code: this.code };
  }
}

/** a client tool such as pg_dump is not installed where faws can find it. */
export class PostgresToolMissingError extends DomainError {
  readonly kind = "PostgresToolMissingError";
  readonly status = "PRECONDITION_FAILED";
  readonly tool: string;

  constructor(tool: string, problem: string | null) {
    super(problem ?? `${tool} was not found on this machine.`);
    this.name = "PostgresToolMissingError";
    this.tool = tool;
  }

  protected override details() {
    return { tool: this.tool };
  }
}

/** pg_dump ran and failed; the message is what it printed. */
export class PostgresBackupError extends DomainError {
  readonly kind = "PostgresBackupError";
  readonly status = "PRECONDITION_FAILED";

  constructor(message: string) {
    super(message);
    this.name = "PostgresBackupError";
  }
}

/** postgres refused a statement; carries what psql would show beside it. */
export class PostgresQueryError extends DomainError {
  readonly kind = "PostgresQueryError";
  readonly status = "BAD_REQUEST";
  readonly code: string | null;
  /** 1 based character offset into the submitted text, when postgres gave one. */
  readonly position: number | null;
  readonly detail: string | null;
  readonly hint: string | null;
  /** which statement of a script failed, 0 based. */
  readonly statementIndex: number | null;

  constructor(
    message: string,
    facts: {
      code?: string | null;
      position?: number | null;
      detail?: string | null;
      hint?: string | null;
      statementIndex?: number | null;
    } = {},
  ) {
    super(message);
    this.name = "PostgresQueryError";
    this.code = facts.code ?? null;
    this.position = facts.position ?? null;
    this.detail = facts.detail ?? null;
    this.hint = facts.hint ?? null;
    this.statementIndex = facts.statementIndex ?? null;
  }

  protected override details() {
    return {
      code: this.code,
      position: this.position,
      detail: this.detail,
      hint: this.hint,
      statementIndex: this.statementIndex,
    };
  }
}

/** a request named a table, column or row the database does not have, or cannot edit. */
export class PostgresRequestError extends DomainError {
  readonly kind = "PostgresRequestError";
  readonly status = "BAD_REQUEST";

  constructor(message: string) {
    super(message);
    this.name = "PostgresRequestError";
  }
}

/** an edit found its row changed or gone, so the whole batch was rolled back. */
export class PostgresRowChangedError extends DomainError {
  readonly kind = "PostgresRowChangedError";
  readonly status = "CONFLICT";

  constructor(message: string) {
    super(message);
    this.name = "PostgresRowChangedError";
  }
}

/** sqlstate classes that mean the session never got going. */
const CONNECT_CLASSES = ["08", "28", "3D", "53", "57P03"];

/** turns anything `pg` throws into the error the renderer can explain. */
export function classifyPgError(
  err: unknown,
  endpoint: string,
  statementOffset = 0,
  statementIndex: number | null = null,
): Error {
  if (err instanceof DomainError) return err;
  const trust = trustReason(err);
  if (trust) return new EndpointTrustError(endpoint, trust);
  const e = err as {
    code?: string;
    message?: string;
    position?: string;
    detail?: string;
    hint?: string;
    severity?: string;
  };
  const message = e.message ?? String(err);
  const code = typeof e.code === "string" ? e.code : null;
  if (code && !e.severity) {
    // node socket errors carry a code but no severity
    return new PostgresConnectError(`${endpoint} could not be reached: ${message}`, code);
  }
  if (code && CONNECT_CLASSES.some((prefix) => code.startsWith(prefix))) {
    return new PostgresConnectError(message, code);
  }
  if (e.severity) {
    const position = e.position ? Number(e.position) + statementOffset : null;
    return new PostgresQueryError(message, {
      code,
      position,
      detail: e.detail ?? null,
      hint: e.hint ?? null,
      statementIndex,
    });
  }
  if (/timeout|terminated|ssl/i.test(message)) return new PostgresConnectError(message, code);
  return err instanceof Error ? err : new Error(message);
}
