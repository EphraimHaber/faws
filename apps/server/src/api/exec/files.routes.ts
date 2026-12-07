/**
 * Files dropped onto a terminal, copied to the machine it is connected to.
 *
 * One request per file, its bytes streamed straight into an SFTP write on the
 * session's own connection: nothing is buffered here, and a folder is the
 * renderer's walk sent as its files' relative paths.
 */
import type { Readable } from "node:stream";

import { assertDestructive, assertMutable } from "@faws/kit/guard";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { createLogger } from "../../shared/logger.ts";
import { toTrpcError } from "../../trpc/index.ts";
import { remotePath } from "./ssh/remoteFiles.ts";
import { sessionFiles } from "./session.registry.ts";

const log = createLogger("exec-files");

const uploadQuery = z.object({
  session: z.string().min(1).max(200),
  /** The folder on the machine, as typed: absolute, `~`, `~/sub`, or relative to the home. */
  dest: z
    .string()
    .max(4096)
    .refine((value) => !value.includes("\0")),
  /** The file's path from what was dropped, forward slashes, its own name last. */
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !value.includes("\0")),
  overwrite: z.enum(["0", "1"]).default("0"),
});

function statusOf(code: string): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "CONFLICT":
      return 409;
    default:
      return 400;
  }
}

export async function execFilesRoutes(server: FastifyInstance): Promise<void> {
  // Its own plugin scope, so this parser does not collide with the storage
  // routes' one: the body is handed through as the raw request stream.
  server.addContentTypeParser("application/octet-stream", (_request, payload, done) =>
    done(null, payload),
  );

  /** POST rather than PUT, for the same origin-policy reason as the storage upload. */
  server.post("/api/exec/upload", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = uploadQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "BadRequest", message: parsed.error.message });
    }
    const { session, dest, path, overwrite } = parsed.data;
    const body = request.body as Readable;

    try {
      // Writing onto a machine is a write; replacing a file there is the
      // second switch, as overwriting an object is.
      if (overwrite === "1") assertDestructive("ssh:overwrite");
      else assertMutable("ssh:upload");

      const open = await sessionFiles(session);
      if (!open) {
        body.resume();
        return reply.status(404).send({
          error: "NOT_FOUND",
          message: "That terminal is not an open SSH connection.",
        });
      }
      const target = remotePath(await open.files.home(), dest, path);
      await open.files.put(target, body, { overwrite: overwrite === "1" });
      log.info({ host: open.target, path: target }, "file copied to ssh host");
      return reply.send({ path: target });
    } catch (err) {
      body.resume();
      const mapped = toTrpcError(err);
      return reply
        .status(statusOf(mapped.code))
        .send({ error: mapped.code, message: mapped.message });
    }
  });
}
