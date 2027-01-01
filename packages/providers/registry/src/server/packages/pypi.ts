/** A Python index: the simple API for reading, and the upload form every index accepts. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";

import type {
  PackageDetails,
  PackageDependency,
  PackageFile,
  PackageRegistryProbe,
  PackageSearch,
} from "@faws/contracts";

import { PackageFileError } from "../errors.ts";
import { type Answer, header } from "../http.ts";
import type { PackageClient } from "./client.ts";
import type { CoreMetadata } from "./coreMetadata.ts";
import { parseCoreMetadata } from "./coreMetadata.ts";
import type { PackageHttp } from "./http.ts";
import type { HeldPackage } from "./staging.ts";
import { newestFirst } from "./versions.ts";

const TRANSFER_TIMEOUT_MS = 5 * 60_000;
const MAX_LISTED = 500;
const SIMPLE =
  "application/vnd.pypi.simple.v1+json, application/vnd.pypi.simple.v1+html;q=0.2, text/html;q=0.1";

interface SimpleFile {
  readonly filename: string;
  readonly url: string;
  hashes?: Record<string, string>;
  readonly "requires-python"?: string | null;
  readonly size?: number | null;
  readonly "upload-time"?: string | null;
  yanked?: boolean | string;
  readonly "core-metadata"?: unknown;
}

/** pypi.org's own page about a project. */
interface ProjectPage {
  readonly info?: {
    readonly summary?: string | null;
    readonly license?: string | null;
    readonly license_expression?: string | null;
    readonly home_page?: string | null;
    readonly project_urls?: Record<string, string> | null;
    readonly requires_dist?: string[] | null;
  };
}

export class PypiClient implements PackageClient {
  private readonly http: PackageHttp;

  constructor(http: PackageHttp) {
    this.http = http;
  }

  private get authorization(): string | null {
    // A token signs in under a name of its own, which PyPI made up and others copied.
    return this.http.basic() ?? this.http.basic("__token__");
  }

  /** pypi.org reads are public and it holds far too many names to list. */
  private get isPypi(): boolean {
    return /^(?:www\.|test\.)?pypi\.org$/.test(this.http.host);
  }

  private get reading(): string | null {
    return this.isPypi ? null : this.authorization;
  }

  async probe(): Promise<PackageRegistryProbe> {
    // A name nobody has: the whole index can be huge, and "not found" is as good an answer.
    const answer = await this.http.get(this.http.url("faws-connection-check/"), this.reading, {
      accept: SIMPLE,
    });
    if (answer.status !== 200 && answer.status !== 404) {
      throw this.http.refusal(answer, "a connection");
    }
    return {
      signedIn: this.authorization !== null,
      account: null,
      note:
        this.authorization !== null
          ? "Python indexes only check a token when something is uploaded."
          : null,
    };
  }

  async search(query: string): Promise<PackageSearch> {
    if (this.isPypi) {
      return {
        packages: [],
        total: null,
        note: `${this.http.host} has no search for other programs. Open a project by its name.`,
      };
    }
    const answer = await this.http.get(this.http.url(""), this.reading, { accept: SIMPLE });
    if (answer.status !== 200) throw this.http.refusal(answer, "listing its projects");
    const names = isJson(answer)
      ? (this.http.json<{ projects?: Array<{ name: string }> }>(answer).projects ?? []).map(
          (project) => project.name,
        )
      : anchors(answer.body).map((anchor) => anchor.text.replace(/\/$/, ""));
    const wanted = normalized(query);
    const matches = names.filter((name) => normalized(name).includes(wanted)).toSorted();
    return {
      packages: matches
        .slice(0, MAX_LISTED)
        .map((name) => ({ name, version: null, description: null, modifiedAt: null })),
      total: matches.length,
      note: null,
    };
  }

  async details(name: string, version: string | undefined): Promise<PackageDetails | null> {
    const files = await this.files(name);
    if (!files) return null;
    const byVersion = new Map<string, SimpleFile[]>();
    for (const file of files) {
      const found = versionOf(file.filename, name);
      if (found) byVersion.set(found, [...(byVersion.get(found) ?? []), file]);
    }
    const order = newestFirst([...byVersion.keys()], (item) => item);
    const withdrawn = (item: string) =>
      (byVersion.get(item) ?? []).every(
        (file) => file.yanked !== undefined && file.yanked !== false,
      );
    const chosen = version ?? order.find((item) => !withdrawn(item)) ?? order[0];
    const own = chosen ? (byVersion.get(chosen) ?? []) : [];
    const about = chosen ? await this.about(name, chosen, own) : null;

    return {
      name,
      ecosystem: "pypi",
      description: about?.description ?? null,
      license: about?.license ?? null,
      homepage: about?.homepage ?? null,
      repository: about?.repository ?? null,
      versions: order.map((item) => {
        const all = byVersion.get(item) ?? [];
        const reason = all.map((file) => file.yanked).find((value) => typeof value === "string");
        return {
          version: item,
          publishedAt:
            all
              .flatMap((file) => file["upload-time"] ?? [])
              .toSorted()
              .at(0) ?? null,
          size: null,
          tags: [],
          withdrawn: withdrawn(item) ? `Yanked${reason ? `: ${reason}` : ""}` : null,
        };
      }),
      selected:
        chosen && own.length > 0
          ? {
              version: chosen,
              files: own.map((file): PackageFile => {
                const [kind, digest] = Object.entries(file.hashes ?? {})[0] ?? [];
                return {
                  name: file.filename,
                  size: file.size ?? null,
                  digest: kind && digest ? `${kind}:${digest}` : null,
                };
              }),
              dependencies: about?.dependencies ?? null,
              requires: own.find((file) => file["requires-python"])?.["requires-python"]
                ? `Python ${own.find((file) => file["requires-python"])?.["requires-python"]}`
                : null,
              install: `pip install ${name}==${chosen}${
                this.http.host === "pypi.org" ? "" : ` --index-url ${this.http.login.registry.url}`
              }`,
            }
          : null,
    };
  }

