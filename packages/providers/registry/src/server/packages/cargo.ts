/** A Cargo registry: its sparse index for reading, and its web API for publishing. */
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";

import type {
  PackageDependency,
  PackageDetails,
  PackageRegistryProbe,
  PackageSearch,
  PackageVersion,
} from "@faws/contracts";

import { isRefusal, PackageFileError, RegistryRequestError } from "../errors.ts";
import { messageIn } from "../http.ts";
import type { PackageClient } from "./client.ts";
import type { PackageHttp } from "./http.ts";
import type { HeldPackage } from "./staging.ts";
import { newestFirst } from "./versions.ts";

const TRANSFER_TIMEOUT_MS = 5 * 60_000;
/** How cargo names crates.io, whichever way its index is fetched. */
const CRATES_IO = "https://github.com/rust-lang/crates.io-index";
const CRATES_IO_SPARSE = "https://index.crates.io";

interface IndexConfig {
  readonly api?: string | null;
  readonly "auth-required"?: boolean;
}

interface IndexEntry {
  readonly name: string;
  readonly vers: string;
  readonly deps?: ReadonlyArray<{
    readonly name: string;
    readonly req: string;
    readonly optional?: boolean;
    readonly kind?: string | null;
    readonly target?: string | null;
    readonly package?: string | null;
  }>;
  readonly cksum?: string;
  readonly yanked?: boolean;
  readonly rust_version?: string | null;
}

/** What crates.io and a few others answer beyond the index; every field may be missing. */
interface CratePage {
  readonly crate?: {
    readonly description?: string | null;
    readonly homepage?: string | null;
    readonly repository?: string | null;
  };
  readonly versions?: ReadonlyArray<{
    readonly num?: string;
    readonly created_at?: string;
    readonly crate_size?: number | null;
    readonly license?: string | null;
  }>;
}

const nothing = (note: string): PackageSearch => ({ packages: [], total: null, note });

export class CargoClient implements PackageClient {
  private readonly http: PackageHttp;
  private config: Promise<IndexConfig> | null = null;

  constructor(http: PackageHttp) {
    this.http = http;
  }

  /** Cargo sends the token bare; one that needs `Bearer` in front is saved with it. */
  private get authorization(): string | null {
    return this.http.basic() ?? this.http.login.token;
  }

  async probe(): Promise<PackageRegistryProbe> {
    const config = await this.readConfig();
    if (this.authorization === null) return { signedIn: false, account: null, note: null };
    return {
      signedIn: true,
      account: null,
      note: !config.api
        ? "This registry is read only: its index names no address to publish to."
        : config["auth-required"]
          ? null
          : "Cargo registries cannot check a token before it is used.",
    };
  }

  async search(query: string): Promise<PackageSearch> {
    const api = await this.api();
    if (!api) return nothing("This registry has no search. Open a crate by its name.");
    const url = this.http.url("api/v1/crates", api);
    if (!query && url.host === "crates.io") return nothing("Type a name to search crates.io.");
    url.searchParams.set("q", query);
    url.searchParams.set("per_page", "100");
    const answer = await this.http.get(url, await this.readingAuthorization());
    if (answer.status !== 200) {
      const refusal = this.http.refusal(answer, "a search");
      if (!isRefusal(refusal) || answer.status === 401 || answer.status === 403) throw refusal;
      return nothing("This registry has no search. Open a crate by its name.");
    }
    const found = this.http.json<{
      crates?: Array<{
        name: string;
        max_version?: string;
        description?: string | null;
        updated_at?: string;
      }>;
      meta?: { total?: number };
    }>(answer);
    return {
      packages: (found.crates ?? []).map((item) => ({
        name: item.name,
        version: item.max_version ?? null,
        description: item.description?.trim() || null,
        modifiedAt: item.updated_at ?? null,
      })),
      total: found.meta?.total ?? null,
      note: null,
    };
  }

