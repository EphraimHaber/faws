/**
 * the sql database capability over trpc. every procedure takes a
 * `ConnectionRef` and is answered by the port its provider registered.
 */
import {
  connectionRefSchema,
  sqlCellRequestSchema,
  sqlCountRequestSchema,
  sqlEditBatchSchema,
  sqlExecuteRequestSchema,
  sqlRowsRequestSchema,
  sqlTableRefSchema,
} from "@faws/kit";
import { sqlDatabaseFor } from "@faws/kit/server";
import { z } from "zod";

import { guard, router } from "../../trpc/index.ts";
import { sqlProcedure } from "../../trpc/providers.ts";

const onConnection = z.object({ ref: connectionRefSchema });
const onSchema = onConnection.extend({ schema: z.string().min(1).max(256) });

export const sqlRouter = router({
  ping: sqlProcedure
    .input(onConnection)
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).ping(input.ref))),

  databases: sqlProcedure
    .input(onConnection)
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).databases(input.ref))),

  roles: sqlProcedure
    .input(onConnection)
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).roles(input.ref))),

  /** whether the provider can dump a database, so the renderer can offer it. */
  features: sqlProcedure
    .input(onConnection)
    .query(({ input }) =>
      guard(async () => ({ backup: sqlDatabaseFor(input.ref).backup !== undefined })),
    ),

  schemas: sqlProcedure
    .input(onConnection)
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).schemas(input.ref))),

  relations: sqlProcedure
    .input(onConnection.extend({ schema: z.string().min(1).max(256).nullable() }))
    .query(({ input }) =>
      guard(() => sqlDatabaseFor(input.ref).relations(input.ref, input.schema)),
    ),

  describe: sqlProcedure
    .input(onConnection.extend({ table: sqlTableRefSchema }))
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).describe(input.ref, input.table))),

  graph: sqlProcedure
    .input(onSchema)
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).graph(input.ref, input.schema))),

  rows: sqlProcedure
    .input(onConnection.extend({ request: sqlRowsRequestSchema }))
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).rows(input.ref, input.request))),

  count: sqlProcedure
    .input(onConnection.extend({ request: sqlCountRequestSchema }))
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).count(input.ref, input.request))),

  cell: sqlProcedure
    .input(onConnection.extend({ request: sqlCellRequestSchema }))
    .query(({ input }) => guard(() => sqlDatabaseFor(input.ref).cell(input.ref, input.request))),

  /** deletes in the batch additionally need the destructive switch; the port checks that. */
  applyEdits: sqlProcedure
    .meta({ effect: "write", operation: "sql:applyEdits" })
    .input(onConnection.extend({ batch: sqlEditBatchSchema }))
    .mutation(({ input }) =>
      guard(() => sqlDatabaseFor(input.ref).applyEdits(input.ref, input.batch)),
    ),

  /**
   * declared `read` because with write mode off it runs in a read only
   * transaction; the port raises the switches it needs when write mode is on.
   */
  execute: sqlProcedure
    .meta({ effect: "read", operation: "sql:execute" })
    .input(onConnection.extend({ request: sqlExecuteRequestSchema }))
    .mutation(({ input }) =>
      guard(() => sqlDatabaseFor(input.ref).execute(input.ref, input.request)),
    ),
});
