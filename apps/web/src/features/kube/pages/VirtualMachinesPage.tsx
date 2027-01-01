import type { KubeVirtualMachineInfo } from "@faws/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { KeyRound, Monitor } from "lucide-react";
import * as React from "react";

import { type Column, DataTable } from "~/components/data-table";
import { FilterInput } from "~/components/toolbar";
import { Badge } from "~/components/ui/badge";
import { Button, buttonVariants } from "~/components/ui/button";
import { DisabledHint } from "~/components/WriteGuard";
import { EmptyState } from "~/components/ui/empty";
import { ErrorState } from "~/components/ui/error-state";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { LoadingRows } from "~/components/ui/spinner";
import { useKubeScope } from "~/stores/scope";
import { KubeScopePicker } from "~/features/kube/components/KubeScopePicker";
import { VmKeysDialog } from "~/features/kube/components/VmKeysDialog";
import { VmPower } from "~/features/kube/components/VmPower";
import { VmSshDialog } from "~/features/kube/components/VmSshDialog";
import { hasNoCli, NoKubectl } from "~/features/kube/components/NoKubectl";
import { useKubeDiagnostics } from "~/features/kube/useKubeDiagnostics";
import { useFilterSearch } from "~/hooks/useSearchState";
import type { ExecTarget } from "~/lib/terminal/handshake";
import { trpc } from "~/lib/trpc";
import { useSessions } from "~/stores/sessions";

/** The statuses a machine passes through on its way to one it stays in. */
const SETTLING = /^(?:Starting|Stopping|Terminating|Migrating|Provisioning|WaitingFor\w+)$/;

function sizeOf(row: KubeVirtualMachineInfo): string {
  if (row.cpus === null && row.memory === null) return row.instanceType ?? "-";
  return [row.cpus === null ? null : `${row.cpus} CPU`, row.memory].filter(Boolean).join(" · ");
}

function diskLabel(disk: KubeVirtualMachineInfo["disks"][number]): string {
  return [disk.source ?? disk.name, disk.size && `(${disk.size})`].filter(Boolean).join(" ");
}

/**
 * KubeVirt machines, their power, and the three ways onto one.
 *
 * The page redirects rather than rendering when the cluster has no KubeVirt.
 * The sidebar already hides the section there, so the only way to arrive is an
 * old link or a hand-typed URL, and the honest answer to both is the section
 * that does exist - not an empty table implying the machines were deleted.
 *
 * With KubeVirt but no `virtctl`, the list renders, the screen opens, and SSH
 * and the serial console are disabled with the reason on them. That is the distinction the whole feature
 * degrades on: absent when the thing does not exist, stated when it exists and
 * something on this machine is missing.
 */
