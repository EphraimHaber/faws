/**
 * Saved registries, the archives waiting to be pushed and the pushes
 * themselves. Everything but a push edits only this app's own state, so the
 * write switches do not apply to it.
 */
import {
  imagePushSchema,
  registryConnectionIdSchema,
  registryConnectionInputSchema,
  registryImageInputSchema,
  registryRepositoriesInputSchema,
  registryRepositoryInputSchema,
  registryRulesInputSchema,
  type RegistryConnection,
  type RegistryConnectionValues,
  type RegistryCredentialSummary,
  type RegistryProbe,
} from "@faws/contracts";
import { createLogger, providerProcedure, router } from "@faws/kit/server";
import { z } from "zod";

import { listArchives } from "./archives.ts";
import { inspectImage, listRepositories, listTags } from "./browse.ts";
import { RegistryClient } from "./client.ts";
import { RegistryConnectionNotFoundError } from "./errors.ts";
import { cancelPush, discardWithPushes, listPushes, startPush } from "./pushes.ts";
import { packagesRouter } from "./packages/packages.router.ts";
import { apiTokenKey, registryConnections, registryPasswords } from "./stores.ts";

const log = createLogger("registry-connections");

const registryProcedure = providerProcedure("registry");
const idInput = z.object({ id: z.string().min(1) });

async function saveRegistry(input: RegistryConnectionValues): Promise<RegistryConnection> {
  const existing = input.id ? await registryConnections().get(input.id) : null;
  if (input.id && !existing) throw new RegistryConnectionNotFoundError();
  const at = new Date().toISOString();
  const connection: RegistryConnection = {
    id: existing?.id ?? crypto.randomUUID(),
    name: input.name,
    host: input.host,
    namespace: input.namespace,
    username: input.username,
    plainHttp: input.plainHttp,
    rules: existing?.rules ?? [],
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  if (input.password) await registryPasswords().write(connection.id, input.password);
  else if (input.clearPassword) await registryPasswords().remove(connection.id);
  const tokenKey = apiTokenKey(connection.id);
  if (input.apiToken) await registryPasswords().write(tokenKey, input.apiToken);
  else if (input.clearApiToken) await registryPasswords().remove(tokenKey);
  await registryConnections().put(connection);
  return connection;
}

/** Signs in with what is in the form, falling back to the stored password when it is blank. */
async function probeRegistry(input: RegistryConnectionValues): Promise<RegistryProbe> {
  const stored = input.id && !input.clearPassword ? await registryPasswords().read(input.id) : null;
  const storedToken =
    input.id && !input.clearApiToken ? await registryPasswords().read(apiTokenKey(input.id)) : null;
  const apiToken = input.apiToken || storedToken;
  const client = new RegistryClient(
    { connection: input, password: input.password || stored, apiToken },
    null,
  );
  const probe = await client.ping();
  if (probe.quay && apiToken) await client.quayApi("user/");
  return probe;
}

export const registryRouter = router({
  packages: packagesRouter,

  /** Which saved registries have a stored password; never the password. */
  credentials: registryProcedure.query(async (): Promise<RegistryCredentialSummary[]> => {
    const withPassword = new Set(await registryPasswords().ids());
    const connections = await registryConnections().list();
    return connections.map(({ id }) => ({
      id,
      hasPassword: withPassword.has(id),
      hasApiToken: withPassword.has(apiTokenKey(id)),
    }));
  }),

  save: registryProcedure
    .meta({ effect: "local" })
    .input(registryConnectionInputSchema)
    .mutation(async ({ input }) => {
      const connection = await saveRegistry(input);
      log.info({ id: connection.id, host: connection.host }, "registry saved");
      return connection;
    }),

  remove: registryProcedure
    .meta({ effect: "local" })
    .input(registryConnectionIdSchema)
    .mutation(async ({ input }) => {
      await registryConnections().remove(input.id);
      await registryPasswords().remove(input.id);
      await registryPasswords().remove(apiTokenKey(input.id));
      return { ok: true } as const;
    }),

  test: registryProcedure
    .meta({ effect: "local" })
    .input(registryConnectionInputSchema)
    .mutation(({ input }) => probeRegistry(input)),

  /** Which images go where on this registry, for the push page's suggestions. */
  saveRules: registryProcedure
    .meta({ effect: "local" })
    .input(registryRulesInputSchema)
    .mutation(async ({ input }) => {
      const existing = await registryConnections().get(input.id);
      if (!existing) throw new RegistryConnectionNotFoundError();
      const connection = { ...existing, rules: input.rules, updatedAt: new Date().toISOString() };
      await registryConnections().put(connection);
      return connection;
    }),

  repositories: registryProcedure
    .input(registryRepositoriesInputSchema)
    .query(({ input, signal }) => listRepositories(input, signal)),

  tags: registryProcedure
    .input(registryRepositoryInputSchema)
    .query(({ input, signal }) => listTags(input, signal)),

  image: registryProcedure
    .input(registryImageInputSchema)
    .query(({ input, signal }) => inspectImage(input, signal)),

  archives: registryProcedure.query(() => listArchives()),

  discardArchive: registryProcedure
    .meta({ effect: "local" })
    .input(idInput)
    .mutation(async ({ input }) => {
      await discardWithPushes(input.id);
      return { ok: true } as const;
    }),

  pushes: registryProcedure.query(() => listPushes()),

  push: registryProcedure
    .meta({ effect: "write", operation: "registry:push" })
    .input(imagePushSchema)
    .mutation(({ input }) => startPush(input)),

  cancelPush: registryProcedure
    .meta({ effect: "local" })
    .input(idInput)
    .mutation(({ input }) => {
      cancelPush(input.id);
      return { ok: true } as const;
    }),
});
