import type { ProviderId } from "@faws/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Settings2 } from "lucide-react";

import { TextAction, textActionClass } from "~/components/ui/text-action";
import { EmptyState } from "~/components/ui/empty";
import { openAddCluster } from "~/features/kube/loginDialogs";
import { useKubeDiagnostics } from "~/features/kube/useKubeDiagnostics";
import { usePostgresConnections } from "~/features/postgres/usePostgresConnections";
import { usePackageRegistries, useRegistries } from "~/features/registry/useRegistries";
import { useS3Connections } from "~/features/s3/useS3Connections";
import { trpc } from "~/lib/trpc";
import { findProvider, type ProviderDefinition } from "~/services/registry";
import { useAwsScope, useEnabledProviders, useKubeScope } from "~/stores/scope";

import { HealthTile } from "./HealthTile";

/**
 * Every enabled provider's state, side by side: the first thing the overview
 * answers is "is everything I depend on reachable", before any one service.
 */
export function ProviderHealth() {
  const enabled = useEnabledProviders();

  if (enabled.length === 0) {
    return (
      <EmptyState
        icon={Settings2}
        title="Nothing to connect to yet"
        hint={
          <>
            Every provider is switched off.{" "}
            <Link to="/settings" className={textActionClass}>
              Choose what to connect to
            </Link>
            .
          </>
        }
      />
    );
  }

  return (
    <section aria-label="Providers" className="grid shrink-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {enabled.map((id) => (
        <Tile key={id} id={id} />
      ))}
    </section>
  );
}

function Tile({ id }: { id: ProviderId }) {
  const provider = findProvider(id);
  if (!provider) return null;
  switch (id) {
    case "aws":
      return <AwsTile provider={provider} />;
    case "kubernetes":
      return <KubernetesTile provider={provider} />;
    case "s3":
      return <StorageTile provider={provider} />;
    case "postgres":
      return <PostgresTile provider={provider} />;
    case "registry":
      return <RegistryTile provider={provider} />;
  }
}

function AwsTile({ provider }: { provider: ProviderDefinition }) {
  const scope = useAwsScope();
  const whoami = useQuery({ ...trpc.aws.whoami.queryOptions(scope), retry: false });
  return (
    <HealthTile
      provider={provider}
      to="/ecs"
      refresh={whoami}
      tone={whoami.isPending ? "neutral" : whoami.isError ? "danger" : "success"}
      headline={
        whoami.isPending
          ? "Checking credentials…"
          : whoami.isError
            ? whoami.error.message
            : `Signed in to ${whoami.data.accountId}`
      }
      facts={[
        { label: "profile", value: scope.profile },
        { label: "region", value: scope.region },
        ...(whoami.data ? [{ label: "identity", value: whoami.data.arn }] : []),
      ]}
    />
  );
}

function KubernetesTile({ provider }: { provider: ProviderDefinition }) {
  const diagnostics = useKubeDiagnostics();
  const { context, namespace } = useKubeScope();
  const data = diagnostics.data;
  const tool = data?.reader ?? null;
  const tone = diagnostics.isPending
    ? "neutral"
    : diagnostics.isError || !data?.kubeconfigFound || !tool
      ? "danger"
      : data.contextNames.length === 0
        ? "warning"
        : "success";
  const headline = diagnostics.isPending
    ? "Reading your kubeconfig…"
    : diagnostics.isError
      ? diagnostics.error.message
      : !data?.kubeconfigFound
        ? "No kubeconfig found"
        : !tool
          ? "Neither kubectl nor oc is installed"
          : data.contextNames.length === 0
            ? "Your kubeconfig has no contexts"
            : `${data.contextNames.length} context${data.contextNames.length === 1 ? "" : "s"} through ${tool}`;
  return (
    <HealthTile
      provider={provider}
      to="/kubernetes/workloads"
      refresh={diagnostics}
      tone={tone}
      headline={headline}
      facts={[
        { label: "context", value: context || "-" },
        { label: "namespace", value: namespace || "-" },
        ...(data
          ? [
              {
                label: "add-ons",
                value:
                  [
                    data.openShift ? `OpenShift ${data.openShiftVersion ?? ""}`.trim() : null,
                    data.kubeVirt ? "KubeVirt" : null,
                  ]
                    .filter(Boolean)
                    .join(", ") || "none",
              },
            ]
          : []),
      ]}
      action={<TextAction onClick={openAddCluster}>add a cluster</TextAction>}
    />
  );
}

function StorageTile({ provider }: { provider: ProviderDefinition }) {
  const connections = useS3Connections();
  return (
    <HealthTile
      provider={provider}
      to="/storage/endpoints"
      tone={connections.length > 0 ? "success" : "neutral"}
      headline={
        connections.length > 0
          ? `${connections.length} saved endpoint${connections.length === 1 ? "" : "s"}`
          : "No endpoints saved yet"
      }
      facts={connections.slice(0, 3).map((connection) => ({
        label: connection.name,
        value: connection.endpoint,
      }))}
      action={
        <Link to="/storage/endpoints" className={textActionClass}>
          {connections.length > 0 ? "manage endpoints" : "add an endpoint"}
        </Link>
      }
    />
  );
}

function PostgresTile({ provider }: { provider: ProviderDefinition }) {
  const connections = usePostgresConnections();
  return (
    <HealthTile
      provider={provider}
      to="/postgres/databases"
      tone={connections.length > 0 ? "success" : "neutral"}
      headline={
        connections.length > 0
          ? `${connections.length} saved database${connections.length === 1 ? "" : "s"}`
          : "No databases saved yet"
      }
      facts={connections.slice(0, 3).map((connection) => ({
        label: connection.name,
        value: `${connection.host}:${connection.port}/${connection.database}`,
      }))}
      action={
        <Link to="/postgres/databases" className={textActionClass}>
          {connections.length > 0 ? "manage databases" : "add a database"}
        </Link>
      }
    />
  );
}

function RegistryTile({ provider }: { provider: ProviderDefinition }) {
  const images = useRegistries();
  const packages = usePackageRegistries();
  const saved = images.length + packages.length;
  return (
    <HealthTile
      provider={provider}
      to={
        images.length === 0 && packages.length > 0 ? "/packages/browse" : "/registry/repositories"
      }
      tone={saved > 0 ? "success" : "neutral"}
      headline={
        saved > 0
          ? `${images.length} for images, ${packages.length} for packages`
          : "No registries saved yet"
      }
      facts={[
        ...images.map(({ name, host }) => ({ label: name, value: host })),
        ...packages.map(({ name, url }) => ({ label: name, value: url })),
      ].slice(0, 3)}
      action={
        <>
          <Link to="/registry/push" className={textActionClass}>
            push images
          </Link>
          <Link to="/packages/publish" className={textActionClass}>
            publish packages
          </Link>
        </>
      }
    />
  );
}