  async publish(held: HeldPackage): Promise<"done" | "exists"> {
    if (held.source.ecosystem !== "pypi") {
      throw new PackageFileError("This is not a Python package.");
    }
    const { name, fileName, kind } = held.view;
    if ((await this.files(name))?.some((file) => file.filename === fileName)) return "exists";

    const content = await readFile(held.file);
    const form = uploadForm(held.source.metadata, {
      filetype: kind === "wheel" ? "bdist_wheel" : "sdist",
      pyversion: kind === "wheel" ? (fileName.split("-").at(-3) ?? "py3") : "source",
      sha256_digest: held.sha256,
      md5_digest: createHash("md5").update(content).digest("hex"),
    });
    const boundary = `faws-${crypto.randomUUID()}`;
    const body = multipart(boundary, form, fileName, content);
    const answer = await this.http.send(
      {
        method: "POST",
        url: new URL(uploadAddress(this.http.login.registry)),
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: { size: body.length, open: () => Readable.from([body]) },
        timeout: TRANSFER_TIMEOUT_MS,
      },
      this.authorization,
    );
    if (answer.status >= 200 && answer.status < 300) return "done";
    // There is no agreed way to say "already here", so the words are what is left.
    const said = `${answer.statusText} ${answer.body}`;
    if (answer.status === 409 || (answer.status === 400 && /already exist/i.test(said))) {
      return "exists";
    }
    throw this.http.refusal(answer, fileName);
  }

  private async files(name: string): Promise<SimpleFile[] | null> {
    const page = this.http.url(`${normalized(name)}/`);
    const answer = await this.http.get(page, this.reading, { accept: SIMPLE }, true);
    // Some indexes send a name they do not hold on to pypi.org, which is still not holding it.
    if (answer.status === 404 || (answer.status >= 300 && answer.status < 400)) return null;
    if (answer.status !== 200) throw this.http.refusal(answer, `reading ${name}`);
    if (isJson(answer)) return this.http.json<{ files?: SimpleFile[] }>(answer).files ?? [];
    return anchors(answer.body).map((anchor) => {
      const [url = "", fragment = ""] = anchor.href.split("#");
      const [kind, digest] = fragment.split("=");
      const yanked = anchor.attributes.get("data-yanked");
      const file: SimpleFile = {
        filename: anchor.text,
        url,
        "requires-python": anchor.attributes.get("data-requires-python") ?? null,
        "core-metadata":
          anchor.attributes.has("data-core-metadata") ||
          anchor.attributes.has("data-dist-info-metadata"),
      };
      if (kind && digest) file.hashes = { [kind]: digest };
      if (yanked !== undefined) file.yanked = yanked || true;
      return file;
    });
  }

  /** From pypi.org's own page, or the metadata an index keeps beside each wheel. */
  private async about(name: string, version: string, files: readonly SimpleFile[]) {
    try {
      if (this.isPypi) {
        const answer = await this.http.get(
          new URL(`https://${this.http.host}/pypi/${normalized(name)}/${version}/json`),
          null,
        );
        if (answer.status !== 200) return null;
        const { info } = this.http.json<ProjectPage>(answer);
        const urls = Object.entries(info?.project_urls ?? {});
        return {
          description: info?.summary || null,
          // Some projects paste the whole licence where its name belongs.
          license: info?.license_expression || shortLicense(info?.license),
          homepage: info?.home_page || find(urls, /home/i),
          repository: find(urls, /source|repository|github|code/i),
          dependencies: (info?.requires_dist ?? []).map(requirement),
        };
      }
      const file = files.find((item) => item["core-metadata"]);
      if (!file) return null;
      const url = new URL(file.url, this.http.url(`${normalized(name)}/`));
      const answer = await this.http.get(
        new URL(`${url.origin}${url.pathname}.metadata`),
        url.host === this.http.host ? this.reading : null,
      );
      if (answer.status !== 200) return null;
      const { fields } = parseCoreMetadata(answer.body);
      const urls = (fields.get("project-url") ?? []).map((line): [string, string] => {
        const [label = "", ...rest] = line.split(",");
        return [label.trim(), rest.join(",").trim()];
      });
      return {
        description: fields.get("summary")?.[0] || null,
        license: fields.get("license-expression")?.[0] ?? shortLicense(fields.get("license")?.[0]),
        homepage: fields.get("home-page")?.[0] ?? find(urls, /home/i),
        repository: find(urls, /source|repository|github|code/i),
        dependencies: (fields.get("requires-dist") ?? []).map(requirement),
      };
    } catch {
      // Everything here is a bonus on top of the list of versions.
      return null;
    }
  }
}

