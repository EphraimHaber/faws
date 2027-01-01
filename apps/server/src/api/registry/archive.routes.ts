/**
 * Image archives and packages dropped to be pushed. The body is streamed to
 * disk, and the answer is the images or packages found in it.
 *
 * This only fills faws's own folder, so read-only mode does not apply; the
 * push that follows is what the write switch guards.
 */
import type { Readable } from "node:stream";

import { assertProviderEnabled } from "@faws/kit/server";
import { receiveArchive, receivePackages } from "@faws/provider-registry/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { toTrpcError } from "../../trpc/index.ts";

const archiveQuery = z.object({ name: z.string().min(1).max(1024) });

export async function registryArchiveRoutes(server: FastifyInstance): Promise<void> {
  // Its own plugin scope, so this parser does not collide with the storage
  // routes' one: the body is handed through as the raw request stream.
  server.addContentTypeParser("application/octet-stream", (_request, payload, done) =>
    done(null, payload),
  );

  for (const [path, receive] of [
    ["/api/registry/archive", receiveArchive],
    ["/api/registry/packages", receivePackages],
  ] as const) {
    // An image is gigabytes, and nothing here holds it in memory.
    server.post(path, async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = archiveQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "BadRequest", message: parsed.error.message });
      }
      const body = request.body as Readable;
      try {
        assertProviderEnabled("registry");
        return await reply.send(await receive(body, parsed.data.name));
      } catch (err) {
        body.resume();
        const mapped = toTrpcError(err);
        const status =
          mapped.code === "INTERNAL_SERVER_ERROR" ? 500 : mapped.code === "NOT_FOUND" ? 404 : 400;
        if (status === 500) request.log.error({ err }, "could not read a dropped file");
        return reply.status(status).send({ error: mapped.code, message: mapped.message });
      }
    });
  }
}
