import {
  kubeGuestLoginSchema,
  type KubeVirtualMachineInfo,
  type KubeVmKeyOutcome,
} from "@faws/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import * as React from "react";

import { Dialog } from "~/components/Dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useDisabledReason } from "~/components/WriteGuard";
import { Select } from "~/features/registry/components/Select";
import { SshKeyDialog } from "~/features/ssh/components/SshKeyDialog";
import { useDefaultSshKey, useSshKeys } from "~/features/ssh/keys";
import { trpc } from "~/lib/trpc";

/** The login RHEL-family cloud images ship with; Ubuntu's is `ubuntu`, Fedora's `fedora`. */
export const DEFAULT_GUEST_USER = "cloud-user";

const OUTCOMES: Record<KubeVmKeyOutcome, { tone: "success" | "warning" | "info"; text: string }> = {
  present: { tone: "success", text: "already has it" },
  live: { tone: "success", text: "added, there in about a minute" },
  restart: { tone: "warning", text: "added, needs a restart" },
  nextStart: { tone: "info", text: "added, there when it starts" },
};

type Result = { readonly outcome: KubeVmKeyOutcome | "restarting" } | { readonly error: string };

/** The login an agent already manages, the one cloud-init made, or the usual one. */
export function guestLoginOf(row: KubeVirtualMachineInfo): string {
  return (
    row.sshKeys.find((source) => source.via === "agent")?.users[0] ??
    row.sshLogin ??
    DEFAULT_GUEST_USER
  );
}

function keyState(row: KubeVirtualMachineInfo): string {
  if (row.sshKeys.length === 0) return "created without a key";
  return row.sshKeys.some((source) => source.via === "agent")
    ? "keys kept by the guest agent"
    : "key from when it was created";
}

/**
 * Puts a saved key on machines that already exist, the default one unless
 * another is picked. Opened for all of them it starts with those that were
 * created without any key ticked.
 */
