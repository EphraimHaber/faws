/** Saved package registries, the packages waiting to be published, and looking around. */
import {
  packageDetailsInputSchema,
  packagePublishSchema,
  packageRegistryInputSchema,
  packageSearchInputSchema,
  type PackageRegistry,
  type PackageRegistryValues,
} from "@faws/contracts";
import { providerProcedure, router } from "@faws/kit/server";
import { z } from "zod";

import { PackageRegistryNotFoundError } from "../errors.ts";
import { packageRegistries, registryPasswords } from "../stores.ts";
import { packageClient, savedPackageClient } from "./client.ts";
import { cancelPublishes, discardPackages, listPublishes, startPublishes } from "./publishes.ts";
import { listStaged } from "./staging.ts";

const packageProcedure = providerProcedure("registry");
const idInput = z.object({ id: z.string().min(1) });

async function save(input: PackageRegistryValues): Promise<PackageRegistry> {
  const existing = input.id ? await packageRegistries().get(input.id) : null;
  if (input.id && !existing) throw new PackageRegistryNotFoundError();
  const at = new Date().toISOString();
  const registry: PackageRegistry = {
    id: existing?.id ?? crypto.randomUUID(),
    name: input.name,
    ecosystem: input.ecosystem,
    url: input.url,
    uploadUrl: input.ecosystem === "pypi" ? input.uploadUrl : "",
    username: input.username,
    holdsCratesIo: input.ecosystem === "cargo" && input.holdsCratesIo,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  if (input.token) await registryPasswords().write(registry.id, input.token);
  else if (input.clearToken) await registryPasswords().remove(registry.id);
  await packageRegistries().put(registry);
  return registry;
}

export const packagesRouter = router({
  save: packageProcedure
    .meta({ effect: "local" })
    .input(packageRegistryInputSchema)
    .mutation(({ input }) => save(input)),

  remove: packageProcedure
    .meta({ effect: "local" })
    .input(idInput)
    .mutation(async ({ input }) => {
      await packageRegistries().remove(input.id);
      await registryPasswords().remove(input.id);
      return { ok: true } as const;
    }),

  /** Ids of the saved registries with a stored token; never the token. */
  withToken: packageProcedure.query(() => registryPasswords().ids()),

  test: packageProcedure
    .meta({ effect: "local" })
    .input(packageRegistryInputSchema)
    .mutation(async ({ input }) => {
      const stored =
        input.id && !input.clearToken ? await registryPasswords().read(input.id) : null;
      return packageClient({ registry: input, token: input.token || stored }).probe();
    }),

  search: packageProcedure
    .input(packageSearchInputSchema)
    .query(async ({ input, signal }) =>
      (await savedPackageClient(input.registry, signal)).search(input.query),
    ),

  details: packageProcedure
    .input(packageDetailsInputSchema)
    .query(async ({ input, signal }) =>
      (await savedPackageClient(input.registry, signal)).details(input.name, input.version),
    ),

  staged: packageProcedure.query(() => listStaged()),

  discard: packageProcedure
    .meta({ effect: "local" })
    .input(z.object({ ids: z.array(z.string().min(1)).max(100_000) }))
    .mutation(async ({ input }) => {
      await discardPackages(input.ids);
      return { ok: true } as const;
    }),

  publishes: packageProcedure.query(() => listPublishes()),

  publish: packageProcedure
    .meta({ effect: "write", operation: "registry:publish-package" })
    .input(packagePublishSchema)
    .mutation(({ input }) => startPublishes(input)),

  cancel: packageProcedure
    .meta({ effect: "local" })
    .input(z.object({ registry: z.string().min(1) }))
    .mutation(({ input }) => {
      cancelPublishes(input.registry);
      return { ok: true } as const;
    }),
});
