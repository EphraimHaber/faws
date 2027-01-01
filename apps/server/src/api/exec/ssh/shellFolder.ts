/**
 * Where an SSH session's shell currently is.
 *
 * Asked of the machine when it is wanted, rather than by typing a prompt hook
 * into the shell, which would show up in front of everyone and change their
 * prompt. A second channel of one connection is a sibling of the shell: both
 * are children of the same sshd process, and on Linux a process's folder can
 * be read from `/proc`. Anywhere that does not hold the answer is null, and
 * the caller falls back to the home directory.
 *
 * It is the login shell's folder: one inside `tmux`, `sudo -i` or a further
 * `ssh` is not seen.
 */
import type { Client } from "ssh2";

/**
 * Climbs to the sshd process, then finds its child that has a terminal.
 * POSIX `sh` in a single-quoted argument, because the login shell that
 * runs it may be fish or csh; so there is no single quote in it.
 */
const SCRIPT = [
  "p=$$",
  "while [ ${p:-0} -gt 1 ]; do",
  "  read -r c < /proc/$p/comm || exit 0",
  "  case $c in sshd*) break;; esac",
  '  p=$(sed -n "s/^PPid:[^0-9]*//p" /proc/$p/status)',
  "done",
  "[ ${p:-0} -gt 1 ] || exit 0",
  // pid (name) state parent group session terminal ...
  'for s in $(sed -n "s/^\\([0-9]*\\) (.*) [A-Za-z] $p [0-9]* [0-9]* [1-9][0-9]* .*/\\1/p" /proc/[0-9]*/stat 2>/dev/null); do',
  "  readlink /proc/$s/cwd && exit 0",
  "done",
].join("\n");

/** Long enough for a far machine; past it, the drop is better off without. */
const TIMEOUT_MS = 4000;

export function shellFolder(client: Pick<Client, "exec">): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), TIMEOUT_MS);
    const settle = (folder: string | null) => {
      clearTimeout(timer);
      resolve(folder);
    };
    try {
      client.exec(`sh -c '${SCRIPT}'`, (err, channel) => {
        if (err) {
          settle(null);
          return;
        }
        const chunks: Buffer[] = [];
        channel.on("data", (chunk: Buffer) => chunks.push(chunk));
        channel.stderr.resume();
        channel.on("close", () => {
          const folder = Buffer.concat(chunks).toString("utf8").replace(/\n$/, "");
          settle(folder.startsWith("/") && !/\p{Cc}/u.test(folder) ? folder : null);
        });
      });
    } catch {
      // The connection has gone.
      settle(null);
    }
  });
}
