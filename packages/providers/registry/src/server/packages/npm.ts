/** The npm registry API, as npmjs.org, Verdaccio, Nexus, Artifactory and others speak it. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";

import type {
  PackageDetails,
  PackageRegistryProbe,
  PackageSearch,
  PackageDependency,
} from "@faws/contracts";

import { isRefusal, PackageFileError, RegistryRequestError } from "../errors.ts";
import type { PackageHttp } from "./http.ts";
import type { PackageClient } from "./client.ts";
import type { HeldPackage } from "./staging.ts";
import { compareVersions, isPrerelease, newestFirst } from "./versions.ts";

/** The body is one JSON string with the tarball inside it, which has a size V8 allows. */
const MAX_TARBALL = 350 * 1024 * 1024;
const TRANSFER_TIMEOUT_MS = 5 * 60_000;

interface Packument {
  readonly "dist-tags"?: Record<string, string>;
  readonly versions?: Record<string, NpmVersion>;
  readonly time?: Record<string, string>;
  readonly description?: string;
}

interface NpmVersion {
  readonly description?: string;
  readonly license?: unknown;
  readonly homepage?: unknown;
  readonly repository?: unknown;
  readonly deprecated?: unknown;
  readonly engines?: { readonly node?: string } | null;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly dist?: {
    readonly tarball?: string;
    readonly integrity?: string;
    readonly shasum?: string;
    readonly unpackedSize?: number;
  };
}

export class NpmClient implements PackageClient {
  private readonly http: PackageHttp;

  constructor(http: PackageHttp) {
    this.http = http;
  }

  private get authorization(): string | null {
    const { token } = this.http.login;
    return this.http.basic() ?? (token === null ? null : `Bearer ${token}`);
  }

  async probe(): Promise<PackageRegistryProbe> {
    if (this.authorization === null) {
      const answer = await this.http.get(this.http.url("-/ping"), null);
      // Not every registry answers a ping, but one that is not there answers nothing.
      if (answer.status >= 500) throw this.http.refusal(answer, "a connection");
      return { signedIn: false, account: null, note: null };
    }
    const answer = await this.http.get(this.http.url("-/whoami"), this.authorization);
    if (answer.status === 200) {
      const { username } = this.http.json<{ username?: string }>(answer);
      return { signedIn: true, account: username ?? null, note: null };
    }
    if (answer.status === 401 || answer.status === 403) {
      throw this.http.refusal(answer, "the sign in");
    }
    return {
      signedIn: true,
      account: null,
      note: "This registry has no way to check a token before it is used.",
    };
  }

  async search(query: string): Promise<PackageSearch> {
    const url = this.http.url("-/v1/search");
    if (!query && url.host === "registry.npmjs.org") {
      return { packages: [], total: null, note: "Type a name to search npmjs.org." };
    }
    url.searchParams.set("text", query);
    url.searchParams.set("size", "100");
    const answer = await this.http.get(url, this.authorization);
    if (answer.status !== 200) {
      const everything = query ? null : await this.verdaccioList();
      if (everything) return everything;
      const refusal = this.http.refusal(answer, "a search");
      if (!isRefusal(refusal) || answer.status === 401 || answer.status === 403) throw refusal;
      return {
        packages: [],
        total: null,
        note:
          answer.status === 400 && !query
            ? "Type a name to search this registry."
            : "This registry has no search. Open a package by its full name.",
      };
    }
    const found = this.http.json<{
      total?: number;
      objects?: Array<{
        package?: { name?: string; version?: string; description?: string; date?: unknown };
      }>;
    }>(answer);
    return {
      packages: (found.objects ?? []).flatMap(({ package: item }) =>
        item?.name
          ? [
              {
                name: item.name,
                version: item.version ?? null,
                description: item.description || null,
                modifiedAt: typeof item.date === "string" ? item.date : null,
              },
            ]
          : [],
      ),
      total: found.total ?? null,
      note: null,
    };
  }

  /** Verdaccio refuses an empty search, and lists everything for its own web page instead. */
  private async verdaccioList(): Promise<PackageSearch | null> {
    const url = this.http.url("-/verdaccio/data/packages");
    const answer = await this.http.get(url, this.authorization);
    if (answer.status !== 200 || !answer.body.startsWith("[")) return null;
    const found =
      this.http.json<
        Array<{ name: string; version?: string; description?: string; time?: string }>
      >(answer);
    return {
      packages: found.map((item) => ({
        name: item.name,
        version: item.version ?? null,
        description: item.description || null,
        modifiedAt: item.time ?? null,
      })),
      total: found.length,
      note: null,
    };
  }

