/**
 * Looking around a registry: its repositories, their tags, and what is in an
 * image.
 *
 * Two sources answer. The Distribution API is every registry's, and gives
 * names. Quay's own API (quay.io and self-hosted alike) adds descriptions,
 * dates and sizes, and lists an organization's repositories, but only public
 * ones unless the connection carries an API token. So Quay is asked both ways:
 * a robot account's private repositories come from the catalog.
 */
import type {
  RegistryImage,
  RegistryPlatformImage,
  RegistryRepositories,
  RegistryRepository,
  RegistryTag,
  RegistryTags,
} from "@faws/contracts";
import { z } from "zod";

import { apiHost, RegistryClient } from "./client.ts";
import { isRefusal, RegistryConnectionNotFoundError, RegistryRequestError } from "./errors.ts";
import { apiTokenKey, registryConnections, registryPasswords } from "./stores.ts";

/** Pages read before a list says it has more. */
const MAX_PAGES = 10;
const PAGE = 100;
const MAX_ORGANIZATIONS = 25;
const MAX_PLATFORMS = 25;

async function open(id: string, repository: string | null, signal: AbortSignal | undefined) {
  const connection = await registryConnections().get(id);
  if (!connection) throw new RegistryConnectionNotFoundError();
  const passwords = registryPasswords();
  const login = {
    connection,
    password: await passwords.read(id),
    apiToken: await passwords.read(apiTokenKey(id)),
  };
  // Docker's official images live under a namespace nobody types.
  const hub = apiHost(connection.host) !== connection.host;
  const path =
    hub && repository && !repository.includes("/") ? `library/${repository}` : repository;
  return {
    login,
    client: new RegistryClient(
      login,
      path === null ? null : { repository: path, actions: "pull" },
      signal,
    ),
    repository: path ?? "",
  };
}

// ── Repositories ────────────────────────────────────────────────────────────

interface QuayRepository {
  readonly namespace: string;
  readonly name: string;
  readonly description?: string | null;
  readonly is_public?: boolean;
  /** Seconds. */
  readonly last_modified?: number | null;
}

export async function listRepositories(
  input: { connection: string; namespace: string },
  signal?: AbortSignal,
): Promise<RegistryRepositories> {
  const { client, login } = await open(input.connection, null, signal);
  const signedIn = Boolean(login.connection.username && login.password !== null);
  const found = new Map<string, RegistryRepository>();
  const notes: string[] = [];
  let namespaces: string[] = [];
  let truncated = false;

  const quay = await client.isQuay();
  if (quay) {
    if (login.apiToken) {
      const user = await client.quayApi<{
        username?: string;
        organizations?: Array<{ name: string }>;
      }>("user/");
      namespaces = [
        ...(user.username ? [user.username] : []),
        ...(user.organizations ?? []).map((org) => org.name),
      ];
    }
    const wanted = input.namespace ? [input.namespace] : namespaces.slice(0, MAX_ORGANIZATIONS);
    truncated ||= !input.namespace && namespaces.length > MAX_ORGANIZATIONS;
    const lists = await Promise.allSettled(
      wanted.map((namespace) => quayRepositories(client, namespace, Boolean(login.apiToken))),
    );
    for (const list of lists) {
      if (list.status === "rejected") {
        // The catalog may still answer for a namespace the API will not show.
        if (!isRefusal(list.reason)) throw list.reason;
        if (!signedIn) notes.push((list.reason as Error).message);
        continue;
      }
      truncated ||= list.value.truncated;
      for (const repository of list.value.repositories) found.set(repository.name, repository);
    }
    if (!login.apiToken) {
      if (!input.namespace && !signedIn) {
        notes.push("Enter an organization to see its public repositories.");
      } else if (!signedIn) {
        notes.push("Only public repositories are listed. Sign in to see private ones.");
      }
    }
  }

  // With a token, Quay's own API has already shown everything the account sees.
  if (!quay || (signedIn && !login.apiToken)) {
    try {
      const catalog = await readCatalog(client, input.namespace);
      truncated ||= catalog.truncated;
      for (const name of catalog.names) {
        if (!found.has(name)) {
          found.set(name, { name, description: null, isPublic: null, modifiedAt: null });
        }
      }
    } catch (err) {
      if (!isRefusal(err)) throw err;
      // Docker Hub and most hosted registries keep no catalog, which is no
      // reason to refuse a repository opened by name.
      notes.push(
        `${login.connection.host} does not list its repositories. Open one by its name instead.`,
      );
    }
  }

  return {
    repositories: [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    namespaces,
    truncated,
    note: notes[0] ?? null,
  };
}

async function quayRepositories(client: RegistryClient, namespace: string, withToken: boolean) {
  const repositories: RegistryRepository[] = [];
  let next: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({
      namespace,
      last_modified: "true",
      // Without a token the API insists on being asked for public ones only.
      ...(withToken ? {} : { public: "true" }),
      ...(next ? { next_page: next } : {}),
    });
    const answer: { repositories?: QuayRepository[]; next_page?: string } = await client.quayApi(
      `repository?${query.toString()}`,
    );
    for (const entry of answer.repositories ?? []) {
      repositories.push({
        name: `${entry.namespace}/${entry.name}`,
        description: entry.description?.trim() || null,
        isPublic: entry.is_public ?? null,
        modifiedAt: entry.last_modified ? new Date(entry.last_modified * 1000).toISOString() : null,
      });
    }
    next = answer.next_page ?? null;
    if (!next) break;
  }
  return { repositories, truncated: next !== null };
}

