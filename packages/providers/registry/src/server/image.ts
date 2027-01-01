/**
 * What is inside an image archive, and how each image in it is sent.
 *
 * Two layouts are read, and a `docker save` from Docker 25 on holds both:
 *
 * - **OCI** (`index.json`): the manifests a registry stores are in the archive,
 *   so they are sent byte for byte and the image keeps its digest.
 * - **Docker** (`manifest.json`): only a config and a list of layer tars, which
 *   are compressed here and described by a manifest written for them.
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createZstdDecompress } from "node:zlib";

import type { ArchiveImage } from "@faws/contracts";
import { z } from "zod";

import { ImageArchiveError } from "./errors.ts";
import { parseJson, readBytes, readSlice, type FileSlice, type TarFile } from "./tar.ts";

const DOCKER_MANIFEST = "application/vnd.docker.distribution.manifest.v2+json";
const DOCKER_LIST = "application/vnd.docker.distribution.manifest.list.v2+json";
const DOCKER_CONFIG = "application/vnd.docker.container.image.v1+json";
const DOCKER_LAYER = "application/vnd.docker.image.rootfs.diff.tar.gzip";
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const OCI_INDEX = "application/vnd.oci.image.index.v1+json";

export const MANIFEST_TYPES = [OCI_MANIFEST, OCI_INDEX, DOCKER_MANIFEST, DOCKER_LIST] as const;

export interface ReadyBlob {
  readonly digest: string;
  readonly slice: FileSlice;
}

/** One blob to send. `ready` settles its digest, compressing it first where it has to. */
export interface ImageBlob {
  /** Bytes in the archive, for weighing progress. */
  readonly size: number;
  readonly compresses: boolean;
  ready(onProgress: (fraction: number) => void): Promise<ReadyBlob>;
}

export interface ImageManifest {
  readonly digest: string;
  readonly mediaType: string;
  readonly body: Buffer;
}

export interface LoadedImage {
  readonly view: ArchiveImage;
  readonly blobs: ReadonlyArray<ImageBlob>;
  /** Manifests in the order a registry accepts them; the last one takes the tag. */
  manifests(): Promise<ReadonlyArray<ImageManifest>>;
}

export interface LoadedArchive {
  readonly format: "docker" | "oci";
  readonly images: ReadonlyArray<LoadedImage>;
}

const digestSchema = z.string().regex(/^[a-z0-9]+:[a-f0-9]{32,128}$/);

const platformSchema = z.object({
  os: z.string().default(""),
  architecture: z.string().default(""),
  variant: z.string().optional(),
});

const descriptorSchema = z.object({
  mediaType: z.string().default(""),
  digest: digestSchema,
  size: z.number().int().nonnegative(),
  annotations: z.record(z.string(), z.string()).nullish(),
  platform: platformSchema.nullish(),
});
type Descriptor = z.infer<typeof descriptorSchema>;

