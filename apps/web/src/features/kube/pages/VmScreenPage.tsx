import type NoVncClient from "@novnc/novnc";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearch } from "@tanstack/react-router";
import { Keyboard, Maximize, MonitorOff, RefreshCw } from "lucide-react";
import * as React from "react";

import { Dialog } from "~/components/Dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { Spinner } from "~/components/ui/spinner";
import { guestLoginOf } from "~/features/kube/components/VmKeysDialog";
import { VmPower } from "~/features/kube/components/VmPower";
import { type KeyPress, keyPresses } from "~/features/kube/typing";
import { useVmScreen } from "~/features/kube/useVmScreen";
import { authorizeCommand, useDefaultSshKey } from "~/features/ssh/keys";
import { trpc } from "~/lib/trpc";
import { useKubeScope } from "~/stores/scope";

/** Slow enough for a guest's firmware and login prompts to keep up. */
const KEY_PAUSE_MS = 12;
const SHIFT = 0xffe1;

/**
 * A virtual machine's own display, with its keyboard and mouse: what is there
 * while it boots, before it has a network, or with no agent in it.
 */
export function VmScreenPage() {
  const { vm } = useParams({ from: "/kubernetes/virtual-machines/$vm/screen" });
  const asked = useSearch({ from: "/kubernetes/virtual-machines/$vm/screen" });
  const scope = useKubeScope();
  // From the link, so a tab keeps showing the machine it was opened on.
  const context = asked.context ?? scope.context;
  const namespace = asked.namespace ?? scope.namespace;
  const ready = Boolean(context && namespace);

  const [fit, setFit] = React.useState(true);
  const [typing, setTyping] = React.useState(false);
  const frame = React.useRef<HTMLDivElement>(null);
  const machines = useQuery({
    ...trpc.kubernetes.virtualMachines.queryOptions({ context, namespace }),
    enabled: ready,
    retry: false,
    refetchInterval: 10_000,
  });
  const row = machines.data?.find((entry) => entry.name === vm);
  // Connects by itself once the machine is started.
  const stopped = row?.running === false;
  const { holder, client, state, reconnect } = useVmScreen(
    { context, namespace, vm },
    ready && !stopped,
  );
  const open = state.status === "open" && !stopped;

  // Once it is shown, which is the first moment it can take the keyboard.
  React.useEffect(() => {
    if (open) client.current?.focus();
  }, [client, open]);

  React.useEffect(() => {
    if (!open || !client.current) return;
    client.current.scaleViewport = fit;
  }, [client, fit, open]);

  const fullScreen = async () => {
    await frame.current?.requestFullscreen();
    // Where it is supported, Alt+Tab and the like go to the guest too. Holding
    // Escape leaves.
    const { keyboard } = navigator as { keyboard?: { lock?: () => Promise<void> } };
    await keyboard?.lock?.().catch(() => undefined);
    client.current?.focus();
  };

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader refresh={machines} refreshLabel="Refresh the machine's status">
        <PanelTitle>{vm}</PanelTitle>
        {row ? (
          <Badge tone={row.status === "Running" ? "success" : "neutral"}>{row.status}</Badge>
        ) : null}
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {context} / {namespace}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            size="xs"
            disabled={!open}
            onClick={() => {
              client.current?.sendCtrlAltDel();
              client.current?.focus();
            }}
          >
            Ctrl+Alt+Del
          </Button>
          <Button size="xs" disabled={!open} onClick={() => setTyping(true)}>
            <Keyboard className="size-3" /> Type text
          </Button>
          <Button size="xs" aria-pressed={fit} onClick={() => setFit(!fit)}>
            {fit ? "Actual size" : "Fit"}
          </Button>
          <Button
            size="xs"
            disabled={!open}
            title="Hold Escape to leave"
            onClick={() => void fullScreen()}
          >
            <Maximize className="size-3" /> Full screen
          </Button>
          <Button size="xs" title="Connect again" onClick={reconnect}>
            <RefreshCw className="size-3" /> Reconnect
          </Button>
          {row ? <VmPower row={row} context={context} /> : null}
        </div>
      </PanelHeader>

      <div ref={frame} className="relative min-h-0 flex-1 overflow-hidden bg-black">
        <div ref={holder} className="absolute inset-0" hidden={!open} />
        {open ? null : (
          <div className="absolute inset-0 flex items-center justify-center bg-background">
            {stopped ? (
              <EmptyState
                icon={MonitorOff}
                title={`${vm} is not running`}
                hint="Its screen opens here once it starts."
              />
            ) : state.status === "connecting" ? (
              <span className="flex items-center gap-2 text-[12.5px] text-muted-foreground">
                <Spinner /> Opening the screen…
              </span>
            ) : state.status === "failed" ? (
              <ErrorState error={state.error} onRetry={reconnect} />
            ) : (
              <EmptyState
                icon={MonitorOff}
                title="The screen was closed"
                hint="The machine stopped or moved to another node, or someone opened its screen elsewhere: only one viewer is connected at a time."
              />
            )}
          </div>
        )}
      </div>

      {typing && client.current ? (
        <TypeTextDialog
          client={client.current}
          login={row ? guestLoginOf(row) : null}
          onClose={() => setTyping(false)}
        />
      ) : null}
    </Panel>
  );
}