async function readCatalog(client: RegistryClient, namespace: string) {
  const names: string[] = [];
  let path: string | null = `/v2/_catalog?n=${PAGE}`;
  for (let page = 0; path && page < MAX_PAGES * 2; page += 1) {
    const answer: { body: { repositories?: string[] | null }; next: string | null } =
      await client.page(path);
    names.push(...(answer.body.repositories ?? []));
    path = answer.next;
  }
  return {
    names: namespace ? names.filter((name) => name.startsWith(`${namespace}/`)) : names,
    truncated: path !== null,
  };
}

// ── Tags ────────────────────────────────────────────────────────────────────

interface QuayTag {
  readonly name: string;
  readonly manifest_digest?: string;
  readonly size?: number | null;
  readonly last_modified?: string;
  readonly expiration?: string;
}

export async function listTags(
  input: { connection: string; repository: string },
  signal?: AbortSignal,
): Promise<RegistryTags> {
  const { client, repository } = await open(input.connection, input.repository, signal);
  if (await client.isQuay()) {
    try {
      return await quayTags(client, repository);
    } catch (err) {
      // A private repository without an API token; its names are still readable.
      if (!isRefusal(err)) throw err;
    }
  }
  const tags: RegistryTag[] = [];
  let path: string | null = `/v2/${repository}/tags/list?n=${PAGE}`;
  for (let page = 0; path && page < MAX_PAGES; page += 1) {
    const answer: { body: { tags?: string[] | null }; next: string | null } =
      await client.page(path);
    for (const name of answer.body.tags ?? []) {
      tags.push({ name, digest: null, size: null, modifiedAt: null, expiresAt: null });
    }
    path = answer.next;
  }
  return {
    // Highest version first, reading digits as numbers.
    tags: tags.toSorted((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true })),
    detailed: false,
    truncated: path !== null,
  };
}

async function quayTags(client: RegistryClient, repository: string): Promise<RegistryTags> {
  const tags: RegistryTag[] = [];
  let more = true;
  for (let page = 1; more && page <= MAX_PAGES; page += 1) {
    const answer = await client.quayApi<{ tags?: QuayTag[]; has_additional?: boolean }>(
      `repository/${repository}/tag/?limit=${PAGE}&page=${page}&onlyActiveTags=true`,
    );
    for (const tag of answer.tags ?? []) {
      tags.push({
        name: tag.name,
        digest: tag.manifest_digest ?? null,
        size: tag.size ?? null,
        modifiedAt: isoDate(tag.last_modified),
        expiresAt: isoDate(tag.expiration),
      });
    }
    more = answer.has_additional ?? false;
  }
  return { tags, detailed: true, truncated: more };
}