const indexSchema = z.object({
  mediaType: z.string().optional(),
  manifests: z.array(descriptorSchema),
});
const manifestSchema = z.object({
  mediaType: z.string().optional(),
  config: descriptorSchema,
  layers: z.array(descriptorSchema),
});
const dockerManifestSchema = z.array(
  z.object({
    Config: z.string().min(1),
    RepoTags: z.array(z.string()).nullish(),
    Layers: z.array(z.string()).nullish(),
  }),
);
const configSchema = platformSchema.extend({
  created: z.string().nullish(),
  rootfs: z.object({ diff_ids: z.array(z.string()).nullish() }).nullish(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ImageArchiveError(`${what} in the archive is not valid.`);
  return parsed.data;
}

export const sha256 = (body: Buffer) => `sha256:${createHash("sha256").update(body).digest("hex")}`;
const blobPath = (digest: string) => `blobs/${digest.replace(":", "/")}`;

function platformName(platform: z.infer<typeof platformSchema> | null | undefined): string {
  return [platform?.os, platform?.architecture, platform?.variant].filter(Boolean).join("/");
}

/** `workDir` holds compressed layers; the caller removes it with the archive. */
export async function readImageArchive(tar: TarFile, workDir: string): Promise<LoadedArchive> {
  const hasOci = tar.find("index.json") !== null;
  const hasDocker = tar.find("manifest.json") !== null;
  if (!hasOci && !hasDocker) {
    throw new ImageArchiveError(
      tar.find("repositories")
        ? "This archive is in a format older than Docker 1.10. Save it again with a current docker save."
        : "There is no image in this archive. A docker export holds only a container's files; use docker save or podman save instead.",
    );
  }
  if (hasOci) {
    const oci = await readOci(tar);
    // `docker save` stores layers uncompressed under OCI manifests. Those are
    // sent the way `docker push` would, compressed, rather than as they are.
    if (!hasDocker || !oci.uncompressed) return { format: "oci", images: oci.images };
  }
  return { format: "docker", images: await readDocker(tar, workDir) };
}

// ── OCI ─────────────────────────────────────────────────────────────────────

interface Node {
  readonly manifest: ImageManifest;
  /** Every blob under it, by digest. */
  readonly blobs: ReadonlyMap<string, FileSlice>;
  /** Manifests to send before it. */
  readonly children: ReadonlyArray<ImageManifest>;
  readonly platforms: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
  readonly layers: number;
  readonly createdAt: string | null;
  readonly uncompressed: boolean;
}

async function readOci(tar: TarFile): Promise<{ images: LoadedImage[]; uncompressed: boolean }> {
  const root = parse(indexSchema, await tar.json("index.json"), "index.json");
  const names = new Map<string, { descriptor: Descriptor; names: Set<string> }>();
  for (const descriptor of root.manifests) {
    const entry = names.get(descriptor.digest) ?? { descriptor, names: new Set<string>() };
    const name = ociName(descriptor.annotations ?? {});
    if (name) entry.names.add(name);
    names.set(descriptor.digest, entry);
  }

  const images: LoadedImage[] = [];
  let uncompressed = false;
  for (const { descriptor, names: found } of names.values()) {
    const node = await loadNode(tar, descriptor, 0);
    if (!node) continue;
    uncompressed ||= node.uncompressed;
    images.push({
      view: {
        id: node.manifest.digest,
        names: [...found],
        platforms: node.platforms,
        missingPlatforms: node.missing,
        layers: node.layers,
        size: [...node.blobs.values()].reduce((sum, slice) => sum + slice.size, 0),
        createdAt: node.createdAt,
      },
      blobs: [...node.blobs].map(([digest, slice]) => ({
        size: slice.size,
        compresses: false,
        ready: () => Promise.resolve({ digest, slice }),
      })),
      manifests: () => Promise.resolve([...node.children, node.manifest]),
    });
  }
  if (images.length === 0) {
    throw new ImageArchiveError("The archive lists images but does not hold all of their layers.");
  }
  return { images, uncompressed };
}

function ociName(annotations: Record<string, string>): string | null {
  const full = annotations["io.containerd.image.name"];
  if (full) return full;
  const ref = annotations["org.opencontainers.image.ref.name"];
  if (!ref) return null;
  // Usually a tag on its own, sometimes a whole name.
  return /[/:]/.test(ref) ? ref : `:${ref}`;
}

/** Null when the archive does not hold everything the descriptor points at. */
async function loadNode(tar: TarFile, descriptor: Descriptor, depth: number): Promise<Node | null> {
  const file = blobPath(descriptor.digest);
  const body = await tar.document(file);
  if (!body) return null;
  const json = parseJson(body, file);
  const isIndex = typeof json === "object" && json !== null && "manifests" in json;
  return isIndex
    ? depth < 3
      ? loadIndex(tar, descriptor, body, json, depth)
      : null
    : loadManifest(tar, descriptor, body, json);
}

async function loadManifest(
  tar: TarFile,
  descriptor: Descriptor,
  body: Buffer,
  json: unknown,
): Promise<Node | null> {
  const manifest = parse(manifestSchema, json, "An image manifest");
  const blobs = new Map<string, FileSlice>();
  for (const blob of [manifest.config, ...manifest.layers]) {
    const slice = tar.find(blobPath(blob.digest));
    if (slice) {
      if (slice.size !== blob.size) {
        throw new ImageArchiveError(`The layer ${blob.digest} is not the size its manifest says.`);
      }
      blobs.set(blob.digest, slice);
    } else if (!/foreign|nondistributable/.test(blob.mediaType)) {
      return null;
    }
  }
  // An artifact that is not a container image may have any config at all.
  const config = configSchema.safeParse(
    await tar.json(blobPath(manifest.config.digest)).catch(() => null),
  );
  const platform = platformName(config.data) || platformName(descriptor.platform);
  return {
    manifest: {
      digest: descriptor.digest,
      mediaType: manifest.mediaType ?? (descriptor.mediaType || OCI_MANIFEST),
      body,
    },
    blobs,
    children: [],
    platforms: platform ? [platform] : [],
    missing: [],
    layers: manifest.layers.length,
    createdAt: config.data?.created ?? null,
    uncompressed: manifest.layers.some((layer) => layer.mediaType.endsWith(".tar")),
  };
}

const isAttestation = (entry: Descriptor) =>
  entry.annotations?.["vnd.docker.reference.type"] === "attestation-manifest";

/**
 * A multi-platform image. One saved from a machine that only pulled its own
 * platform lists the others without their layers, and a registry refuses an
 * index whose parts it does not have, so only what is here is sent.
 */
async function loadIndex(
  tar: TarFile,
  descriptor: Descriptor,
  body: Buffer,
  json: unknown,
  depth: number,
): Promise<Node | null> {
  const index = parse(indexSchema, json, "An image index");
  const found: Array<{ entry: Descriptor; node: Node }> = [];
  const missing: string[] = [];
  for (const entry of index.manifests) {
    const node = await loadNode(tar, entry, depth + 1);
    if (node && node.missing.length === 0) found.push({ entry, node });
    else if (!isAttestation(entry)) missing.push(platformName(entry.platform) || "unknown");
  }
  const images = found.filter(({ entry }) => !isAttestation(entry));
  const [only] = images;
  if (!only) return null;
  if (missing.length > 0 && images.length === 1) return { ...only.node, missing };

  const complete = found.length === index.manifests.length;
  const present = new Set(images.map(({ entry }) => entry.digest));
  const kept = complete
    ? found
    : found.filter(
        ({ entry }) =>
          !isAttestation(entry) ||
          present.has(entry.annotations?.["vnd.docker.reference.digest"] ?? ""),
      );
  let manifest: ImageManifest = {
    digest: descriptor.digest,
    mediaType: index.mediaType ?? (descriptor.mediaType || OCI_INDEX),
    body,
  };
  if (!complete) {
    const digests = new Set(kept.map(({ entry }) => entry.digest));
    const raw = json as { manifests: Array<{ digest: string }> };
    const trimmed = Buffer.from(
      JSON.stringify({ ...raw, manifests: raw.manifests.filter((m) => digests.has(m.digest)) }),
    );
    manifest = { ...manifest, digest: sha256(trimmed), body: trimmed };
  }
  return {
    manifest,
    blobs: new Map(kept.flatMap(({ node }) => [...node.blobs])),
    children: kept.flatMap(({ node }) => node.children.concat(node.manifest)),
    platforms: images.flatMap(({ node, entry }) =>
      node.platforms.length > 0 ? node.platforms : [platformName(entry.platform)].filter(Boolean),
    ),
    missing,
    layers: images.reduce((sum, { node }) => sum + node.layers, 0),
    createdAt: only.node.createdAt,
    uncompressed: images.some(({ node }) => node.uncompressed),
  };
}

// ── Docker ──────────────────────────────────────────────────────────────────

async function readDocker(tar: TarFile, workDir: string): Promise<LoadedImage[]> {
  const entries = parse(dockerManifestSchema, await tar.json("manifest.json"), "manifest.json");
  if (entries.length === 0) throw new ImageArchiveError("The archive holds no images.");
  // Images saved together share base layers; each is compressed once.
  const layers = new Map<string, ImageBlob>();
  let next = 0;

  const images: LoadedImage[] = [];
  for (const entry of entries) {
    const configSlice = tar.find(entry.Config);
    const configBody = await tar.document(entry.Config);
    if (!configSlice || !configBody) {
      throw new ImageArchiveError(`The archive is missing ${entry.Config}.`);
    }
    const config = parse(configSchema, parseJson(configBody, entry.Config), entry.Config);
    const configDigest = sha256(configBody);
    const diffIds = config.rootfs?.diff_ids ?? [];
    const paths = entry.Layers ?? [];
    if (diffIds.length > 0 && diffIds.length !== paths.length) {
      throw new ImageArchiveError("The archive does not hold every layer its image lists.");
    }

    const ordered = paths.map((layerPath, index): ImageBlob => {
      const slice = tar.find(layerPath);
      if (!slice) throw new ImageArchiveError(`The archive is missing ${layerPath}.`);
      const key = String(slice.offset);
      const known = layers.get(key);
      if (known) return known;
      const blob = dockerLayer(
        slice,
        diffIds[index] ?? null,
        path.join(workDir, `layer-${next++}.tar.gz`),
      );
      layers.set(key, blob);
      return blob;
    });

    images.push({
      view: {
        id: configDigest,
        names: entry.RepoTags ?? [],
        platforms: [platformName(config)].filter(Boolean),
        missingPlatforms: [],
        layers: paths.length,
        size: [...new Set(ordered)].reduce((sum, blob) => sum + blob.size, configBody.length),
        createdAt: config.created ?? null,
      },
      blobs: [
        {
          size: configBody.length,
          compresses: false,
          ready: () => Promise.resolve({ digest: configDigest, slice: configSlice }),
        },
        ...new Set(ordered),
      ],
      manifests: async () => {
        const ready = await Promise.all(ordered.map((blob) => blob.ready(() => {})));
        const body = Buffer.from(
          JSON.stringify({
            schemaVersion: 2,
            mediaType: DOCKER_MANIFEST,
            config: { mediaType: DOCKER_CONFIG, size: configBody.length, digest: configDigest },
            layers: ready.map(({ digest, slice }) => ({
              mediaType: DOCKER_LAYER,
              size: slice.size,
              digest,
            })),
          }),
        );
        return [{ digest: sha256(body), mediaType: DOCKER_MANIFEST, body }];
      },
    });
  }
  return images;
}

/**
 * A layer from a Docker archive, compressed on first use and kept for the next
 * push. Zlib gives the same bytes for the same input, so pushing an image
 * again finds its layers already in the registry.
 */
function dockerLayer(source: FileSlice, diffId: string | null, out: string): ImageBlob {
  let ready: Promise<ReadyBlob> | null = null;
  return {
    size: source.size,
    compresses: true,
    ready(onProgress) {
      ready ??= prepareLayer(source, diffId, out, onProgress).catch((err: unknown) => {
        ready = null;
        throw err;
      });
      return ready;
    },
  };
}

async function prepareLayer(
  source: FileSlice,
  diffId: string | null,
  out: string,
  onProgress: (fraction: number) => void,
): Promise<ReadyBlob> {
  const magic = await readBytes(source, 4);
  let read = 0;
  const progress = tap((chunk) => {
    read += chunk.length;
    onProgress(read / source.size);
  });

  if (compressionOf(magic) === "gzip") {
    const hash = createHash("sha256");
    await pipeline(readSlice(source), progress, hash);
    return { digest: `sha256:${hash.digest("hex")}`, slice: source };
  }

  const plain = createHash("sha256");
  const compressed = createHash("sha256");
  const toPlain = tap((chunk) => void plain.update(chunk));
  const toDisk = tap((chunk) => void compressed.update(chunk));
  try {
    if (compressionOf(magic) === "zstd") {
      await pipeline(
        readSlice(source),
        progress,
        createZstdDecompress(),
        toPlain,
        createGzip(),
        toDisk,
        createWriteStream(out, { mode: 0o600 }),
      );
    } else {
      await pipeline(
        readSlice(source),
        progress,
        toPlain,
        createGzip(),
        toDisk,
        createWriteStream(out, { mode: 0o600 }),
      );
    }
    const actual = `sha256:${plain.digest("hex")}`;
    if (diffId?.startsWith("sha256:") && diffId !== actual) {
      throw new ImageArchiveError(
        "The archive is damaged: a layer does not match the digest its image gives it.",
      );
    }
    const { size } = await stat(out);
    return {
      digest: `sha256:${compressed.digest("hex")}`,
      slice: { file: out, offset: 0, size },
    };
  } catch (err) {
    await unlink(out).catch(() => undefined);
    throw err;
  }
}

/** Passes bytes on after showing them to `see`. */
export function tap(see: (chunk: Buffer) => void): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      see(chunk);
      done(null, chunk);
    },
  });
}

export type Compression = "gzip" | "zstd" | "xz" | "bzip2";

export function compressionOf(head: Buffer): Compression | null {
  if (head[0] === 0x1f && head[1] === 0x8b) return "gzip";
  if (head.length >= 4 && head.readUInt32LE(0) === 0xfd2fb528) return "zstd";
  if (head[0] === 0xfd && head.subarray(1, 4).toString("latin1") === "7zX") return "xz";
  if (head.subarray(0, 3).toString("latin1") === "BZh") return "bzip2";
  return null;
}
