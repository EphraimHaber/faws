import type { KubeVirtualMachineInfo, KubeVmAction } from "@faws/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import * as React from "react";

import { Dialog } from "~/components/Dialog";
import { FormError } from "~/components/form";
import { Button } from "~/components/ui/button";
import { useDisabledReason } from "~/components/WriteGuard";
import { trpc } from "~/lib/trpc";

const LABELS: Record<KubeVmAction, string> = {
  start: "Start",
  stop: "Shut down",
  restart: "Restart",
  pause: "Pause",
  unpause: "Resume",
  migrate: "Move to another node",
};

/** What is said before the actions that interrupt whatever runs inside. */
const CONFIRM: Partial<Record<KubeVmAction, string>> = {
  stop: "The guest is asked to shut down, and is turned off if it takes too long. Anything using it loses it until it is started again.",
  restart:
    "The guest is asked to shut down and the machine starts again. Anything using it is cut off meanwhile.",
};

/** What can be done to a machine in the state it is in, with why not for the rest. */
function actionsFor(
  row: KubeVirtualMachineInfo,
): Array<{ action: KubeVmAction; not: string | null }> {
  if (!row.running) return [{ action: "start", not: null }];
  return [
    { action: row.paused ? "unpause" : "pause", not: null },
    { action: "restart", not: null },
    { action: "stop", not: null },
    { action: "migrate", not: row.notMigratable },
  ];
}

export function VmPower({ row, context }: { row: KubeVirtualMachineInfo; context: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [asking, setAsking] = React.useState<KubeVmAction | null>(null);
  const cannotWrite = useDisabledReason("write");
  const act = useMutation(
    trpc.kubernetes.virtualMachineAction.mutationOptions({
      onSuccess: () => {
        setOpen(false);
        setAsking(null);
        void queryClient.invalidateQueries({
          queryKey: trpc.kubernetes.virtualMachines.queryKey(),
        });
      },
    }),
  );
  const run = (action: KubeVmAction) =>
    act.mutate({ context, namespace: row.namespace, name: row.name, action });

  const close = () => {
    setOpen(false);
    setAsking(null);
    act.reset();
  };

  return (
    <>
      <Button size="xs" aria-label={`Power for ${row.name}`} onClick={() => setOpen(true)}>
        <MoreHorizontal className="size-3" /> Power
      </Button>
      {open ? (
        <Dialog
          id="vm-power"
          title={asking ? `${LABELS[asking]} ${row.name}?` : row.name}
          onClose={close}
        >
          <div className="flex flex-col gap-3 text-left">
            {asking ? (
              <>
                <p className="text-[12.5px]">{CONFIRM[asking]}</p>
                <FormError error={act.error} />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setAsking(null)}>
                    Back
                  </Button>
                  <Button variant="danger" disabled={act.isPending} onClick={() => run(asking)}>
                    {LABELS[asking]}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="font-mono text-[11.5px] text-muted-foreground">
                  {row.status}
                  {row.runStrategy ? ` · run strategy ${row.runStrategy}` : ""}
                </p>
                {actionsFor(row).map(({ action, not }) => (
                  <div key={action} className="flex items-center gap-3">
                    <Button
                      className="w-44 justify-center"
                      disabled={cannotWrite !== null || not !== null || act.isPending}
                      onClick={() => (CONFIRM[action] ? setAsking(action) : run(action))}
                    >
                      {LABELS[action]}
                    </Button>
                    {not ? (
                      <span className="text-[11.5px] text-muted-foreground">{not}</span>
                    ) : null}
                  </div>
                ))}
                {cannotWrite ? (
                  <p className="text-[11.5px] text-muted-foreground">{cannotWrite}</p>
                ) : null}
                <FormError error={act.error} />
              </>
            )}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