export function VirtualMachinesPage() {
  const navigate = useNavigate();
  const { context, namespace, ready } = useKubeScope();
  const open = useSessions((state) => state.open);
  const [sshTo, setSshTo] = React.useState<KubeVirtualMachineInfo | null>(null);
  /** The machine to add a key to, or all of them. */
  const [keysFor, setKeysFor] = React.useState<{ readonly only?: string } | null>(null);
  const [filter, setFilter] = useFilterSearch();
  const diagnostics = useKubeDiagnostics();

  const kubeVirt = diagnostics.data?.kubeVirt ?? false;
  const noVirtctl = diagnostics.data !== undefined && !diagnostics.data.virtctl.found;

  React.useEffect(() => {
    if (diagnostics.data && !diagnostics.data.kubeVirt) {
      void navigate({ to: "/kubernetes", replace: true });
    }
  }, [diagnostics.data, navigate]);

  const machines = useQuery({
    ...trpc.kubernetes.virtualMachines.queryOptions({ context, namespace }),
    enabled: ready && kubeVirt,
    retry: false,
    // A start or a stop goes on after it was asked for.
    refetchInterval: (query) =>
      query.state.data?.some((row) => SETTLING.test(row.status)) ? 3000 : false,
  });
  const rows = machines.data ?? [];

  const columns = React.useMemo<Column<KubeVirtualMachineInfo>[]>(
    () => [
      {
        id: "name",
        header: "Machine",
        value: (row) => row.name,
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span>{row.name}</span>
            {row.problems.map((problem) => (
              <span key={problem} className="text-[11px] text-warning">
                {problem}
              </span>
            ))}
            {row.sshKeyProblem ? (
              <span className="text-[11px] text-warning">
                The guest agent could not add its SSH key: {row.sshKeyProblem}
              </span>
            ) : null}
            {row.restartRequired ? (
              <span className="text-[11px] text-warning" title={row.restartRequired}>
                Changes wait for a restart
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: "status",
        header: "Status",
        width: "7.5rem",
        value: (row) => row.status,
        cell: (row) => (
          <Badge tone={row.status === "Running" ? "success" : "neutral"}>{row.status}</Badge>
        ),
      },
      {
        id: "agent",
        header: "Agent",
        width: "5.5rem",
        // Running is not the same as reachable: `virtctl ssh` lands through the
        // guest agent, so a machine that is up without one takes a console and
        // nothing else.
        value: (row) => (row.ready ? "ready" : row.running ? "starting" : ""),
        cell: (row) =>
          row.ready ? (
            <Badge tone="info">ready</Badge>
          ) : (
            <span className="font-mono text-[10.5px] text-muted-foreground/60">-</span>
          ),
      },
      {
        id: "size",
        header: "Size",
        width: "8rem",
        value: (row) => sizeOf(row),
        mono: true,
      },
      {
        id: "guest",
        header: "Guest",
        width: "12rem",
        value: (row) => [row.guestOs, ...row.addresses].filter(Boolean).join(" ") || "-",
        cell: (row) => (
          <span className="flex flex-col gap-0.5 text-[11.5px]">
            <span>{row.guestOs ?? "-"}</span>
            {row.addresses.map((address) => (
              <span key={address} className="font-mono text-[10.5px] text-muted-foreground">
                {address}
              </span>
            ))}
          </span>
        ),
      },
      {
        id: "disks",
        header: "Disks",
        width: "14rem",
        defaultHidden: true,
        value: (row) => row.disks.map(diskLabel).join(", ") || "-",
        mono: true,
      },
      {
        id: "node",
        header: "Node",
        width: "9rem",
        value: (row) => row.nodeName ?? "-",
        mono: true,
      },
      {
        id: "connect",
        header: "Connect",
        width: "19rem",
        align: "right",
        pin: "end",
        value: (row) => (row.running ? "console" : "stopped"),
        cell: (row) => (
          <span className="flex items-center justify-end gap-1.5">
            <Connect
              row={row}
              context={context}
              namespace={namespace}
              noVirtctl={noVirtctl}
              onOpen={open}
              onSsh={() => setSshTo(row)}
              onKeys={() => setKeysFor({ only: row.name })}
            />
            <VmPower row={row} context={context} />
          </span>
        ),
      },
    ],
    [context, namespace, noVirtctl, open],
  );

  if (diagnostics.data && hasNoCli(diagnostics.data)) {
    return (
      <Panel className="flex-1">
        <NoKubectl diagnostics={diagnostics.data} />
      </Panel>
    );
  }

  return (
    <Panel className="min-h-0 flex-1">
      <PanelHeader
        {...(ready && kubeVirt
          ? { refresh: machines, refreshLabel: "Refresh virtual machines" }
          : {})}
      >
        <PanelTitle>Virtual machines</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">{rows.length}</span>
        {noVirtctl ? (
          <span
            className="font-mono text-[10.5px] text-warning"
            title={diagnostics.data?.virtctl.problem ?? "virtctl was not found."}
          >
            no virtctl
          </span>
        ) : null}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <Button
            aria-label="SSH keys"
            disabled={rows.length === 0}
            title="Put a saved SSH key on machines that already exist"
            onClick={() => setKeysFor({})}
          >
            <KeyRound className="size-3" /> <span className="max-[75rem]:hidden">SSH keys</span>
          </Button>
          <KubeScopePicker />
          <FilterInput
            value={filter}
            onChange={setFilter}
            total={rows.length}
            placeholder="Filter… (try status:Running)"
          />
        </div>
      </PanelHeader>

      {machines.isPending && ready && kubeVirt ? (
        <LoadingRows rows={8} />
      ) : machines.isError ? (
        <ErrorState error={machines.error} onRetry={() => void machines.refetch()} />
      ) : (
        <DataTable
          tableId="kube-virtual-machines"
          rows={rows}
          columns={columns}
          rowKey={(row) => row.name}
          filter={filter}
          onClearFilter={() => setFilter("")}
          emptyState={
            <EmptyState
              icon={Monitor}
              title="No virtual machines"
              hint={`Nothing in ${context} / ${namespace}`}
            />
          }
        />
      )}

      {sshTo ? (
        <VmSshDialog
          context={context}
          row={sshTo}
          onConnect={(user, identityFile) =>
            open({
              kind: "kube",
              context,
              namespace,
              target: {
                tool: "virtctl",
                mode: "ssh",
                vm: sshTo.name,
                user,
                ...(identityFile ? { identityFile } : {}),
              },
            })
          }
          onAddKey={() => {
            setKeysFor({ only: sshTo.name });
            setSshTo(null);
          }}
          onClose={() => setSshTo(null)}
        />
      ) : null}
      {keysFor ? (
        <VmKeysDialog rows={rows} context={context} {...keysFor} onClose={() => setKeysFor(null)} />
      ) : null}
    </Panel>
  );
}

function Connect({
  row,
  context,
  namespace,
  noVirtctl,
  onOpen,
  onSsh,
  onKeys,
}: {
  row: KubeVirtualMachineInfo;
  context: string;
  namespace: string;
  noVirtctl: boolean;
  onOpen: (target: ExecTarget) => string;
  /** SSH asks for the guest login first, so it opens a dialog rather than a session. */
  onSsh: () => void;
  onKeys: () => void;
}) {
  const keys = (
    <Button
      size="xs"
      variant="ghost"
      aria-label={`Add an SSH key to ${row.name}`}
      title="Add an SSH key"
      onClick={onKeys}
    >
      <KeyRound className="size-3" />
    </Button>
  );
  if (!row.running) {
    return (
      <>
        {keys}
        <span className="font-mono text-[10.5px] text-muted-foreground/70" title={row.status}>
          stopped
        </span>
      </>
    );
  }

  const consoleReason = noVirtctl ? "virtctl is not installed on this machine" : null;
  const sshReason =
    consoleReason ??
    (row.ready ? null : "The guest agent is not reporting, so ssh has nothing to land on");

  return (
    <span className="flex items-center justify-end gap-1.5">
      {keys}
      {row.graphics ? (
        <Link
          to="/kubernetes/virtual-machines/$vm/screen"
          params={{ vm: row.name }}
          search={{ context, namespace }}
          title="Open its display, with keyboard and mouse"
          className={buttonVariants({ size: "xs" })}
        >
          Screen
        </Link>
      ) : (
        <DisabledHint reason="This machine was created without a graphics device">
          <Button size="xs" disabled>
            Screen
          </Button>
        </DisabledHint>
      )}
      <DisabledHint reason={sshReason}>
        <Button
          size="xs"
          disabled={sshReason !== null}
          title={`virtctl ssh into ${row.name}`}
          onClick={onSsh}
        >
          SSH
        </Button>
      </DisabledHint>
      <DisabledHint reason={consoleReason}>
        <Button
          size="xs"
          variant="ghost"
          disabled={consoleReason !== null}
          title="Attach to the serial console"
          onClick={() =>
            onOpen({
              kind: "kube",
              context,
              namespace,
              target: { tool: "virtctl", mode: "console", vm: row.name },
            })
          }
        >
          Console
        </Button>
      </DisabledHint>
    </span>
  );
}
