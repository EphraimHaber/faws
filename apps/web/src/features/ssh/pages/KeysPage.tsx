import type { SshKey } from "@faws/contracts";
import { useMutation } from "@tanstack/react-query";
import { KeyRound, Plus } from "lucide-react";
import * as React from "react";

import { EntityRow } from "~/components/entity-row";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { SshKeyDialog } from "~/features/ssh/components/SshKeyDialog";
import { keySummary, useDefaultSshKey, useSshKeys } from "~/features/ssh/keys";
import { trpc } from "~/lib/trpc";

/**
 * The SSH keys this app can put on a virtual machine and offer when it
 * connects to one. The default is what both start from.
 */
export function KeysPage() {
  const keys = useSshKeys();
  const defaultKey = useDefaultSshKey();
  const [draft, setDraft] = React.useState<SshKey | "new" | null>(null);
  const remove = useMutation(trpc.exec.keys.remove.mutationOptions());
  const makeDefault = useMutation(trpc.exec.keys.setDefault.mutationOptions());

  return (
    <Panel className="min-h-0 flex-1 overflow-auto">
      <PanelHeader>
        <PanelTitle>SSH keys</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{keys.length}</span>
        <Button size="sm" className="ml-auto" onClick={() => setDraft("new")}>
          <Plus className="size-3" /> Add
        </Button>
      </PanelHeader>
      {keys.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="No keys saved"
          hint="Save a public key to put it on OpenShift virtual machines, the ones you already have included, and to connect with it."
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {keys.map((key) => (
            <li key={key.id}>
              <EntityRow
                icon={<KeyRound className="size-3.5 text-muted-foreground" strokeWidth={1.7} />}
                label={key.name}
                detail={[keySummary(key.publicKey), key.identityFile || "private key in ssh-agent"]
                  .filter(Boolean)
                  .join(" · ")}
                badges={key.id === defaultKey?.id ? <Badge tone="success">default</Badge> : null}
                actions={
                  <>
                    {key.id === defaultKey?.id ? null : (
                      <Button size="sm" onClick={() => makeDefault.mutate({ id: key.id })}>
                        Make default
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => setDraft(key)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      title="Forgets it here. Machines that have it keep it."
                      onClick={() => remove.mutate({ id: key.id })}
                    >
                      Remove
                    </Button>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
      {draft ? (
        <SshKeyDialog editing={draft === "new" ? null : draft} onClose={() => setDraft(null)} />
      ) : null}
    </Panel>
  );
}