const find = (urls: ReadonlyArray<[string, string]>, label: RegExp): string | null =>
  urls.find(([name, url]) => label.test(name) && /^https?:\/\//.test(url))?.[1] ?? null;

function shortLicense(value: string | null | undefined): string | null {
  return value && value.length <= 60 && !value.includes("\n") ? value : null;
}

/** `requests[socks]>=2.8 ; extra == "http"` */
function requirement(line: string): PackageDependency {
  const [spec = "", ...marker] = line.split(";");
  const match = /^\s*([A-Za-z0-9._-]+)\s*(\[[^\]]*\])?\s*\(?([^)]*)\)?/.exec(spec);
  return {
    name: `${match?.[1] ?? spec.trim()}${match?.[2] ?? ""}`,
    range: match?.[3]?.trim() || "any",
    kind: marker.join(";").trim() || null,
  };
}

/** How indexes compare names: `Foo.Bar_baz` and `foo-bar-baz` are one project. */
export function normalized(name: string): string {
  return name.replace(/[-_.]+/g, "-").toLowerCase();
}

/** The version in a file's name, which is all an older index says about it. */
export function versionOf(fileName: string, project: string): string | null {
  if (/\.whl$/i.test(fileName)) return fileName.split("-")[1] ?? null;
  const bare = fileName.replace(/\.(?:tar\.(?:gz|bz2|xz|Z)|tgz|zip|egg)$/i, "");
  if (bare === fileName) return null;
  if (/\.egg$/i.test(fileName)) return bare.split("-")[1] ?? null;
  // A name may hold dashes of its own, so it is matched rather than split off.
  const wanted = normalized(project);
  for (let dash = bare.indexOf("-"); dash !== -1; dash = bare.indexOf("-", dash + 1)) {
    if (normalized(bare.slice(0, dash)) === wanted) return bare.slice(dash + 1);
  }
  return bare.split("-").at(-1) ?? null;
}

/**
 * Where uploads go. pypi.org has a host for them; everywhere else it is the
 * index's address without its last part, which is also what an index without
 * one uses.
 */
export function uploadAddress(registry: { url: string; uploadUrl: string }): string {
  if (registry.uploadUrl) return registry.uploadUrl;
  const url = new URL(registry.url);
  if (/^(?:www\.)?pypi\.org$/.test(url.host)) return "https://upload.pypi.org/legacy/";
  if (url.host === "test.pypi.org") return "https://test.pypi.org/legacy/";
  url.pathname = url.pathname.replace(/\/\+?simple\/?$/, "/");
  return url.toString();
}

/** Headers whose form field is not simply their name in lower case. */
const FORM_NAMES: Record<string, string> = {
  classifier: "classifiers",
  "project-url": "project_urls",
};

function uploadForm(
  metadata: CoreMetadata,
  about: Record<string, string>,
): Array<[string, string]> {
  const form: Array<[string, string]> = [
    [":action", "file_upload"],
    ["protocol_version", "1"],
    ...Object.entries(about),
  ];
  for (const [header, values] of metadata.fields) {
    if (header === "description") continue;
    const name = FORM_NAMES[header] ?? header.replaceAll("-", "_");
    for (const value of values) form.push([name, value]);
  }
  if (metadata.description) form.push(["description", metadata.description]);
  return form;
}

const quoted = (value: string) => value.replace(/["\r\n\\]/g, "_");

function multipart(
  boundary: string,
  form: ReadonlyArray<[string, string]>,
  fileName: string,
  content: Buffer,
): Buffer {
  return Buffer.concat([
    ...form.map(([name, value]) =>
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="${quoted(name)}"\r\n\r\n${value}\r\n`,
      ),
    ),
    Buffer.from(
      `--${boundary}\r\ncontent-disposition: form-data; name="content"; filename="${quoted(fileName)}"\r\ncontent-type: application/octet-stream\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

function isJson(answer: Answer): boolean {
  return /json/i.test(header(answer, "content-type") ?? "");
}

/** The links of a simple page: its format is fixed closely enough to read without a browser. */
export function anchors(
  html: string,
): Array<{ href: string; text: string; attributes: ReadonlyMap<string, string> }> {
  return [...html.matchAll(/<a\b([^>]*(?:"[^"]*"[^>]*)*)>([\s\S]*?)<\/a>/gi)].map((match) => {
    const attributes = new Map(
      [...(match[1] ?? "").matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)].map((item) => [
        (item[1] ?? "").toLowerCase(),
        unescaped(item[2] ?? item[3] ?? ""),
      ]),
    );
    return {
      href: attributes.get("href") ?? "",
      text: unescaped((match[2] ?? "").replace(/<[^>]*>/g, "").trim()),
      attributes,
    };
  });
}

function unescaped(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}