  async details(name: string, version: string | undefined): Promise<PackageDetails | null> {
    const [entries, page] = await Promise.all([this.index(name), this.page(name)]);
    if (!entries) return null;
    const order = newestFirst(entries, (entry) => entry.vers);
    const extra = new Map((page?.versions ?? []).map((item) => [item.num, item]));
    const chosen = version
      ? order.find((entry) => entry.vers === version)
      : (order.find((entry) => !entry.yanked) ?? order[0]);
    return {
      name: order[0]?.name ?? name,
      ecosystem: "cargo",
      description: page?.crate?.description?.trim() || null,
      license: (chosen && extra.get(chosen.vers)?.license) ?? null,
      homepage: page?.crate?.homepage ?? null,
      repository: page?.crate?.repository ?? null,
      versions: order.map((entry): PackageVersion => ({
        version: entry.vers,
        publishedAt: extra.get(entry.vers)?.created_at ?? null,
        size: extra.get(entry.vers)?.crate_size ?? null,
        tags: [],
        withdrawn: entry.yanked ? "Yanked" : null,
      })),
      selected: chosen
        ? {
            version: chosen.vers,
            files: [
              {
                name: `${chosen.name}-${chosen.vers}.crate`,
                size: extra.get(chosen.vers)?.crate_size ?? null,
                digest: chosen.cksum ? `sha256:${chosen.cksum}` : null,
              },
            ],
            dependencies: (chosen.deps ?? []).map((dep): PackageDependency => ({
              name: dep.package ?? dep.name,
              range: dep.req,
              kind:
                [
                  dep.kind === "normal" ? null : dep.kind,
                  dep.optional ? "optional" : null,
                  dep.target,
                ]
                  .filter(Boolean)
                  .join(", ") || null,
            })),
            requires: chosen.rust_version ? `Rust ${chosen.rust_version}` : null,
            install: `cargo add ${chosen.name}@${chosen.vers}${
              this.http.host === "index.crates.io"
                ? ""
                : ` --registry ${this.http.login.registry.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`
            }`,
          }
        : null,
    };
  }

  async publish(held: HeldPackage): Promise<"done" | "exists"> {
    if (held.source.ecosystem !== "cargo") throw new PackageFileError("This is not a crate.");
    const { name, version } = held.view;
    const api = await this.api();
    if (!api) {
      throw new RegistryRequestError(
        `${this.http.host} is read only: its index names no address to publish to.`,
        null,
      );
    }
    // Build metadata is not part of a version's identity here.
    const same = (other: string) => other.split("+")[0] === version.split("+")[0];
    if ((await this.index(name))?.some((entry) => same(entry.vers))) return "exists";

    const about = Buffer.from(
      JSON.stringify(
        publishMetadata(held.source.manifest, held.source.readme, {
          registry: this.http.login.registry.url,
          holdsCratesIo: this.http.login.registry.holdsCratesIo,
        }),
      ),
    );
    const crate = await readFile(held.file);
    const body = Buffer.concat([length(about), about, length(crate), crate]);
    const answer = await this.http.send(
      {
        method: "PUT",
        url: this.http.url("api/v1/crates/new", api),
        headers: { "content-type": "application/octet-stream", accept: "application/json" },
        body: { size: body.length, open: () => Readable.from([body]) },
        timeout: TRANSFER_TIMEOUT_MS,
      },
      this.authorization,
    );
    // Cargo's protocol lets a refusal arrive as a 200 with errors in it.
    const refused = answer.body.includes('"errors"') ? messageIn(answer.body) : null;
    if (answer.status >= 200 && answer.status < 300 && !refused) return "done";
    if (answer.status === 409 || /already (?:uploaded|exists)/i.test(refused ?? ""))
      return "exists";
    if (answer.status < 300) {
      throw new RegistryRequestError(
        `${this.http.host} refused ${name} ${version}: ${refused}`,
        answer.status,
      );
    }
    throw this.http.refusal(answer, `${name} ${version}`);
  }

  private readConfig(): Promise<IndexConfig> {
    this.config ??= this.loadConfig();
    return this.config;
  }

  private async loadConfig(): Promise<IndexConfig> {
    const url = this.http.url("config.json");
    let answer = await this.http.get(url, null);
    // An index that needs a sign in refuses its own configuration until it gets one.
    if ((answer.status === 401 || answer.status === 403) && this.authorization !== null) {
      answer = await this.http.get(url, this.authorization);
      if (answer.status === 200) {
        return { ...this.http.json<IndexConfig>(answer), "auth-required": true };
      }
    }
    if (answer.status === 404) {
      throw new RegistryRequestError(
        `There is no Cargo index at ${this.http.login.registry.url}. Use the sparse index's address, the one after sparse+ in cargo's configuration; git indexes are not supported.`,
        404,
      );
    }
    if (answer.status !== 200) throw this.http.refusal(answer, "reading its index");
    return this.http.json<IndexConfig>(answer);
  }

  private async api(): Promise<string | null> {
    const { api } = await this.readConfig();
    if (!api) return null;
    const url = new URL(api, this.http.url(""));
    if (this.http.login.registry.url.startsWith("https:") && url.protocol !== "https:") {
      throw new RegistryRequestError(
        `${this.http.host} publishes to ${url.host} without encryption, which was refused.`,
        null,
      );
    }
    return url.toString();
  }

  /** Public indexes are read without the token, exactly as cargo does. */
  private async readingAuthorization(): Promise<string | null> {
    return (await this.readConfig())["auth-required"] ? this.authorization : null;
  }

  private async index(name: string): Promise<IndexEntry[] | null> {
    const answer = await this.http.get(
      this.http.url(indexPath(name)),
      await this.readingAuthorization(),
    );
    // The three ways a sparse index may say there is no such crate.
    if ([404, 410, 451].includes(answer.status)) return null;
    if (answer.status !== 200) throw this.http.refusal(answer, `reading ${name}`);
    return answer.body
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        try {
          return JSON.parse(line) as IndexEntry;
        } catch {
          throw new RegistryRequestError(`${this.http.host} has a damaged entry for ${name}.`, 200);
        }
      });
  }

  /** Not part of the protocol, so an answer is a bonus. */
  private async page(name: string): Promise<CratePage | null> {
    try {
      const api = await this.api();
      if (!api) return null;
      const answer = await this.http.get(
        this.http.url(`api/v1/crates/${name}`, api),
        await this.readingAuthorization(),
      );
      return answer.status === 200 ? this.http.json<CratePage>(answer) : null;
    } catch {
      return null;
    }
  }
}

