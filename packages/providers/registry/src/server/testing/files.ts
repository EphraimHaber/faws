/** Builds the files that get dropped, so no test needs docker, npm, cargo or pip. */
import { createHash } from "node:crypto";
import { crc32, gzipSync } from "node:zlib";

export type Entry = readonly [name: string, body: string | Buffer];

const bytes = (body: string | Buffer) => (typeof body === "string" ? Buffer.from(body) : body);
export const digestOf = (body: Buffer) =>
  `sha256:${createHash("sha256").update(body).digest("hex")}`;

export function tar(entries: readonly Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const [name, content] of entries) {
    const body = bytes(content);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write("0000644\0", 100);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\u000000", 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    parts.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

export const tgz = (entries: readonly Entry[]) => gzipSync(tar(entries));

/** A zip with everything stored, which is all the reader has to cope with here. */
export function zip(entries: readonly Entry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const body = bytes(content);
    const label = Buffer.from(name);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt32LE(crc32(body), 10);
    fields.writeUInt32LE(body.length, 14);
    fields.writeUInt32LE(body.length, 18);
    fields.writeUInt16LE(label.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    locals.push(Buffer.from("PK\x03\x04", "latin1"), fields, label, body);
    central.push(Buffer.from("PK\x01\x02\x14\0", "latin1"), fields, tail, label);
    offset += 30 + label.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export const npmPackage = (name: string, version: string, more: object = {}) =>
  tgz([
    ["package/package.json", JSON.stringify({ name, version, ...more })],
    ["package/index.js", "module.exports = 1;\n"],
  ]);

export const crate = (name: string, version: string, needs: readonly string[] = []) =>
  tgz([
    [
      `${name}-${version}/Cargo.toml`,
      `[package]\nname = "${name}"\nversion = "${version}"\nlicense = "MIT"\n` +
        `[dependencies]\n${needs.map((need) => `${need} = "1"\n`).join("")}`,
    ],
    [`${name}-${version}/src/lib.rs`, ""],
  ]);

export const wheel = (name: string, version: string) =>
  zip([
    [`${name}/__init__.py`, ""],
    [
      `${name}-${version}.dist-info/METADATA`,
      `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\nRequires-Python: >=3.9\n\nHello\n`,
    ],
  ]);

/** What `docker save` writes: every image with its names, its layers as plain tars. */
export function dockerArchive(
  images: ReadonlyArray<{ names: readonly string[]; layers: readonly string[] }>,
): Buffer {
  const entries = new Map<string, Buffer>();
  const manifest = images.map(({ names, layers }) => {
    const files = layers.map((text) => {
      const layer = tar([["hello.txt", text]]);
      const file = `${digestOf(layer).slice(7)}/layer.tar`;
      entries.set(file, layer);
      return { file, diff: digestOf(layer) };
    });
    const config = Buffer.from(
      JSON.stringify({
        architecture: "amd64",
        os: "linux",
        created: "2026-01-02T03:04:05Z",
        config: { Cmd: ["sh"], Env: ["A=1"] },
        rootfs: { type: "layers", diff_ids: files.map(({ diff }) => diff) },
      }),
    );
    const Config = `${digestOf(config).slice(7)}.json`;
    entries.set(Config, config);
    return { Config, RepoTags: names.length > 0 ? names : null, Layers: files.map((f) => f.file) };
  });
  return tar([...entries, ["manifest.json", JSON.stringify(manifest)]]);
}

/** An OCI layout holding one index with an image per platform; `without` lists some without their blobs. */
export function ociArchive(
  name: string,
  platforms: readonly string[],
  without: readonly string[] = [],
): Buffer {
  const entries = new Map<string, Buffer>([
    ["oci-layout", Buffer.from('{"imageLayoutVersion":"1.0.0"}')],
  ]);
  const blob = (body: Buffer, mediaType: string, keep = true) => {
    const digest = digestOf(body);
    if (keep) entries.set(`blobs/sha256/${digest.slice(7)}`, body);
    return { mediaType, digest, size: body.length };
  };
  const type = "application/vnd.oci.image";
  const manifests = [...platforms, ...without].map((platform) => {
    const keep = platforms.includes(platform);
    const [os, architecture] = platform.split("/");
    const plain = tar([["platform", platform]]);
    const layer = blob(gzipSync(plain), `${type}.layer.v1.tar+gzip`, keep);
    const config = blob(
      Buffer.from(
        JSON.stringify({
          os,
          architecture,
          rootfs: { type: "layers", diff_ids: [digestOf(plain)] },
        }),
      ),
      `${type}.config.v1+json`,
      keep,
    );
    const manifest = {
      schemaVersion: 2,
      mediaType: `${type}.manifest.v1+json`,
      config,
      layers: [layer],
    };
    const entry = blob(Buffer.from(JSON.stringify(manifest)), manifest.mediaType, keep);
    return Object.assign(entry, { platform: { os, architecture } });
  });
  const index = { schemaVersion: 2, mediaType: `${type}.index.v1+json`, manifests };
  const root = {
    ...blob(Buffer.from(JSON.stringify(index)), index.mediaType),
    annotations: { "io.containerd.image.name": name },
  };
  return tar([...entries, ["index.json", JSON.stringify({ schemaVersion: 2, manifests: [root] })]]);
}
