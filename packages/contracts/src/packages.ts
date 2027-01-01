/**
 * Saved package registries, the packages waiting to be published and what a
 * registry says it holds. One shape for npm, Cargo and PyPI, so the pages
 * never branch on the ecosystem to draw a row.
 *
 * As with container registries, a record never carries its token.
 */
import type { ErrorCause } from "@faws/kit";
import { z } from "zod";

export const PACKAGE_ECOSYSTEMS = ["npm", "cargo", "pypi"] as const;
export type PackageEcosystem = (typeof PACKAGE_ECOSYSTEMS)[number];

export const PACKAGE_ECOSYSTEM_LABELS: Record<PackageEcosystem, string> = {
  npm: "npm",
  cargo: "Cargo",
  pypi: "PyPI",
};

/** Each ecosystem's own public registry, offered as the starting address. */
export const PUBLIC_PACKAGE_REGISTRIES: Record<PackageEcosystem, string> = {
  npm: "https://registry.npmjs.org",
  cargo: "https://index.crates.io",
  pypi: "https://pypi.org/simple/",
};

export interface PackageRegistry {
  readonly id: string;
  readonly name: string;
  readonly ecosystem: PackageEcosystem;
  /** npm's registry, Cargo's sparse index, or PyPI's simple index. */
  readonly url: string;
  /** Where PyPI uploads go; empty works it out from the index address. */
  readonly uploadUrl: string;
  /** Empty signs in with the token alone. */
  readonly username: string;
  /**
   * Cargo: crates.io dependencies are in this registry too, so a published
   * crate looks for them here. Off, they stay on crates.io as cargo has it.
   */
  readonly holdsCratesIo: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const packageRegistrySchema: z.ZodType<PackageRegistry, unknown> = z.object({
  id: z.string().min(1),
  name: z.string().min(1).catch("Unnamed"),
  ecosystem: z.enum(PACKAGE_ECOSYSTEMS),
  url: z.string().min(1),
  uploadUrl: z.string().catch(""),
  username: z.string().catch(""),
  holdsCratesIo: z.boolean().catch(false),
  createdAt: z.string().catch(""),
  updatedAt: z.string().catch(""),
});

/** Parses entry by entry, so one broken record costs only itself. */
export const packageRegistryListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = packageRegistrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );

function isWebAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

const address = z
  .string()
  .trim()
  .max(2048)
  // Cargo's own configuration writes a sparse index this way.
  .transform((value) => value.replace(/^sparse\+/i, ""));

/** The token is write only, exactly as a container registry's password is. */
export const packageRegistryInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Give the registry a name.").max(64),
  ecosystem: z.enum(PACKAGE_ECOSYSTEMS),
  url: address.refine(
    isWebAddress,
    "Enter a full address starting with https://, without a user name or password in it.",
  ),
  uploadUrl: address
    .refine((value) => value === "" || isWebAddress(value), "Enter a full address, or leave it.")
    .default(""),
  username: z
    .string()
    .trim()
    .max(256)
    .refine((value) => !value.includes(":"), "A user name cannot contain a colon.")
    .default(""),
  token: z.string().trim().max(16_384).optional(),
  clearToken: z.boolean().default(false),
  holdsCratesIo: z.boolean().default(false),
});
export type PackageRegistryInput = z.input<typeof packageRegistryInputSchema>;
export type PackageRegistryValues = z.output<typeof packageRegistryInputSchema>;

export type PackageRegistryOp =
  | { readonly op: "save"; readonly registry: PackageRegistry }
  | { readonly op: "remove"; readonly id: string };

export function applyPackageRegistryOp(
  current: ReadonlyArray<PackageRegistry>,
  op: PackageRegistryOp,
): PackageRegistry[] {
  if (op.op === "remove") return current.filter((entry) => entry.id !== op.id);
  return [...current.filter((entry) => entry.id !== op.registry.id), op.registry];
}

export interface PackageRegistryProbe {
  readonly signedIn: boolean;
  /** The account's name, when the registry says. */
  readonly account: string | null;
  /** Something true but worth knowing, such as a token it has no way to check. */
  readonly note: string | null;
}