function length(buffer: Buffer): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(buffer.length);
  return out;
}

export function indexPath(name: string): string {
  const lower = name.toLowerCase();
  if (lower.length <= 2) return `${lower.length}/${lower}`;
  if (lower.length === 3) return `3/${lower[0]}/${lower}`;
  return `${lower.slice(0, 2)}/${lower.slice(2, 4)}/${lower}`;
}

type Table = Record<string, unknown>;

const table = (value: unknown): Table =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Table) : {};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Names this crate needs from its registry, so a batch can publish them first. */
export function crateDependencies(manifest: Table): string[] {
  return dependenciesOf(manifest).map((dep) => dep.name);
}

function dependenciesOf(manifest: Table) {
  const kinds = [
    ["dependencies", "normal"],
    ["build-dependencies", "build"],
    ["dev-dependencies", "dev"],
  ] as const;
  const places: Array<{ from: Table; target: string | null }> = [
    { from: manifest, target: null },
    ...Object.entries(table(manifest["target"])).map(([target, from]) => ({
      from: table(from),
      target,
    })),
  ];
  return places.flatMap(({ from, target }) =>
    kinds.flatMap(([key, kind]) =>
      Object.entries(table(from[key] ?? from[key.replace("-", "_")])).map(([alias, value]) => {
        const spec: Table = typeof value === "string" ? { version: value } : table(value);
        const renamed = text(spec["package"]);
        return {
          name: renamed ?? alias,
          version_req: text(spec["version"]) ?? "*",
          features: list(spec["features"]),
          optional: spec["optional"] === true,
          default_features: (spec["default-features"] ?? spec["default_features"]) !== false,
          target,
          kind,
          registry: text(spec["registry-index"]),
          explicit_name_in_toml: renamed === null ? null : alias,
        };
      }),
    ),
  );
}

/**
 * What `cargo publish` says about a crate, from the manifest it packed. That
 * manifest names a dependency's registry only when it is not crates.io; the
 * API names it only when it is not the registry being published to.
 */
export function publishMetadata(
  manifest: Table,
  readme: string | null,
  to: { registry: string; holdsCratesIo: boolean },
): object {
  const about = table(manifest["package"]);
  const here = plainIndex(to.registry);
  return {
    name: about["name"],
    vers: about["version"],
    deps: dependenciesOf(manifest).map((dep) => {
      const from = dep.registry === null ? CRATES_IO : plainIndex(dep.registry);
      const local = from === here || (from === CRATES_IO && to.holdsCratesIo);
      return Object.assign({}, dep, { registry: local ? null : (dep.registry ?? CRATES_IO) });
    }),
    features: table(manifest["features"]),
    authors: list(about["authors"]),
    description: text(about["description"]),
    documentation: text(about["documentation"]),
    homepage: text(about["homepage"]),
    readme,
    readme_file: text(about["readme"]),
    keywords: list(about["keywords"]),
    categories: list(about["categories"]),
    license: text(about["license"]),
    license_file: text(about["license-file"]),
    repository: text(about["repository"]),
    badges: table(manifest["badges"]),
    links: text(about["links"]),
    rust_version: text(about["rust-version"]),
  };
}

function plainIndex(url: string): string {
  const bare = url.replace(/^(?:sparse|registry)\+/, "").replace(/\/+$/, "");
  return bare === CRATES_IO_SPARSE ? CRATES_IO : bare;
}
