/**
 * Saved container registries, and what the push page shows.
 *
 * A record names a registry and never carries its password, which lives in the
 * credential store keyed by the record id.
 */
import type { ErrorCause } from "@faws/kit";
import { globToRegex } from "@faws/shared/glob";
import { z } from "zod";

/** Sends images that match a pattern under one namespace, e.g. `base/*` to `org/base`. */
export interface RegistryRule {
  readonly pattern: string;
  readonly namespace: string;
}

export interface RegistryConnection {
  readonly id: string;
  readonly name: string;
  /** Host, with a port when it is not the scheme's own. */
  readonly host: string;
  /** Offered in front of an image's name, e.g. a Quay organization. */
  readonly namespace: string;
  /** Empty when the registry takes anonymous pushes. */
  readonly username: string;
  /** Speaks http, for a registry on this machine or a network you control. */
  readonly plainHttp: boolean;
  /** Where images go by their name, first match first; `namespace` is for the rest. */
  readonly rules: ReadonlyArray<RegistryRule>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const REPOSITORY =
  /^[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*)*$/;
const REPOSITORY_RULE =
  "Use lowercase letters, digits and . _ - between them, with / between the parts.";

const registryRuleSchema = z.object({
  pattern: z
    .string()
    .trim()
    .min(1, "Enter a pattern, such as base/*.")
    .max(256)
    .refine((value) => compiled(value) !== null, "Not a pattern."),
  namespace: z
    .string()
    .trim()
    .min(1, "Enter where matches go.")
    .max(200)
    .regex(REPOSITORY, REPOSITORY_RULE),
});

export const registryRulesInputSchema = z.object({
  id: z.string().min(1),
  rules: z.array(registryRuleSchema).max(100),
});

export const registryConnectionSchema: z.ZodType<RegistryConnection, unknown> = z.object({
  id: z.string().min(1),
  name: z.string().min(1).catch("Unnamed"),
  host: z.string().min(1),
  namespace: z.string().catch(""),
  username: z.string().catch(""),
  plainHttp: z.boolean().catch(false),
  rules: z
    .array(z.unknown())
    .catch([])
    .transform((rules) =>
      rules.flatMap((rule) => {
        const parsed = registryRuleSchema.safeParse(rule);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  createdAt: z.string().catch(""),
  updatedAt: z.string().catch(""),
});

/** Parses entry by entry, so one broken record costs only itself. */
export const registryConnectionListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = registryConnectionSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );

/** `[::1]:5000`, `localhost:5000`, `quay.io`. */
const HOST = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::\d{1,5})?$/i;

/**
 * Saving a registry. The password is write only: blank keeps what is stored,
 * so a form that was never shown it cannot erase it by submitting the field.
 */
export const registryConnectionInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Give the registry a name.").max(64),
  host: z
    .string()
    .trim()
    .min(1, "Enter the registry's host, such as quay.io.")
    .max(260)
    .transform((value) => value.replace(/^https?:\/\//i, "").replace(/\/+$/, ""))
    .refine(
      (value) => HOST.test(value),
      "Enter the host alone, such as quay.io or localhost:5000.",
    ),
  namespace: z
    .string()
    .trim()
    .max(200)
    .refine((value) => value === "" || REPOSITORY.test(value), REPOSITORY_RULE)
    .default(""),
  username: z
    .string()
    .trim()
    .max(256)
    .refine((value) => !value.includes(":"), "A user name cannot contain a colon.")
    .default(""),
  password: z.string().max(16_384).optional(),
  clearPassword: z.boolean().default(false),
  /** Quay's own API takes an OAuth token rather than the user name and password. */
  apiToken: z.string().trim().max(4096).optional(),
  clearApiToken: z.boolean().default(false),
  plainHttp: z.boolean().default(false),
});

export type RegistryConnectionInput = z.input<typeof registryConnectionInputSchema>;
export type RegistryConnectionValues = z.output<typeof registryConnectionInputSchema>;

export const registryConnectionIdSchema = z.object({ id: z.string().min(1) });

export interface RegistryCredentialSummary {
  readonly id: string;
  readonly hasPassword: boolean;
  readonly hasApiToken: boolean;
}

export type RegistryConnectionOp =
  | { readonly op: "save"; readonly connection: RegistryConnection }
  | { readonly op: "remove"; readonly id: string };

export function applyRegistryConnectionOp(
  current: ReadonlyArray<RegistryConnection>,
  op: RegistryConnectionOp,
): RegistryConnection[] {
  if (op.op === "remove") return current.filter((entry) => entry.id !== op.id);
  return [...current.filter((entry) => entry.id !== op.connection.id), op.connection];
}

export interface RegistryProbe {
  /** False when the registry answers but nothing was offered to sign in with. */
  readonly signedIn: boolean;
  readonly quay: boolean;
}

/** One image inside a dropped archive. */
export interface ArchiveImage {
  readonly id: string;
  /** Names the archive gives it, as written: `quay.io/org/app:1.2`. */
  readonly names: ReadonlyArray<string>;
  /** `linux/amd64`; several for a multi-platform image. */
  readonly platforms: ReadonlyArray<string>;
  /** Platforms the archive lists without carrying their layers, so they are not pushed. */
  readonly missingPlatforms: ReadonlyArray<string>;
  readonly layers: number;
  /** Bytes the archive holds for it; what is sent is usually less. */
  readonly size: number;
  readonly createdAt: string | null;
}

export interface ImageArchive {
  readonly id: string;
  /** The file's name, or its path from the folder it was dropped in. */
  readonly fileName: string;
  readonly format: "docker" | "oci";
  readonly addedAt: string;
  readonly images: ReadonlyArray<ArchiveImage>;
}

export const imagePushSchema = z.object({
  archive: z.string().min(1),
  image: z.string().min(1),
  connection: z.string().min(1),
  repository: z
    .string()
    .trim()
    .min(1, "Enter a repository.")
    .max(255)
    .regex(REPOSITORY, REPOSITORY_RULE),
  tag: z
    .string()
    .trim()
    .regex(
      /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/,
      "A tag is letters, digits and . _ -, up to 128 characters.",
    ),
  /** Moves the tag when it already names another image; needs deletion armed. */
  overwrite: z.boolean().default(false),
});
export type ImagePushInput = z.input<typeof imagePushSchema>;
export type ImagePushValues = z.output<typeof imagePushSchema>;

export interface ImagePush {
  readonly id: string;
  readonly archive: string;
  readonly image: string;
  readonly connection: string;
  /** `quay.io/org/app:1.2` */
  readonly target: string;
  readonly status: "queued" | "running" | "done" | "failed" | "cancelled";
  /** From 0 to 1, weighing each layer by its size. */
  readonly progress: number;
  readonly sentBytes: number;
  readonly blobs: number;
  readonly blobsDone: number;
  /** Of the finished ones, how many the registry already had. */
  readonly blobsExisting: number;
  readonly digest: string | null;
  readonly error: ErrorCause | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

/** Splits `quay.io/org/app:1.2` the way Docker does; a digest is dropped. */
export function parseImageName(name: string): {
  host: string | null;
  repository: string;
  tag: string | null;
} {
  const withoutDigest = name.split("@")[0] ?? "";
  const slash = withoutDigest.indexOf("/");
  const first = slash === -1 ? "" : withoutDigest.slice(0, slash);
  // The first part is a host only when it could not be a namespace.
  const host = /[.:]/.test(first) || first === "localhost" ? first : null;
  const rest = host === null ? withoutDigest : withoutDigest.slice(slash + 1);
  const colon = rest.lastIndexOf(":");
  const tagged = colon > rest.lastIndexOf("/");
  return {
    host,
    repository: tagged ? rest.slice(0, colon) : rest,
    tag: tagged ? rest.slice(colon + 1) || null : null,
  };
}

/** Null for a pattern that means nothing, such as `[z-a]` halfway through typing. */
function compiled(pattern: string): RegExp | null {
  try {
    return globToRegex(pattern);
  } catch {
    return null;
  }
}

/**
 * Whether a rule covers an image. The pattern is tried against the image's
 * name and its file's path, each from any `/` on, so `base/*` finds both
 * `registry.local/base/ubi9:1` and `images/base/ubi9.tar`.
 */
export function ruleMatches(pattern: string, name: string | null, fileName: string): boolean {
  const matcher = compiled(pattern);
  if (!matcher) return false;
  const parsed = name ? parseImageName(name) : null;
  const subjects = [fileName, name ?? "", parsed?.repository ?? ""].filter(Boolean);
  return subjects.some((subject) => {
    const parts = subject.split("/");
    return parts.some((_, index) => matcher.test(parts.slice(index).join("/")));
  });
}

/** Where an image from an archive most likely belongs on this registry. */
export function suggestTarget(
  name: string | null,
  fileName: string,
  connection: Pick<RegistryConnection, "host" | "namespace" | "rules">,
): { repository: string; tag: string; rule: RegistryRule | null } {
  const parsed = name ? parseImageName(name) : null;
  const tag = parsed?.tag ?? "latest";
  const base =
    parsed?.repository.split("/").at(-1) ||
    (fileName.split("/").at(-1) ?? "")
      .toLowerCase()
      .replace(/\.(tar|tgz|tzst|oci)(\.\w+)?$/, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
    "image";

  const rule = connection.rules.find((entry) => ruleMatches(entry.pattern, name, fileName)) ?? null;
  if (rule) return { repository: `${rule.namespace}/${base}`, tag, rule };
  // An image already named for this registry goes where it says.
  if (parsed?.repository && parsed.host === connection.host) {
    return { repository: parsed.repository, tag, rule: null };
  }
  const repository = connection.namespace
    ? `${connection.namespace}/${base}`
    : parsed?.repository || base;
  return { repository, tag, rule: null };
}

// ---------------------------------------------------------------------------
// Browsing

export const registryRepositoriesInputSchema = z.object({
  connection: z.string().min(1),
  /** A Quay organization or the first part of the names wanted; empty for everything. */
  namespace: z.string().trim().max(200).default(""),
});

export const registryRepositoryInputSchema = z.object({
  connection: z.string().min(1),
  repository: z.string().min(1).max(255).regex(REPOSITORY, REPOSITORY_RULE),
});

export const registryImageInputSchema = registryRepositoryInputSchema.extend({
  /** A tag or a digest. */
  reference: z
    .string()
    .regex(
      /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,127}|[a-z0-9]+:[a-f0-9]{32,128})$/,
      "Not a tag or digest.",
    ),
});

export interface RegistryRepository {
  readonly name: string;
  readonly description: string | null;
  /** Null when the registry does not say. */
  readonly isPublic: boolean | null;
  readonly modifiedAt: string | null;
}

export interface RegistryRepositories {
  readonly repositories: ReadonlyArray<RegistryRepository>;
  /** Organizations this sign in belongs to, when the registry says. */
  readonly namespaces: ReadonlyArray<string>;
  /** There are more than were read. */
  readonly truncated: boolean;
  /** Why the list may be short or empty, in a sentence. */
  readonly note: string | null;
}

export interface RegistryTag {
  readonly name: string;
  readonly digest: string | null;
  readonly size: number | null;
  readonly modifiedAt: string | null;
  readonly expiresAt: string | null;
}

export interface RegistryTags {
  readonly tags: ReadonlyArray<RegistryTag>;
  /** Whether digests, sizes and dates came with the tags, as Quay's do. */
  readonly detailed: boolean;
  readonly truncated: boolean;
}

export interface RegistryLayer {
  readonly digest: string;
  readonly size: number;
  /** The instruction that made it. */
  readonly createdBy: string | null;
}

export interface RegistryPlatformImage {
  readonly platform: string;
  readonly digest: string;
  readonly size: number;
  readonly createdAt: string | null;
  readonly user: string | null;
  readonly workingDir: string | null;
  readonly entrypoint: ReadonlyArray<string>;
  readonly command: ReadonlyArray<string>;
  readonly env: ReadonlyArray<string>;
  readonly ports: ReadonlyArray<string>;
  readonly labels: Readonly<Record<string, string>>;
  readonly layers: ReadonlyArray<RegistryLayer>;
}

export interface RegistryImage {
  /** `quay.io/org/app` */
  readonly name: string;
  readonly digest: string;
  readonly mediaType: string;
  readonly platforms: ReadonlyArray<RegistryPlatformImage>;
}