/** Quay writes dates as `Tue, 27 Sep 2022 03:00:44 -0000`. */
function isoDate(value: string | undefined): string | null {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

// ── One image ───────────────────────────────────────────────────────────────

const descriptorSchema = z.object({
  digest: z.string(),
  size: z.number().default(0),
  platform: z
    .object({
      os: z.string().default(""),
      architecture: z.string().default(""),
      variant: z.string().optional(),
    })
    .nullish(),
  annotations: z.record(z.string(), z.string()).nullish(),
});
const indexSchema = z.object({ manifests: z.array(descriptorSchema) });
const manifestSchema = z.object({ config: descriptorSchema, layers: z.array(descriptorSchema) });
const strings = z.array(z.string()).nullish();
const configSchema = z.object({
  os: z.string().default(""),
  architecture: z.string().default(""),
  variant: z.string().optional(),
  created: z.string().nullish(),
  config: z
    .object({
      User: z.string().nullish(),
      WorkingDir: z.string().nullish(),
      Entrypoint: strings,
      Cmd: strings,
      Env: strings,
      ExposedPorts: z.record(z.string(), z.unknown()).nullish(),
      Labels: z.record(z.string(), z.string()).nullish(),
    })
    .nullish(),
  history: z
    .array(z.object({ created_by: z.string().nullish(), empty_layer: z.boolean().nullish() }))
    .nullish(),
});

export async function inspectImage(
  input: { connection: string; repository: string; reference: string },
  signal?: AbortSignal,
): Promise<RegistryImage> {
  const { client, login, repository } = await open(input.connection, input.repository, signal);
  const root = await client.manifest(repository, input.reference);
  const json = parseBody(root.body);
  const index = indexSchema.safeParse(json);

  const platforms = index.success
    ? await Promise.all(
        index.data.manifests
          // Build attestations are listed as platforms and are not images.
          .filter((entry) => !entry.annotations?.["vnd.docker.reference.type"])
          .slice(0, MAX_PLATFORMS)
          .map(async (entry) => {
            const child = await client.manifest(repository, entry.digest);
            return describe(
              client,
              repository,
              entry.digest,
              parseBody(child.body),
              entry.platform,
            );
          }),
      )
    : [await describe(client, repository, root.digest, json, null)];

  return {
    name: `${login.connection.host}/${repository}`,
    digest: root.digest,
    mediaType: root.mediaType,
    platforms,
  };
}

function parseBody(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new RegistryRequestError("The registry's manifest is not JSON.", 200);
  }
}

async function describe(
  client: RegistryClient,
  repository: string,
  digest: string,
  json: unknown,
  listed: z.infer<typeof descriptorSchema>["platform"],
): Promise<RegistryPlatformImage> {
  const manifest = manifestSchema.safeParse(json);
  if (!manifest.success) {
    throw new RegistryRequestError(
      "This image is stored in a manifest format older than Docker 1.10, which faws does not read.",
      200,
    );
  }
  const { config: descriptor, layers } = manifest.data;
  // An artifact that is not a container image has some other config, or none.
  const parsed = configSchema.safeParse(
    JSON.parse(await client.blob(repository, descriptor.digest).catch(() => "null")),
  );
  const image = parsed.success ? parsed.data : null;
  const instructions = (image?.history ?? []).filter((entry) => !entry.empty_layer);
  const platform = image?.os ? image : listed;
  return {
    platform:
      [platform?.os, platform?.architecture, platform?.variant].filter(Boolean).join("/") ||
      "unknown",
    digest,
    size: layers.reduce((sum, layer) => sum + layer.size, 0),
    createdAt: image?.created ?? null,
    user: image?.config?.User || null,
    workingDir: image?.config?.WorkingDir || null,
    entrypoint: image?.config?.Entrypoint ?? [],
    command: image?.config?.Cmd ?? [],
    env: image?.config?.Env ?? [],
    ports: Object.keys(image?.config?.ExposedPorts ?? {}),
    labels: image?.config?.Labels ?? {},
    layers: layers.map((layer, position) => ({
      digest: layer.digest,
      size: layer.size,
      createdBy:
        instructions.length === layers.length ? (instructions[position]?.created_by ?? null) : null,
    })),
  };
}