  async details(name: string, version: string | undefined): Promise<PackageDetails | null> {
    const found = await this.packument(name);
    if (!found) return null;
    const versions = found.versions ?? {};
    const tags = found["dist-tags"] ?? {};
    const order = newestFirst(Object.keys(versions), (item) => item);
    const chosen = version ?? tags["latest"] ?? order[0];
    const about = chosen ? versions[chosen] : undefined;
    return {
      name,
      ecosystem: "npm",
      description: about?.description ?? found.description ?? null,
      license: licenseOf(about?.license),
      homepage: typeof about?.homepage === "string" ? about.homepage : null,
      repository: repositoryOf(about?.repository),
      versions: order.map((item) => ({
        version: item,
        publishedAt: found.time?.[item] ?? null,
        size: versions[item]?.dist?.unpackedSize ?? null,
        tags: Object.keys(tags).filter((tag) => tags[tag] === item),
        withdrawn: versions[item]?.deprecated
          ? `Deprecated: ${String(versions[item].deprecated)}`
          : null,
      })),
      selected:
        chosen && about
          ? {
              version: chosen,
              files: [
                {
                  name: about.dist?.tarball?.split("/").at(-1) ?? `${name}-${chosen}.tgz`,
                  size: null,
                  digest: about.dist?.integrity ?? about.dist?.shasum ?? null,
                },
              ],
              dependencies: [
                ...ranges(about.dependencies, null, about.optionalDependencies),
                ...ranges(about.optionalDependencies, "optional"),
                ...ranges(about.peerDependencies, "peer"),
              ],
              requires: about.engines?.node ? `Node ${about.engines.node}` : null,
              install: `npm install ${name}@${chosen}${
                this.http.host === "registry.npmjs.org"
                  ? ""
                  : ` --registry=${this.http.login.registry.url}`
              }`,
            }
          : null,
    };
  }

  async publish(held: HeldPackage): Promise<"done" | "exists"> {
    if (held.source.ecosystem !== "npm") throw new PackageFileError("This is not an npm package.");
    const { name, version, size } = held.view;
    if (size > MAX_TARBALL) {
      throw new PackageFileError("This package is too large for npm's way of publishing.");
    }
    const existing = await this.packument(name, true);
    if (existing?.versions?.[version]) return "exists";

    const tarball = await readFile(held.file);
    // With its scope, as npm itself names it.
    const file = `${name}-${version}.tgz`;
    const shasum = createHash("sha1").update(tarball).digest("hex");
    const tag = tagFor(version, existing?.["dist-tags"]?.["latest"]);
    const manifest = {
      ...held.source.manifest,
      ...binOf(held.source.manifest, name),
      _id: `${name}@${version}`,
      dist: {
        integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
        shasum,
        tarball: this.http.url(`${name}/-/${file}`).toString(),
      },
    };
    const body = Buffer.from(
      JSON.stringify({
        _id: name,
        name,
        ...(held.view.description === null ? {} : { description: held.view.description }),
        "dist-tags": { [tag]: version },
        versions: { [version]: manifest },
        ...(held.source.readme === null ? {} : { readme: held.source.readme }),
        access: null,
        _attachments: {
          [file]: {
            content_type: "application/octet-stream",
            data: tarball.toString("base64"),
            length: tarball.length,
          },
        },
      }),
    );
    const answer = await this.http.send(
      {
        method: "PUT",
        url: this.http.url(escaped(name)),
        headers: { "content-type": "application/json", "npm-command": "publish" },
        body: { size: body.length, open: () => Readable.from([body]) },
        timeout: TRANSFER_TIMEOUT_MS,
      },
      this.authorization,
    );
    if (answer.status >= 200 && answer.status < 300) return "done";
    if (answer.status === 409) return "exists";
    throw this.http.refusal(answer, `${name}@${version}`);
  }

  private async packument(name: string, brief = false): Promise<Packument | null> {
    const answer = await this.http.get(this.http.url(escaped(name)), this.authorization, {
      accept: brief ? "application/vnd.npm.install-v1+json, application/json" : "application/json",
    });
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw this.http.refusal(answer, `reading ${name}`);
    const found = this.http.json<Packument>(answer);
    if (typeof found !== "object" || found === null) {
      throw new RegistryRequestError(`${this.http.host} did not answer as an npm registry.`, 200);
    }
    return found;
  }
}

/** A scope's slash is part of the name, not of the path. */
function escaped(name: string): string {
  return name.replace("/", "%2F");
}

/**
 * The dist-tag to publish under. `latest` must only ever move forward, so an
 * older release filled in later goes under its own line instead, and a
 * prerelease under its channel, as npm itself insists.
 */
export function tagFor(version: string, latest: string | undefined): string {
  if (isPrerelease(version)) {
    const channel = /-([a-z][a-z0-9]*)/i.exec(version)?.[1]?.toLowerCase();
    return channel && channel !== "latest" ? channel : "next";
  }
  if (latest === undefined || compareVersions(version, latest) >= 0) return "latest";
  if (isPrerelease(latest)) return "latest";
  return `release-${version.split(".").slice(0, 2).join(".")}`;
}

/** `"bin": "cli.js"` names the command after the package; registries store it written out. */
function binOf(manifest: Record<string, unknown>, name: string): object {
  const bin = manifest["bin"];
  return typeof bin === "string" ? { bin: { [name.split("/").at(-1) ?? name]: bin } } : {};
}

function ranges(
  from: Record<string, string> | undefined,
  kind: string | null,
  except: Record<string, string> = {},
): PackageDependency[] {
  return Object.entries(from ?? {})
    .filter(([name]) => !(name in except))
    .map(([name, range]) => ({ name, range, kind }));
}

function licenseOf(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  const type = (value as { type?: unknown } | null | undefined)?.type;
  return typeof type === "string" ? type : null;
}

/** As a page to open, from the many ways a manifest may write it. */
function repositoryOf(value: unknown): string | null {
  const raw =
    typeof value === "string" ? value : (value as { url?: unknown } | null | undefined)?.url;
  if (typeof raw !== "string") return null;
  const short = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw);
  if (short) return `https://github.com/${short[1]}`;
  const url = raw
    .replace(/^git\+/, "")
    .replace(/^(?:git|ssh):\/\/(?:git@)?/, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/\.git$/, "");
  return /^https?:\/\//.test(url) ? url : null;
}
