/** Container registries on the server: saved registries, dropped archives and pushes. */
import { defineProviderServer } from "@faws/kit/server";

import { registryManifest } from "../manifest.ts";
import { registryRouter } from "./registry.router.ts";

export const registryServer = defineProviderServer({
  id: registryManifest.id,
  router: registryRouter,
});

export { receiveArchive } from "./archives.ts";
export { closePackagePublishes } from "./packages/publishes.ts";
export { receivePackages } from "./packages/staging.ts";
export { closeRegistryPushes } from "./pushes.ts";
export {
  createMemoryRegistryStores,
  type PackageRegistryStore,
  registerRegistryStores,
  type RegistryConnectionStore,
  type RegistryPasswordStore,
} from "./stores.ts";
