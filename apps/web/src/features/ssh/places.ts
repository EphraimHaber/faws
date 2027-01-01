import { useQuery } from "@tanstack/react-query";

import { machineAddress, machineTarget, useSshMachines } from "~/features/ssh/machines";
import { sshHostRef } from "~/lib/terminal/connectable";
import type { ExecTarget } from "~/lib/terminal/handshake";
import { trpc } from "~/lib/trpc";

/** Somewhere SSH can go in one click. */
export interface SshPlace {
  readonly key: string;
  readonly name: string;
  readonly address: string;
  readonly target: ExecTarget;
  readonly ref: ReturnType<typeof sshHostRef>;
}

/** The saved machines, then the `~/.ssh/config` hosts that are not among them. */
export function useSshPlaces(): SshPlace[] {
  const machines = useSshMachines();
  const hosts = useQuery(trpc.exec.sshHosts.queryOptions());
  const saved = new Set(machines.map((machine) => machine.host));
  return [
    ...machines.map((machine) => ({
      key: machine.id,
      name: machine.name,
      address: machineAddress(machine),
      target: machineTarget(machine),
      ref: sshHostRef(machine.host, machine.user),
    })),
    ...(hosts.data ?? [])
      .filter((entry) => !saved.has(entry.host))
      .map((entry) => ({
        key: `config:${entry.host}`,
        name: entry.host,
        address: entry.hostName,
        target: { kind: "ssh", transport: { via: "direct", host: entry.host } } as const,
        ref: sshHostRef(entry.host),
      })),
  ];
}
