/** PostgreSQL on the server: saved connections, and the sql database port that browses them. */
import { defineProviderServer, registerSqlDatabase } from "@faws/kit/server";

import { postgresManifest } from "../manifest.ts";
import { postgresPort } from "./port.ts";
import { postgresRouter } from "./postgres.router.ts";

export const postgresServer = defineProviderServer({
  id: postgresManifest.id,
  router: postgresRouter,
});

export function registerPostgresSqlDatabase(): void {
  registerSqlDatabase(postgresManifest.id, postgresPort);
}

export {
  closeAllPools as closePostgresPools,
  invalidatePool as invalidatePostgresPool,
} from "./pool.ts";
export { PostgresConnectError } from "./errors.ts";
export { postgresPort } from "./port.ts";
export {
  createMemoryPostgresStores,
  registerPostgresStores,
  type PostgresConnectionStore,
  type PostgresPasswordStore,
} from "./stores.ts";
