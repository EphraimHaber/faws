import { z } from "zod";

/**
 * SSH machines saved in the app.
 *
 * A machine is an address and how to reach it: a host (or a `Host` alias from
 * ~/.ssh/config), a login, a port and an optional jump chain. No key or
 * password is ever part of it: authentication stays with ssh-agent and the
 * keys ~/.ssh already holds, because this record lives in the settings file
 * that every window reads.
 */

const MAX_JUMPS = 8;

/** One `[user@]host[:port]` hop, as ssh's own `ProxyJump` writes it. */
const jumpEntry = z.string().trim().min(1).max(300);

export const sshMachineSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  host: z.string().trim().min(1).max(255),
  /** Empty means "let ~/.ssh/config decide", then the local username. */
  user: z.string().trim().max(64).catch(""),
  port: z.number().int().min(1).max(65535).catch(22),
  /** Outermost hop first. Empty uses whatever ProxyJump ~/.ssh/config gives the host. */
  jump: z.array(jumpEntry).max(MAX_JUMPS).catch([]),
  /** Free text: what the box is for, who owns it. */
  notes: z.string().max(2000).catch(""),
});

export type SshMachine = z.infer<typeof sshMachineSchema>;

/**
 * Parsed one entry at a time, so one unreadable machine costs only itself
 * rather than the whole list.
 */
export const sshMachineListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = sshMachineSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );

/** Splits `a, b c` into hops; commas and spaces both separate, as people type them. */
export function parseJumpList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The add and edit form. `jump` is the text box; `parseJumpList` turns it into hops. */
export const sshMachineFormSchema = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(120),
  host: z
    .string()
    .trim()
    .min(1, "Enter a hostname, an address, or a Host from your ~/.ssh/config.")
    .max(255),
  user: z.string().trim().max(64).default(""),
  port: z.coerce.number().int().min(1, "Between 1 and 65535.").max(65535, "Between 1 and 65535."),
  jump: z
    .string()
    .trim()
    .max(2000)
    .default("")
    .refine((text) => parseJumpList(text).length <= MAX_JUMPS, `At most ${MAX_JUMPS} jump hosts.`),
  notes: z.string().max(2000).default(""),
});

export type SshMachineFormInput = z.input<typeof sshMachineFormSchema>;
export type SshMachineFormValues = z.output<typeof sshMachineFormSchema>;

/** What `exec.machines.save` takes: the form's values, plus the id when editing. */
export const sshMachineInputSchema = sshMachineSchema.omit({ id: true }).extend({
  id: z.string().min(1).max(64).optional(),
  user: z.string().trim().max(64),
  port: z.number().int().min(1).max(65535),
  jump: z.array(jumpEntry).max(MAX_JUMPS),
  notes: z.string().max(2000),
});

export type SshMachineInput = z.infer<typeof sshMachineInputSchema>;

export const sshMachineOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("save"), machine: sshMachineSchema }),
  z.object({ op: z.literal("remove"), id: z.string().min(1) }),
]);

export type SshMachineOp = z.infer<typeof sshMachineOpSchema>;

/** Applies one op to the stored list, replacing an entry with the same id in place. */
export function applySshMachineOp(
  current: ReadonlyArray<SshMachine>,
  op: SshMachineOp,
): SshMachine[] {
  if (op.op === "remove") return current.filter((entry) => entry.id !== op.id);
  const index = current.findIndex((entry) => entry.id === op.machine.id);
  if (index === -1) return [...current, op.machine];
  return current.map((entry, at) => (at === index ? op.machine : entry));
}
