import { z } from "zod";

/**
 * SSH keys saved in the app: the public half, and where the private one is.
 *
 * The public key is what gets put on a machine. The private key itself is
 * never read or stored here; only its path is, for the tools that open the
 * connection. Without one they fall back to ssh-agent.
 */

const KEY_TYPE =
  /^(?:ssh-(?:rsa|ed25519)|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)$/;

export interface PublicKey {
  readonly type: string;
  /** The base64 part, which is what makes two keys the same key. */
  readonly blob: string;
  readonly comment: string;
}

/** Reads one `type base64 comment` line, or null when it is not a public key. */
export function parsePublicKey(text: string): PublicKey | null {
  const line = text.trim();
  if (/[\r\n]/.test(line)) return null;
  const [type = "", blob = "", ...comment] = line.split(/\s+/);
  if (!KEY_TYPE.test(type) || !/^[A-Za-z0-9+/]{40,}={0,2}$/.test(blob)) return null;
  // The blob repeats the type after a four byte length, so a cut or mixed up
  // paste is caught here rather than by a machine that refuses the key.
  let decoded: string;
  try {
    decoded = atob(blob);
  } catch {
    return null;
  }
  if (decoded.slice(4, 4 + type.length) !== type) return null;
  return { type, blob, comment: comment.join(" ") };
}

/** Every public key found in a longer text, such as an authorized_keys file or cloud-init data. */
export function findPublicKeys(text: string): string[] {
  const found = text.match(/(?:ssh-|ecdsa-|sk-)[\w@.-]+[ \t]+[A-Za-z0-9+/]{40,}={0,2}[^\r\n"']*/g);
  return (found ?? []).map((line) => line.trim()).filter((line) => parsePublicKey(line) !== null);
}

function publicKeyProblem(text: string): string {
  if (/PRIVATE KEY/.test(text)) {
    return "That is the private key. Paste the public one, from the file ending in .pub.";
  }
  return "Not an SSH public key. It starts with its type, such as ssh-ed25519.";
}

export const sshPublicKeySchema = z
  .string()
  .trim()
  .max(20_000)
  .superRefine((text, ctx) => {
    if (!parsePublicKey(text)) ctx.addIssue({ code: "custom", message: publicKeyProblem(text) });
  });

/** A file on this machine, absolute or under the home directory. */
export const sshIdentityFileSchema = z
  .string()
  .trim()
  .max(1024)
  .regex(/^(?:$|~[\\/]|\/|[A-Za-z]:[\\/])/, "Give the whole path, such as ~/.ssh/id_ed25519.");

export const sshKeySchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1, "Give it a name.").max(120),
  publicKey: sshPublicKeySchema,
  /** Empty leaves the private half to ssh-agent. */
  identityFile: sshIdentityFileSchema.catch(""),
});

export type SshKey = z.infer<typeof sshKeySchema>;

/** One at a time, so an unreadable key costs only itself. */
export const sshKeyListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const parsed = sshKeySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  );

export const sshKeyFormSchema = sshKeySchema
  .omit({ id: true })
  .extend({ identityFile: sshIdentityFileSchema.default("") });

export const sshKeyInputSchema = sshKeyFormSchema.extend({ id: z.string().min(1).optional() });

export const sshKeyOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("save"), key: sshKeySchema }),
  z.object({ op: z.literal("remove"), id: z.string().min(1) }),
  z.object({ op: z.literal("default"), id: z.string().min(1) }),
]);

export type SshKeyOp = z.infer<typeof sshKeyOpSchema>;

export interface SshKeyring {
  readonly keys: SshKey[];
  /** The id of the key used where none was picked; empty with no keys saved. */
  readonly defaultKey: string;
}

/** Applies one op. With any key saved, one of them is always the default. */
export function applySshKeyOp(current: SshKeyring, op: SshKeyOp): SshKeyring {
  let { keys, defaultKey } = current;
  if (op.op === "default") defaultKey = op.id;
  else if (op.op === "remove") keys = keys.filter((key) => key.id !== op.id);
  else if (keys.some((key) => key.id === op.key.id)) {
    keys = keys.map((key) => (key.id === op.key.id ? op.key : key));
  } else keys = [...keys, op.key];
  return { keys, defaultKey: defaultSshKey({ keys, defaultKey })?.id ?? "" };
}

export function defaultSshKey(keyring: SshKeyring): SshKey | null {
  return keyring.keys.find((key) => key.id === keyring.defaultKey) ?? keyring.keys[0] ?? null;
}

/** A public key in `~/.ssh` that could be saved. */
export interface SshKeyFile {
  readonly file: string;
  readonly publicKey: string;
  /** The private key beside it, or empty when there is none. */
  readonly identityFile: string;
}