export function VmKeysDialog({
  rows,
  context,
  only,
  onClose,
}: {
  rows: readonly KubeVirtualMachineInfo[];
  context: string;
  /** The one machine it was opened for. */
  only?: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const keys = useSshKeys();
  const defaultKey = useDefaultSshKey();
  const cannotWrite = useDisabledReason("write");
  const shown = only ? rows.filter((row) => row.name === only) : rows;
  const [picked, setPicked] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [ticked, setTicked] = React.useState(
    () =>
      new Set(
        shown
          .filter((row) => only !== undefined || row.sshKeys.length === 0)
          .map((row) => row.name),
      ),
  );
  const [logins, setLogins] = React.useState<Readonly<Record<string, string>>>({});
  const [results, setResults] = React.useState<Readonly<Record<string, Result>>>({});
  const [running, setRunning] = React.useState(false);
  const add = useMutation(trpc.kubernetes.addSshKey.mutationOptions());
  const act = useMutation(trpc.kubernetes.virtualMachineAction.mutationOptions());

  const key = keys.find((entry) => entry.id === picked) ?? defaultKey;
  const loginOf = (row: KubeVirtualMachineInfo) => logins[row.name] ?? guestLoginOf(row);
  const chosen = shown.filter((row) => ticked.has(row.name));
  const badLogin = chosen.some((row) => !kubeGuestLoginSchema.safeParse(loginOf(row)).success);

  const report = (name: string, result: Result) =>
    setResults((current) => ({ ...current, [name]: result }));
  const attempt = async (name: string, work: () => Promise<Result>) => {
    try {
      report(name, await work());
    } catch (err) {
      report(name, { error: err instanceof Error ? err.message : String(err) });
    }
    await queryClient.invalidateQueries({
      queryKey: trpc.kubernetes.virtualMachines.queryKey(),
    });
  };

  const apply = async () => {
    if (!key) return;
    setRunning(true);
    // One after the other: two at once could both read the same secret.
    for (const row of chosen) {
      await attempt(row.name, () =>
        add.mutateAsync({
          context,
          namespace: row.namespace,
          name: row.name,
          user: loginOf(row),
          publicKey: key.publicKey,
        }),
      );
    }
    setTicked(new Set());
    setRunning(false);
  };

  if (adding) {
    return (
      <SshKeyDialog
        editing={null}
        onSaved={(saved) => setPicked(saved.id)}
        onClose={() => setAdding(false)}
      />
    );
  }

  return (
    <Dialog
      id="vm-keys"
      title={only ? `SSH key for ${only}` : "SSH key for virtual machines"}
      onClose={onClose}
      className="w-full max-w-2xl"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-[12.5px]">
          {key ? (
            <Select
              aria-label="Key"
              value={key.id}
              onChange={(event) => setPicked(event.target.value)}
              className="min-w-0 flex-1"
            >
              {keys.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                  {entry.id === defaultKey?.id ? " (default)" : ""}
                </option>
              ))}
            </Select>
          ) : (
            <span className="flex-1 text-muted-foreground">No key is saved yet.</span>
          )}
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-3" /> New key
          </Button>
        </div>

        <ul className="flex max-h-[45vh] flex-col divide-y divide-border overflow-auto rounded-md border border-border">
          {shown.map((row) => {
            const result = results[row.name];
            return (
              <li key={row.name} className="flex flex-wrap items-center gap-2.5 px-3 py-2">
                <input
                  type="checkbox"
                  aria-label={row.name}
                  className="accent-primary"
                  checked={ticked.has(row.name)}
                  disabled={running}
                  onChange={() =>
                    setTicked((current) => {
                      const next = new Set(current);
                      if (!next.delete(row.name)) next.add(row.name);
                      return next;
                    })
                  }
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[12.5px]">{row.name}</span>
                  <span className="text-[11px] text-muted-foreground">{keyState(row)}</span>
                </span>
                <Input
                  aria-label={`Guest login on ${row.name}`}
                  title="The account inside the guest that the key lets in"
                  value={loginOf(row)}
                  disabled={running}
                  spellCheck={false}
                  onChange={(event) =>
                    setLogins((current) => ({ ...current, [row.name]: event.target.value }))
                  }
                  className="w-36 font-mono text-[11.5px]"
                />
                {result && "outcome" in result ? (
                  <span className="flex w-full items-center gap-2 pl-6">
                    {result.outcome === "restarting" ? (
                      <Badge tone="info">restarting</Badge>
                    ) : (
                      <Badge tone={OUTCOMES[result.outcome].tone}>
                        {OUTCOMES[result.outcome].text}
                      </Badge>
                    )}
                    {result.outcome === "restart" ? (
                      <Button
                        size="xs"
                        disabled={act.isPending || cannotWrite !== null}
                        title="Anything using the machine is cut off meanwhile"
                        onClick={() =>
                          void attempt(row.name, async () => {
                            await act.mutateAsync({
                              context,
                              namespace: row.namespace,
                              name: row.name,
                              action: "restart",
                            });
                            return { outcome: "restarting" };
                          })
                        }
                      >
                        Restart now
                      </Button>
                    ) : null}
                  </span>
                ) : result ? (
                  <span className="w-full pl-6 text-[11.5px] text-danger">{result.error}</span>
                ) : null}
              </li>
            );
          })}
        </ul>

        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          The key goes in through the guest agent, which takes over the login&apos;s
          authorized_keys. Keys the machine was created with are kept;{" "}
          <span className="text-warning">keys added by hand inside the guest are not</span>. Without
          a guest agent, open the machine&apos;s screen and use Type text instead.
        </p>
        {cannotWrite ? <p className="text-[11.5px] text-muted-foreground">{cannotWrite}</p> : null}
        {badLogin ? (
          <p className="text-[11.5px] text-danger">
            A guest login is lower case letters, digits, - and _.
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="default"
            disabled={!key || chosen.length === 0 || badLogin || running || cannotWrite !== null}
            onClick={() => void apply()}
          >
            {running ? "Adding…" : `Add to ${chosen.length}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
