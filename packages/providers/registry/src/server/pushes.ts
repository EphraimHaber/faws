/**
 * Pushes, running in the background and reported on by polling.
 */
import type { ImagePush, ImagePushValues } from "@faws/contracts";
import { DomainError, type ErrorCause } from "@faws/kit";
import { assertDestructive, assertMutable } from "@faws/kit/guard";
import { createLogger } from "@faws/kit/server";

import { discardAllArchives, discardArchive, findArchive } from "./archives.ts";
import { RegistryClient } from "./client.ts";
import { ImageArchiveError, RegistryConnectionNotFoundError, TagExistsError } from "./errors.ts";
import type { ImageBlob, LoadedImage } from "./image.ts";
import { registryConnections, registryPasswords } from "./stores.ts";

const log = createLogger("registry-push");

/** Layers sent at once, as `docker push` does by default for a similar count. */
const PARALLEL = 3;
const KEEP_FINISHED = 200;
/** Images pushed at once; the rest of a folder waits its turn. */
const RUNNING = 2;

interface BlobProgress {
  /** 0 to 1 over compressing and sending together. */
  fraction: number;
  sent: number;
  done: boolean;
  existed: boolean;
}

interface Job {
  view: Omit<ImagePush, "progress" | "sentBytes" | "blobs" | "blobsDone" | "blobsExisting">;
  readonly image: LoadedImage;
  readonly blobs: Map<ImageBlob, BlobProgress>;
  readonly controller: AbortController;
}

const jobs = new Map<string, Job>();

function viewOf(job: Job): ImagePush {
  let total = 0;
  let reached = 0;
  let sentBytes = 0;
  let blobsDone = 0;
  let blobsExisting = 0;
  for (const [blob, state] of job.blobs) {
    total += blob.size;
    reached += blob.size * state.fraction;
    sentBytes += state.sent;
    if (state.done) blobsDone += 1;
    if (state.existed) blobsExisting += 1;
  }
  return {
    ...job.view,
    progress: job.view.status === "done" ? 1 : total === 0 ? 0 : reached / total,
    sentBytes,
    blobs: job.blobs.size,
    blobsDone,
    blobsExisting,
  };
}

export function listPushes(): ImagePush[] {
  return [...jobs.values()].map(viewOf).toReversed();
}

/**
 * Starts a push, once the registry has accepted the sign in and the tag is
 * free to take, so the refusals a person can act on arrive as the answer.
 */
export async function startPush(input: ImagePushValues): Promise<ImagePush> {
  assertMutable("registry:push");
  if (input.overwrite) assertDestructive("registry:replace-tag");

  const archive = findArchive(input.archive);
  const image = archive.images.get(input.image);
  if (!image) throw new ImageArchiveError("That image is not in the archive.");
  const connection = await registryConnections().get(input.connection);
  if (!connection) throw new RegistryConnectionNotFoundError();
  const password = await registryPasswords().read(connection.id);

  const target = `${connection.host}/${input.repository}:${input.tag}`;
  const controller = new AbortController();
  const client = new RegistryClient(
    { connection, password },
    { repository: input.repository, actions: "pull,push" },
    controller.signal,
  );
  if ((await client.tagDigest(input.repository, input.tag)) !== null && !input.overwrite) {
    throw new TagExistsError(target);
  }

  const job: Job = {
    view: {
      id: crypto.randomUUID(),
      archive: input.archive,
      image: input.image,
      connection: connection.id,
      target,
      status: "queued",
      digest: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    },
    image,
    blobs: new Map(
      image.blobs.map((blob) => [blob, { fraction: 0, sent: 0, done: false, existed: false }]),
    ),
    controller,
  };
  jobs.set(job.view.id, job);
  forgetOldest();

  void inTurn(controller.signal, () => {
    job.view = { ...job.view, status: "running" };
    return run(job, client, input);
  }).then(
    (digest) => {
      finish(job, { status: "done", digest });
      log.info({ target, digest }, "image pushed");
    },
    (err: unknown) => {
      if (controller.signal.aborted) return finish(job, { status: "cancelled" });
      // Stops the layers still on their way.
      controller.abort();
      finish(job, { status: "failed", error: causeOf(err) });
      log.warn({ err, target }, "image push failed");
    },
  );
  return viewOf(job);
}

let running = 0;
const waiting: Array<() => void> = [];

async function inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (running >= RUNNING) {
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal.reason as Error);
      };
      waiting.push(start);
      signal.addEventListener("abort", stop, { once: true });
    });
  } else {
    running += 1;
  }
  // A turn handed over by a finished push keeps its place in the count.
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

async function run(job: Job, client: RegistryClient, input: ImagePushValues): Promise<string> {
  const { signal } = job.controller;
  const queue = [...job.blobs];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [blob, state] = next;
        // Compressing is counted as half of a layer that needs it.
        const share = blob.compresses ? 0.5 : 0;
        const ready = await orAbort(
          blob.ready((fraction) => (state.fraction = fraction * share)),
          signal,
        );
        const { existed } = await client.pushBlob(input.repository, ready, (sent) => {
          state.sent = sent;
          state.fraction = share + (1 - share) * (sent / Math.max(1, ready.slice.size));
        });
        Object.assign(state, { fraction: 1, done: true, existed });
      }
    }),
  );

  const manifests = await orAbort(job.image.manifests(), signal);
  const root = manifests.at(-1);
  if (!root) throw new ImageArchiveError("The archive holds no manifest for this image.");
  for (const manifest of manifests.slice(0, -1)) {
    await client.putManifest(input.repository, manifest.digest, manifest);
  }
  // Someone else may have taken the tag while the layers went up.
  if (!input.overwrite) {
    const current = await client.tagDigest(input.repository, input.tag);
    if (current !== null && current !== root.digest) throw new TagExistsError(job.view.target);
  }
  signal.throwIfAborted();
  await client.putManifest(input.repository, input.tag, root);
  return root.digest;
}

/** Stops waiting on abort; the work itself is shared with other pushes and carries on. */
function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function finish(job: Job, patch: Partial<Job["view"]>): void {
  job.view = { ...job.view, ...patch, finishedAt: new Date().toISOString() };
}

function causeOf(err: unknown): ErrorCause {
  if (err instanceof DomainError) return err.toCause();
  return { kind: "Error", message: err instanceof Error ? err.message : String(err) };
}

function forgetOldest(): void {
  for (const [id, job] of jobs) {
    if (jobs.size <= KEEP_FINISHED) return;
    if (job.view.finishedAt !== null) jobs.delete(id);
  }
}

export function cancelPush(id: string): void {
  jobs.get(id)?.controller.abort();
}

/** Removes an archive with whatever was being pushed from it. */
export async function discardWithPushes(archive: string): Promise<void> {
  for (const [id, job] of jobs) {
    if (job.view.archive !== archive) continue;
    job.controller.abort();
    jobs.delete(id);
  }
  await discardArchive(archive);
}

export async function closeRegistryPushes(): Promise<void> {
  for (const job of jobs.values()) job.controller.abort();
  jobs.clear();
  await discardAllArchives();
}
