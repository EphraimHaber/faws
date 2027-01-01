/** Packages being published, in the background and reported on by polling. */
import type { PackagePublish, PackagePublishValues, StagedPackage } from "@faws/contracts";
import { DomainError, type ErrorCause } from "@faws/kit";
import { assertMutable } from "@faws/kit/guard";
import { createLogger } from "@faws/kit/server";

import { PackageFileError, PackageRegistryNotFoundError, RegistryAuthError } from "../errors.ts";
import { packageRegistries } from "../stores.ts";
import { crateDependencies } from "./cargo.ts";
import { type PackageClient, savedPackageClient } from "./client.ts";
import { discardAllStaged, discardStaged, findStaged, type HeldPackage } from "./staging.ts";
import { compareVersions } from "./versions.ts";

const log = createLogger("package-publish");

/** Packages sent at once to one registry. */
const PARALLEL = 4;
const KEEP_FINISHED = 40_000;

interface Job {
  view: PackagePublish;
  readonly controller: AbortController;
}

const jobs = new Map<string, Job>();

export function listPublishes(): PackagePublish[] {
  return [...jobs.values()].map((job) => job.view);
}

export async function startPublishes(input: PackagePublishValues): Promise<PackagePublish[]> {
  assertMutable("registry:publish-package");
  const batches = new Map<string, HeldPackage[]>();
  for (const item of input.items) {
    const held = findStaged(item.package);
    batches.set(item.registry, [...(batches.get(item.registry) ?? []), held]);
  }
  for (const [id, packages] of batches) {
    const registry = await packageRegistries().get(id);
    if (!registry) throw new PackageRegistryNotFoundError();
    const stranger = packages.find((held) => held.view.ecosystem !== registry.ecosystem);
    if (stranger) {
      throw new PackageFileError(
        `${stranger.view.name} cannot go to ${registry.name}, which is for other packages.`,
      );
    }
  }

  const started: PackagePublish[] = [];
  for (const [registry, packages] of batches) {
    // One switch for the batch: stopping one stops what has not been sent yet.
    const controller = new AbortController();
    const client = await savedPackageClient(registry, controller.signal);
    const chains = inOrder(packages).map((chain) =>
      chain.map((held) => ({ held, job: enqueue(held.view, registry, controller) })),
    );
    started.push(...chains.flat().map(({ job }) => job.view));
    void run(chains, client, controller);
  }
  forgetOldest();
  return started;
}

function enqueue(staged: StagedPackage, registry: string, controller: AbortController): Job {
  for (const [id, job] of jobs) {
    // A second try replaces the first one's outcome.
    if (job.view.package !== staged.id || job.view.registry !== registry) continue;
    if (job.view.finishedAt === null) {
      throw new PackageFileError(`${staged.name} ${staged.version} is already on its way there.`);
    }
    jobs.delete(id);
  }
  const job: Job = {
    view: {
      id: crypto.randomUUID(),
      package: staged.id,
      registry,
      ecosystem: staged.ecosystem,
      name: staged.name,
      version: staged.version,
      fileName: staged.fileName,
      status: "queued",
      error: null,
      finishedAt: null,
    },
    controller,
  };
  jobs.set(job.view.id, job);
  return job;
}

type Chain = ReadonlyArray<{ readonly held: HeldPackage; readonly job: Job }>;

async function run(
  chains: readonly Chain[],
  client: PackageClient,
  controller: AbortController,
): Promise<void> {
  const queue = [...chains];
  let refused: ErrorCause | null = null;
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let chain = queue.shift(); chain; chain = queue.shift()) {
        for (const { held, job } of chain) {
          if (controller.signal.aborted) {
            finish(job, { status: "cancelled" });
            continue;
          }
          // A refused sign in will be refused a thousand times over, and may lock the account.
          if (refused) {
            finish(job, { status: "failed", error: refused });
            continue;
          }
          job.view = { ...job.view, status: "running" };
          try {
            finish(job, { status: await client.publish(held) });
          } catch (err) {
            if (controller.signal.aborted) {
              finish(job, { status: "cancelled" });
              continue;
            }
            const error = causeOf(err);
            if (err instanceof RegistryAuthError && err.wholeAccount) refused = error;
            finish(job, { status: "failed", error });
            log.warn({ err, package: `${job.view.name}@${job.view.version}` }, "publish failed");
          }
        }
      }
    }),
  );
}

/**
 * Splits a batch into chains that run side by side, each in order. Versions of
 * one package go oldest first, so what is newest ends up newest. Crates go one
 * at a time after the crates they need, since a registry may turn away one
 * whose dependencies it does not have.
 */
export function inOrder(packages: readonly HeldPackage[]): HeldPackage[][] {
  const chains = new Map<string, HeldPackage[]>();
  const oldestFirst = packages.toSorted((a, b) => compareVersions(a.view.version, b.view.version));
  for (const held of oldestFirst) {
    const key = held.view.ecosystem === "cargo" ? "" : held.view.name;
    chains.set(key, [...(chains.get(key) ?? []), held]);
  }
  const crates = chains.get("");
  if (crates) chains.set("", dependenciesFirst(crates));
  return [...chains.values()];
}

function dependenciesFirst(crates: readonly HeldPackage[]): HeldPackage[] {
  const byName = new Map<string, HeldPackage[]>();
  for (const held of crates) {
    byName.set(held.view.name, [...(byName.get(held.view.name) ?? []), held]);
  }
  const out: HeldPackage[] = [];
  const seen = new Set<string>();
  // By hand rather than recursively: a chain of crates can be deeper than the stack.
  const visit = (start: string) => {
    const stack: Array<{ name: string; needs: string[] }> = [];
    const enter = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      const needs = (byName.get(name) ?? []).flatMap((held) =>
        held.source.ecosystem === "cargo" ? crateDependencies(held.source.manifest) : [],
      );
      stack.push({ name, needs: needs.filter((need) => byName.has(need)) });
    };
    enter(start);
    for (let top = stack.at(-1); top; top = stack.at(-1)) {
      const next = top.needs.shift();
      if (next !== undefined) {
        enter(next);
        continue;
      }
      out.push(...(byName.get(top.name) ?? []));
      stack.pop();
    }
  };
  for (const name of byName.keys()) visit(name);
  return out;
}

function finish(job: Job, patch: Partial<PackagePublish>): void {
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

/** Stops everything still going to a registry. */
export function cancelPublishes(registry: string): void {
  for (const job of jobs.values()) {
    if (job.view.registry === registry && job.view.finishedAt === null) job.controller.abort();
  }
}

/** Removes packages with what became of them; one being sent right now stays. */
export async function discardPackages(ids: readonly string[]): Promise<void> {
  const wanted = new Set(ids);
  for (const [id, job] of jobs) {
    if (!wanted.has(job.view.package)) continue;
    if (job.view.finishedAt === null) wanted.delete(job.view.package);
    else jobs.delete(id);
  }
  await discardStaged([...wanted]);
}

export async function closePackagePublishes(): Promise<void> {
  for (const job of jobs.values()) job.controller.abort();
  jobs.clear();
  await discardAllStaged();
}
