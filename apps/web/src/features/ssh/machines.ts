import type { SshMachine } from "@faws/contracts";
import * as React from "react";

import type { ExecTarget } from "~/lib/terminal/handshake";
import { scopeOf } from "~/lib/terminal/handshake";
import type { TerminalSession } from "~/lib/terminal/sessions-model";
import { useSettings } from "~/stores/settings";

/** Saved SSH machines, by name. They ride the settings snapshot, so every window has them. */
export function useSshMachines(): SshMachine[] {
  const machines = useSettings((state) => state.settings.ssh.machines);
  return React.useMemo(
    () => [...machines].toSorted((a, b) => a.name.localeCompare(b.name)),
    [machines],
  );
}

/** What opening a shell on a saved machine sends. */
export function machineTarget(machine: SshMachine): ExecTarget {
  return {
    kind: "ssh",
    name: machine.name,
    transport:
      machine.jump.length > 0
        ? { via: "jump", host: machine.host, jump: [...machine.jump] }
        : { via: "direct", host: machine.host },
    ...(machine.user ? { user: machine.user } : {}),
    ...(machine.port === 22 ? {} : { port: machine.port }),
  };
}

/** `user@host:port`, as someone would type it after `ssh`. */
export function machineAddress(machine: Pick<SshMachine, "host" | "user" | "port">): string {
  const user = machine.user ? `${machine.user}@` : "";
  const port = machine.port === 22 ? "" : `:${machine.port}`;
  return `${user}${machine.host}${port}`;
}

/** The open SSH sessions to this machine, matched on the host a session was opened to. */
export function sessionsOn(
  machine: SshMachine,
  sessions: ReadonlyArray<TerminalSession>,
): TerminalSession[] {
  const scope = scopeOf(machineTarget(machine));
  return sessions.filter((session) => session.kind === "ssh" && session.scope === scope);
}