function press(client: NoVncClient, { keysym, code, shift }: KeyPress) {
  if (shift) client.sendKey(SHIFT, "ShiftLeft", true);
  client.sendKey(keysym, code, true);
  client.sendKey(keysym, code, false);
  if (shift) client.sendKey(SHIFT, "ShiftLeft", false);
}

/**
 * Types a text into the guest, which has no clipboard of ours to paste from.
 * With a default key saved it can write the command that lets the key in, for
 * a machine with no agent to do it.
 */
function TypeTextDialog({
  client,
  login,
  onClose,
}: {
  client: NoVncClient;
  login: string | null;
  onClose: () => void;
}) {
  const key = useDefaultSshKey();
  const [text, setText] = React.useState("");
  const [left, setLeft] = React.useState<number | null>(null);
  const stopped = React.useRef(false);
  React.useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );

  const type = async () => {
    stopped.current = false;
    const presses = keyPresses(text);
    for (const [at, next] of presses.entries()) {
      if (stopped.current) return;
      if (at % 20 === 0) setLeft(presses.length - at);
      press(client, next);
      await new Promise((resolve) => setTimeout(resolve, KEY_PAUSE_MS));
    }
    onClose();
    client.focus();
  };

  return (
    <Dialog id="vm-type" title="Type text" onClose={onClose} className="w-full max-w-lg">
      <div className="flex flex-col gap-3">
        <textarea
          aria-label="Text to type"
          autoFocus
          rows={6}
          value={text}
          disabled={left !== null}
          onChange={(event) => setText(event.target.value)}
          className="w-full rounded-md border border-border bg-card/60 px-2 py-1.5 font-mono text-[12px] focus:border-primary/50 focus:ring-2 focus:ring-primary/15 focus:outline-none"
        />
        <p className="text-[11.5px] text-muted-foreground">
          Typed key by key as on a US keyboard, so the guest&apos;s layout must be US. A line break
          presses Enter.
        </p>
        {key ? (
          <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
            <span className="flex-1">
              To let {key.name} in over SSH, log in on the screen first
              {login ? ` (as ${login}, for example)` : ""}, then type this command.
            </span>
            <Button
              size="xs"
              disabled={left !== null}
              onClick={() => setText(authorizeCommand(key.publicKey))}
            >
              Write the command
            </Button>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {left === null ? "Cancel" : "Stop"}
          </Button>
          <Button
            variant="default"
            disabled={text === "" || left !== null}
            onClick={() => void type()}
          >
            {left === null ? "Type it" : `${left} left…`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
