import { s3EndpointRef } from "@faws/contracts";
import { useQueries } from "@tanstack/react-query";
import { Database, Plug } from "lucide-react";

import { SectionCard } from "~/components/section-card";
import { Panel, PanelHeader, PanelTitle } from "~/components/ui/panel";
import { useS3Connections } from "~/features/s3/useS3Connections";
import { trpc } from "~/lib/trpc";

/**
 * The front door of Storage: one card per saved endpoint, carrying how many
 * buckets it holds, and one for managing the endpoints themselves.
 *
 * None of it asks AWS anything, so it is the way to self-hosted buckets with
 * AWS switched off.
 */
export function StorageIndexPage() {
  const endpoints = useS3Connections();
  const counts = useQueries({
    queries: endpoints.map((endpoint) =>
      trpc.storage.buckets.queryOptions({ ref: s3EndpointRef(endpoint.id) }),
    ),
  });

  return (
    <Panel className="flex-1">
      <PanelHeader refresh={counts} refreshLabel="Refresh buckets">
        <PanelTitle>Storage</PanelTitle>
        <span className="font-mono text-[11px] text-muted-foreground tabular">
          S3-compatible endpoints on your own network
        </span>
      </PanelHeader>

      <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
        {endpoints.map((endpoint, index) => {
          const query = counts[index];
          const count = query?.data?.length ?? 0;
          return (
            <SectionCard
              key={endpoint.id}
              to="/storage/buckets"
              search={{ connection: endpoint.id }}
              icon={Database}
              label={endpoint.name}
              description={endpoint.endpoint}
              metric={query?.isPending ? "…" : query?.isError ? "!" : String(count)}
              metricLabel={query?.isError ? "unreachable" : count === 1 ? "bucket" : "buckets"}
            />
          );
        })}
        <SectionCard
          to="/storage/endpoints"
          icon={Plug}
          label="Endpoints"
          description="Add, edit and test endpoints, the keys each signs with and the certificates it presents."
          metric={String(endpoints.length)}
          metricLabel={endpoints.length === 1 ? "endpoint" : "endpoints"}
        />
      </div>
    </Panel>
  );
}
