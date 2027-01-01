import { randomUUID } from "node:crypto";

import { sshKeyInputSchema, sshMachineInputSchema } from "@faws/contracts";
import { listExecTargets, listSshHosts, readSshConfig } from "@faws/core";
import { z } from "zod";

import { guard, publicProcedure, router, scopeInput } from "../../trpc/index.ts";
import { listSshKeyFiles } from "./ssh/keyFiles.ts";
import { deleteRecording, listRecordings } from "./recorder.ts";
import { listSessions, maxSessionsFromEnv, sessionFolder } from "./session.registry.ts";
import { resolveSessionPlugin } from "@faws/provider-aws/server";

import { settingsStore } from "../settings/settings.instance.ts";

/**
 * Everything about shells that is a question rather than a stream.
 *
 * `diagnostics` exists so the terminal UI can say "the Session Manager plugin
 * is not installed, here is the command" on the panel, before anyone picks a
 * target and presses Enter. Discovering a missing dependency at the moment you
 * expected a prompt is a bad way to learn it.
 */
export const execRouter = router({
  diagnostics: publicProcedure.query(() => {
    const plugin = resolveSessionPlugin();
    return {
      pluginPath: plugin.path,
      pluginSource: plugin.source,
      pluginProblem: plugin.problem,
      sshAgent: process.env["SSH_AUTH_SOCK"] !== undefined,
    };
  }),

  /** What the environment fixes, which Settings then shows rather than offers. */
  limits: publicProcedure.query(() => ({ maxSessionsFromEnv: maxSessionsFromEnv() })),

  /** EC2 instances and how each one could be reached. */
  targets: publicProcedure
    .input(scopeInput)
    .query(({ input }) => guard(() => listExecTargets(input))),

  /** Host aliases from ~/.ssh/config, for the new-session picker. */
  sshHosts: publicProcedure.query(() => listSshHosts(readSshConfig())),

  /** Public keys in ~/.ssh, for saving one without pasting it. */
  sshKeyFiles: publicProcedure.query(() => listSshKeyFiles()),

  /** Saved SSH keys, listed in the settings snapshot as the machines are. */
  keys: router({
    save: publicProcedure
      .meta({ effect: "local" })
      .input(sshKeyInputSchema)
      .mutation(({ input }) => {
        const key = { ...input, id: input.id ?? randomUUID() };
        settingsStore().applySshKey({ op: "save", key });
        return key;
      }),
    remove: publicProcedure
      .meta({ effect: "local" })
      .input(z.object({ id: z.string().min(1) }))
      .mutation(({ input }) => {
        settingsStore().applySshKey({ op: "remove", id: input.id });
        return { ok: true } as const;
      }),
    setDefault: publicProcedure
      .meta({ effect: "local" })
      .input(z.object({ id: z.string().min(1) }))
      .mutation(({ input }) => {
        settingsStore().applySshKey({ op: "default", id: input.id });
        return { ok: true } as const;
      }),
  }),

  /**
   * Saved SSH machines. They live in the settings snapshot, which every window
   * already has, so there is no query for the list: only these two writes.
   *
   * Local configuration, not a change on any machine, so read-only mode does
   * not refuse them, the same as saving an S3 endpoint.
   */
  machines: router({
    save: publicProcedure
      .meta({ effect: "local" })
      .input(sshMachineInputSchema)
      .mutation(({ input }) => {
        const machine = { ...input, id: input.id ?? randomUUID() };
        settingsStore().applySshMachine({ op: "save", machine });
        return machine;
      }),
    remove: publicProcedure
      .meta({ effect: "local" })
      .input(z.object({ id: z.string().min(1) }))
      .mutation(({ input }) => {
        settingsStore().applySshMachine({ op: "remove", id: input.id });
        return { ok: true } as const;
      }),
  }),

  /** Where a shell is right now, for offering that folder to a drop. */
  sessionFolder: publicProcedure
    .input(z.object({ sessionId: z.string().min(1) }))
    .query(({ input }) => sessionFolder(input.sessionId)),

  sessions: publicProcedure.query(() => listSessions()),

  recordings: publicProcedure.query(() => listRecordings()),

  deleteRecording: publicProcedure
    .meta({ effect: "local" })
    .input(z.object({ path: z.string().min(1) }))
    .mutation(({ input }) => {
      deleteRecording(input.path);
      return { ok: true } as const;
    }),
});
