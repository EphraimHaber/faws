/**
 * Files dropped onto a terminal, copied to the machine it is connected to.
 *
 * One request per file, its bytes streamed straight into an SFTP write on the
 * session's own connection: nothing is buffered here, and a folder is the
 * renderer's walk sent as its files' relative paths.
 *
 * How it goes is written into the terminal (see dropReport). The reply says
 * whether that happened, so the client speaks up only when nobody else did.
 */
import type { Readable } from "node:stream";

import { assertDestructive, assertMutable } from "@faws/kit/guard";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { createLogger } from "../../shared/logger.ts";
import { toTrpcError } from "../../trpc/index.ts";
import { DropReport } from "./dropReport.ts";
import { remoteFolder, remotePath } from "./ssh/remoteFiles.ts";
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
  /** The same for every file of one drop, with how many of them there are. */
  drop: z.string().min(1).max(200),
  files: z.coerce.number().int().positive(),
  /** What was dropped, when it was one thing; a folder ends in a slash. */
  name: z.string().max(4096).default(""),
});

/**
 * How long a drop may go without a file before it is taken to have stopped. The
 * renderer sends the next one at once, and a cancel or a closed window that
 * falls between two small files has no request open to show it.
 */
const QUIET_MS = 3000;

interface OpenDrop {
  readonly report: DropReport;
  inFlight: number;
  quiet: NodeJS.Timeout | undefined;
}

/** Drops that have files still to come, by session and drop. */
const drops = new Map<string, OpenDrop>();

/** One of a drop's files is through: ends the drop, or waits for the next. */
function settle(key: string, drop: OpenDrop): void {
  drop.inFlight -= 1;
  if (drop.report.done) drops.delete(key);
  else if (drop.inFlight === 0) {
    drop.quiet = setTimeout(() => {
      drop.report.cutOff();
      drops.delete(key);
    }, QUIET_MS);
    drop.quiet.unref();
  }
}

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
    const { session, dest, path, overwrite, drop, files, name } = parsed.data;
    const body = request.body as Readable;
    const key = `${session} ${drop}`;
    let current: OpenDrop | undefined;
    let target = path;
    /** The client cancelled or went away, so nothing more of this drop is coming. */
    const gone = () => request.raw.socket.destroyed;

    try {
      const open = await sessionFiles(session);
      if (!open) {
        body.resume();
        return reply.status(409).send({
          error: "CONFLICT",
          message: "the session has ended",
          printed: false,
        });
      }
      const home = await open.files.home();
      target = remotePath(home, dest, path);
      current = drops.get(key);
      if (!current) {
        const folder = name.endsWith("/");
        const only = name.replace(/\/$/, "");
        const report = new DropReport(
          {
            name: only || null,
            folder,
            files,
            target: only ? remotePath(home, dest, only) : remoteFolder(home, dest),
          },
          open.print,
        );
        current = { report, inFlight: 0, quiet: undefined };
        drops.set(key, current);
      }
      current.inFlight += 1;
      clearTimeout(current.quiet);

      // Writing onto a machine is a write; replacing a file there is the
      // second switch, as overwriting an object is.
      if (overwrite === "1") assertDestructive("ssh:overwrite");
      else assertMutable("ssh:upload");

      await open.files.put(target, body, { overwrite: overwrite === "1" });
      current.report.succeed();
      // All of a small file can be here before its drop is cancelled.
      if (gone()) current.report.cutOff();
      log.info({ host: open.target, path: target }, "file copied to ssh host");
      return await reply.send({ path: target });
    } catch (err) {
      const mapped = toTrpcError(err);
      if (gone()) {
        current?.report.cutOff();
        return reply;
      }
      body.resume();
      current?.report.fail(
        mapped.message.includes(target) ? mapped.message : `${target}: ${mapped.message}`,
      );
      return reply
        .status(statusOf(mapped.code))
        .send({ error: mapped.code, message: mapped.message, printed: current !== undefined });
    } finally {
      if (current) settle(key, current);
    }
  });
}
