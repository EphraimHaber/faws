/** The public keys in `~/.ssh`. Private keys are only looked for, never opened. */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { parsePublicKey, type SshKeyFile } from "@faws/contracts";

export async function listSshKeyFiles(
  dir = path.join(os.homedir(), ".ssh"),
): Promise<SshKeyFile[]> {
  const names = await fs.readdir(dir).catch((): string[] => []);
  const found = await Promise.all(
    names
      .filter((name) => name.endsWith(".pub"))
      .toSorted()
      .map(async (name): Promise<SshKeyFile | null> => {
        const file = path.join(dir, name);
        const publicKey = (await fs.readFile(file, "utf8").catch(() => "")).trim();
        if (!parsePublicKey(publicKey)) return null;
        const identityFile = file.slice(0, -".pub".length);
        return {
          file,
          publicKey,
          identityFile: names.includes(path.basename(identityFile)) ? identityFile : "",
        };
      }),
  );
  return found.filter((entry) => entry !== null);
}