// ---------------------------------------------------------------------------
// Publishing

/** A package found in something dropped, held until it is published or removed. */
export interface StagedPackage {
  readonly id: string;
  readonly ecosystem: PackageEcosystem;
  readonly name: string;
  readonly version: string;
  /** PyPI tells a wheel from a source archive; a version usually has several files. */
  readonly kind: "tarball" | "crate" | "wheel" | "sdist";
  readonly fileName: string;
  /** Where it was found: `mirror.zip/npm/left-pad-1.3.0.tgz`. */
  readonly path: string;
  readonly size: number;
  readonly description: string | null;
  readonly addedAt: string;
}

export interface SkippedFile {
  readonly path: string;
  readonly reason: string;
}

export interface PackageDrop {
  readonly packages: ReadonlyArray<StagedPackage>;
  readonly skipped: ReadonlyArray<SkippedFile>;
}

export const packagePublishSchema = z.object({
  items: z
    .array(z.object({ package: z.string().min(1), registry: z.string().min(1) }))
    .min(1)
    .max(20_000),
});
export type PackagePublishValues = z.output<typeof packagePublishSchema>;

export interface PackagePublish {
  readonly id: string;
  readonly package: string;
  readonly registry: string;
  readonly ecosystem: PackageEcosystem;
  readonly name: string;
  readonly version: string;
  readonly fileName: string;
  /** `exists`: that version was already there, so nothing was sent. */
  readonly status: "queued" | "running" | "done" | "exists" | "failed" | "cancelled";
  readonly error: ErrorCause | null;
  readonly finishedAt: string | null;
}

// ---------------------------------------------------------------------------
// Browsing

export const packageSearchInputSchema = z.object({
  registry: z.string().min(1),
  query: z.string().trim().max(214).default(""),
});

/** Names go into addresses, so only what any of the three allows gets through. */
const PACKAGE_NAME = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9_][A-Za-z0-9._~-]*$/;

export const packageDetailsInputSchema = z.object({
  registry: z.string().min(1),
  name: z.string().min(1).max(214).regex(PACKAGE_NAME, "Not a package name."),
  /** Which version to describe in full; the newest when left out. */
  version: z.string().max(256).optional(),
});

export interface PackageSummary {
  readonly name: string;
  readonly version: string | null;
  readonly description: string | null;
  readonly modifiedAt: string | null;
}

export interface PackageSearch {
  readonly packages: ReadonlyArray<PackageSummary>;
  /** How many match in all, when the registry says. */
  readonly total: number | null;
  /** Why the list may be short or empty, in a sentence. */
  readonly note: string | null;
}

export interface PackageVersion {
  readonly version: string;
  readonly publishedAt: string | null;
  readonly size: number | null;
  /** npm's dist-tags on it, such as `latest`. */
  readonly tags: ReadonlyArray<string>;
  /** Yanked or deprecated, with the reason when one was given. */
  readonly withdrawn: string | null;
}

export interface PackageFile {
  readonly name: string;
  readonly size: number | null;
  readonly digest: string | null;
}

export interface PackageDependency {
  readonly name: string;
  readonly range: string;
  /** `dev`, `peer`, `optional`, `build`, a target or a marker; null for an ordinary one. */
  readonly kind: string | null;
}

export interface PackageDetails {
  readonly name: string;
  readonly ecosystem: PackageEcosystem;
  readonly description: string | null;
  readonly license: string | null;
  readonly homepage: string | null;
  readonly repository: string | null;
  readonly versions: ReadonlyArray<PackageVersion>;
  /** The version asked for, or the newest. */
  readonly selected: {
    readonly version: string;
    readonly files: ReadonlyArray<PackageFile>;
    /** Null when the registry does not say. */
    readonly dependencies: ReadonlyArray<PackageDependency> | null;
    /** The Node, Rust or Python it asks for. */
    readonly requires: string | null;
    /** The command that installs it from this registry. */
    readonly install: string;
  } | null;
}
