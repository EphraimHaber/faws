/**
 * a table's matching rows as a download, streamed from a server side cursor so
 * an export never holds the whole result in memory.
 */
import { Readable } from "node:stream";

import {
  connectionRefSchema,
  SQL_BACKUP_FORMATS,
  sqlFilterSchema,
  sqlSortSchema,
  type SqlCell,
} from "@faws/kit";
import { assertProviderEnabled, sqlDatabaseFor } from "@faws/kit/server";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { toTrpcError } from "../../trpc/index.ts";

const exportQuery = z.object({
  provider: connectionRefSchema.shape.provider,
  connection: connectionRefSchema.shape.id,
  schema: z.string().min(1).max(256),
  table: z.string().min(1).max(256),
  format: z.enum(["csv", "json"]).default("csv"),
  /** json, so a nested filter survives the query string. */
  filter: z.string().max(200_000).optional(),
  sort: z.string().max(10_000).optional(),
});

const backupQuery = z.object({
  provider: connectionRefSchema.shape.provider,
  connection: connectionRefSchema.shape.id,
  format: z.enum(SQL_BACKUP_FORMATS).default("plain"),
});

function csvField(value: SqlCell): string {
  if (value === null) return "";
  return /[",\r\n]/.test(value) || value.trim() !== value
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

function safeName(name: string): string {
  return name.replaceAll(/[^A-Za-z0-9._-]/g, "_");
}

function statusOf(code: string): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "PRECONDITION_FAILED":
      return 412;
    case "INTERNAL_SERVER_ERROR":
      return 500;
    default:
      return 400;
  }
}

export async function sqlExportRoutes(server: FastifyInstance): Promise<void> {
  server.get("/api/sql/export", async (request, reply) => {
    const parsed = exportQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "BadRequest", message: parsed.error.message });
    }
    const query = parsed.data;
    let filter = null;
    let sort: z.infer<typeof sqlSortSchema>[] = [];
    try {
      filter = query.filter ? sqlFilterSchema.parse(JSON.parse(query.filter)) : null;
      sort = query.sort ? z.array(sqlSortSchema).max(16).parse(JSON.parse(query.sort)) : [];
    } catch {
      return reply.status(400).send({ error: "BadRequest", message: "Unreadable filter or sort." });
    }

    const ref = { provider: query.provider, id: query.connection };
    let rows: AsyncIterator<{ columns: string[]; row: SqlCell[] }>;
    let first: IteratorResult<{ columns: string[]; row: SqlCell[] }>;
    try {
      assertProviderEnabled(ref.provider);
      const iterable = sqlDatabaseFor(ref).exportRows(ref, {
        table: { schema: query.schema, table: query.table },
        filter,
        sort,
      });
      rows = iterable[Symbol.asyncIterator]();
      // the first row is read before any header is sent, so a refused query still gets a status
      first = await rows.next();
    } catch (err) {
      const error = toTrpcError(err);
      return reply.status(statusOf(error.code)).send({ error: error.code, message: error.message });
    }

    const csv = query.format === "csv";
    async function* body(): AsyncGenerator<string> {
      let current = first;
      let index = 0;
      if (csv && !current.done) yield `${current.value.columns.map(csvField).join(",")}\r\n`;
      if (!csv) yield "[";
      while (!current.done) {
        const { columns, row } = current.value;
        if (csv) yield `${row.map(csvField).join(",")}\r\n`;
        else {
          const object = Object.fromEntries(columns.map((column, i) => [column, row[i] ?? null]));
          yield `${index > 0 ? "," : ""}\n${JSON.stringify(object)}`;
        }
        index += 1;
        current = await rows.next();
      }
      if (!csv) yield "\n]\n";
    }

    const name = `${safeName(query.schema)}.${safeName(query.table)}.${query.format}`;
    return reply
      .header("content-type", csv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8")
      .header("content-disposition", `attachment; filename="${name}"`)
      .header("x-content-type-options", "nosniff")
      .send(Readable.from(body()));
  });
  // a dump only reads, so it needs no write switch, like a table export
  server.get("/api/sql/backup", async (request, reply) => {
    const parsed = backupQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "BadRequest", message: parsed.error.message });
    }
    const ref = { provider: parsed.data.provider, id: parsed.data.connection };
    const abort = new AbortController();
    reply.raw.once("close", () => abort.abort());
    try {
      assertProviderEnabled(ref.provider);
      const port = sqlDatabaseFor(ref);
      if (!port.backup) {
        return reply
          .status(404)
          .send({ error: "NOT_FOUND", message: "This database offers no backup." });
      }
      const backup = await port.backup(ref, { format: parsed.data.format, signal: abort.signal });
      return reply
        .header("content-type", backup.contentType)
        .header("content-disposition", `attachment; filename="${backup.fileName}"`)
        .header("x-content-type-options", "nosniff")
        .send(backup.stream);
    } catch (err) {
      const error = toTrpcError(err);
      return reply.status(statusOf(error.code)).send({ error: error.code, message: error.message });
    }
  });
}
