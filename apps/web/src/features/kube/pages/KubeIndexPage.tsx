import { useQuery } from "@tanstack/react-query";
import { Boxes, Layers, Monitor, Rocket, Ship } from "lucide-react";

import { SectionCard } from "~/components/section-card";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { useKubeScope } from "~/stores/scope";
import { KubeScopePicker } from "~/features/kube/components/KubeScopePicker";
import { hasNoCli, NoKubectl } from "~/features/kube/components/NoKubectl";
import { useKubeDiagnostics } from "~/features/kube/useKubeDiagnostics";
import { trpc } from "~/lib/trpc";

/**
 * The front door of the Kubernetes section.
 *
 * The counts lead for the reason `SectionCard` gives: "Workloads" tells you
 * nothing the sidebar did not, and "31" tells you whether to click. The virtual
 * machines card is absent rather than empty when the cluster has no KubeVirt,
 * which is the same choice S3 makes for panes only AWS can fill.
 */
export function KubeIndexPage() {
  const { context, namespace, ready } = useKubeScope();
  const diagnostics = useKubeDiagnostics();

  const scope = { context, namespace };
  const pods = useQuery({
    ...trpc.kubernetes.pods.queryOptions(scope),
    enabled: ready,
    retry: false,
  });
  const machines = useQuery({
    ...trpc.kubernetes.virtualMachines.queryOptions(scope),
    enabled: ready && (diagnostics.data?.kubeVirt ?? false),
    retry: false,
  });

  const builds = useQuery({
    ...trpc.kubernetes.builds.queryOptions(scope),
    enabled: ready && (diagnostics.data?.builds ?? false),
    retry: false,
  });
  const imageStreams = useQuery({
    ...trpc.kubernetes.imageStreams.queryOptions(scope),
    enabled: ready && (diagnostics.data?.imageStreams ?? false),
    retry: false,
  });

  const contextCount = diagnostics.data?.contextNames.length ?? 0;
  const data = diagnostics.data;
  const version = data?.openShift
    ? `OpenShift ${data.openShiftVersion ?? ""}`.trim()
    : data?.kubernetesVersion
      ? `Kubernetes ${data.kubernetesVersion}`
      : null;

  return (
    <Panel className="flex-1">
      <PanelHeader
        refresh={[
          diagnostics,
          ...(ready ? [pods] : []),
          ...(ready && data?.kubeVirt ? [machines] : []),
          ...(ready && data?.builds ? [builds] : []),
          ...(ready && data?.imageStreams ? [imageStreams] : []),
        ]}
        refreshLabel="Refresh Kubernetes"
      >
        <PanelTitle>Kubernetes</PanelTitle>
        {version ? (
          <span className="font-mono text-[11px] text-muted-foreground">{version}</span>
        ) : null}
        <div className="ml-auto">
          <KubeScopePicker />
        </div>
      </PanelHeader>

      {diagnostics.data && hasNoCli(diagnostics.data) ? (
        <NoKubectl diagnostics={diagnostics.data} />
      ) : (
        <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
          <SectionCard
            to="/kubernetes/contexts"
            icon={Ship}
            label="Contexts"
            description="Every context in your kubeconfig, the server it points at, and how it authenticates."
            metric={diagnostics.isPending ? "…" : String(contextCount)}
            metricLabel={contextCount === 1 ? "context" : "contexts"}
          />
          <SectionCard
            to="/kubernetes/workloads"
            icon={Boxes}
            label="Workloads"
            description="Pods in this namespace, and whether a shell will land in one."
            {...countOf(pods, "pod")}
          />
          {diagnostics.data?.kubeVirt ? (
            <SectionCard
              to="/kubernetes/virtual-machines"
              icon={Monitor}
              label="Virtual machines"
              description="KubeVirt machines, with a console and an SSH onto the ones that are running."
              {...countOf(machines, "machine")}
            />
          ) : null}
          {data?.builds ? (
            <SectionCard
              to="/kubernetes/builds"
              icon={Rocket}
              label="Builds"
              description="OpenShift builds and their logs, and the build configs they start from."
              {...countOf(builds, "build")}
            />
          ) : null}
          {data?.imageStreams ? (
            <SectionCard
              to="/kubernetes/image-streams"
              icon={Layers}
              label="Image streams"
              description="Every tag, what it points at now and what it pointed at before."
              {...countOf(imageStreams, "stream")}
            />
          ) : null}
        </div>
      )}
    </Panel>
  );
}

/** A list this login may not read has no count, which is not the same as none. */
function countOf(
  query: { data: ReadonlyArray<unknown> | undefined; isError: boolean },
  noun: string,
): { metric: string; metricLabel: string } {
  if (query.isError) return { metric: "–", metricLabel: `${noun}s, could not be read` };
  const count = query.data?.length;
  return {
    metric: count === undefined ? "…" : String(count),
    metricLabel: count === 1 ? noun : `${noun}s`,
  };
}
