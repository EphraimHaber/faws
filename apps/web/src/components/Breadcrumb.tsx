import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import * as React from "react";

import { useAwsScope } from "~/stores/scope";
import { serviceForPath } from "~/services/registry";
import { trpc } from "~/lib/trpc";
import { cn } from "~/lib/utils";

export interface Crumb {
  readonly label: string;
  /** Every crumb has a destination — including the last one. */
  readonly to: string;
}

/**
 * The trail, derived from the pathname.
 *
 * Each crumb is a real link, the current page included: a breadcrumb whose
 * last item is dead text is a dead end, and on a detail page "go back to this
 * same thing" is how you drop a filter or reset a tab. Intermediate segments
 * that aren't routes of their own resolve to the nearest ancestor that is, so
 * nothing in the trail is ever unclickable.
 */
export function Breadcrumb() {
  const { location } = useRouterState();
  const names = useCrumbNames(location.pathname);
  const crumbs = React.useMemo(
    () => deriveCrumbs(location.pathname, names),
    [location.pathname, names],
  );
  if (crumbs.length === 0) return null;

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
      {crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <span key={crumb.to} className="flex min-w-0 items-center gap-1.5">
            {index > 0 ? (
              <ChevronRight
                className="size-3 shrink-0 text-muted-foreground/40"
                strokeWidth={1.9}
              />
            ) : null}
            <Link
              to={crumb.to}
              aria-current={isLast ? "page" : undefined}
              className={cn(
                "truncate rounded px-0.5 transition-colors hover:text-foreground",
                isLast ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {crumb.label}
            </Link>
          </span>
        );
      })}
    </nav>
  );
}

const REST_API_PATH = /^\/api-gateway\/rest-apis\/([^/]+)/;

/**
 * Names for crumbs whose segment is an opaque id, keyed by the crumb's path.
 *
 * Read from the query cache with the query disabled, so it costs no call of
 * its own: the trail shows the id until the REST API's detail is cached.
 */
function useCrumbNames(pathname: string): Readonly<Record<string, string>> {
  const scope = useAwsScope();
  const segment = REST_API_PATH.exec(pathname)?.[1] ?? "";
  const api = useQuery({
    ...trpc.apiGateway.restApi.queryOptions({ ...scope, apiId: decodeURIComponent(segment) }),
    enabled: false,
  });
  const name = segment ? api.data?.name : undefined;
  return React.useMemo(
    () => (name ? { [`/api-gateway/rest-apis/${segment}`]: name } : {}),
    [segment, name],
  );
}

/**
 * `names` labels the crumbs whose path segment is an id rather than a name;
 * a crumb it has nothing for is labelled with the segment itself.
 */
/** App pages whose crumb is not their path segment in title case. */
const SHELL_LABELS: Readonly<Record<string, string>> = {
  logs: "Diagnostics",
  "whats-new": "What's new",
};

export function deriveCrumbs(
  pathname: string,
  names: Readonly<Record<string, string>> = {},
): Crumb[] {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return [{ label: "Overview", to: "/" }];

  // Every trail starts at the account overview, so there is always a way up.
  const home: Crumb = { label: "Overview", to: "/" };

  const service = serviceForPath(pathname);
  if (!service) {
    // Shell-level routes (diagnostics, settings) are one level deep.
    const label = SHELL_LABELS[segments[0] ?? ""] ?? titleCase(segments[0] ?? "");
    return [home, { label, to: `/${segments[0]}` }];
  }

  const crumbs: Crumb[] = [home, { label: service.label, to: service.basePath }];

  // A service rooted deeper than one segment is a single page; everything
  // below assumes a root of one.
  if (service.basePath.split("/").filter(Boolean).length > 1) return crumbs;

  // /cloudwatch/tail reads log groups, so it sits under them in the trail
  // rather than being a section of its own in the sidebar.
  if (service.id === "cloudwatch" && segments[1] === "tail") {
    const groups = service.sections.find((entry) => entry.id === "log-groups");
    if (groups?.to) crumbs.push({ label: groups.label, to: groups.to });
    crumbs.push({ label: "Tail", to: `${service.basePath}/tail` });
    return crumbs;
  }

  // Named from the registry, so a crumb and the sidebar row for the same page
  // can never disagree about what it is called. A path nobody registered stops
  // at the service rather than inventing a label from its slug.
  const path = `${service.basePath}/${segments[1]}`;
  const section = service.sections.find((entry) => entry.to === path);
  if (!section?.to) return crumbs;
  crumbs.push({ label: section.label, to: section.to });

  // /s3/buckets/$bucket and /storage/buckets/$bucket
  if (segments[1] === "buckets" && segments[2]) {
    crumbs.push({
      label: decodeURIComponent(segments[2]),
      to: `${service.basePath}/buckets/${segments[2]}`,
    });
    return crumbs;
  }

  // /cloudwatch/log-groups/$group - a group name is a path of its own, so it
  // arrives as one encoded segment.
  if (segments[1] === "log-groups" && segments[2]) {
    crumbs.push({
      label: decodeURIComponent(segments[2]),
      to: `${service.basePath}/log-groups/${segments[2]}`,
    });
    return crumbs;
  }

  // /kubernetes/virtual-machines/$vm/screen - the screen is the only page one has.
  if (segments[1] === "virtual-machines" && segments[2]) {
    crumbs.push({
      label: decodeURIComponent(segments[2]),
      to: `${service.basePath}/virtual-machines/${segments[2]}/screen`,
    });
    return crumbs;
  }

  // /api-gateway/rest-apis/$apiId - the id is what the route carries, but the
  // name is what anyone calls the API.
  if (segments[1] === "rest-apis" && segments[2]) {
    const to = `${service.basePath}/rest-apis/${segments[2]}`;
    crumbs.push({ label: names[to] ?? decodeURIComponent(segments[2]), to });
    return crumbs;
  }

  // /ecs/clusters/$cluster/...
  if (segments[1] === "clusters" && segments[2]) {
    const cluster = decodeURIComponent(segments[2]);
    const clusterPath = `${service.basePath}/clusters/${segments[2]}`;
    crumbs.push({ label: cluster, to: clusterPath });

    if (segments[3] === "services" && segments[4]) {
      crumbs.push({
        label: decodeURIComponent(segments[4]),
        to: `${clusterPath}/services/${segments[4]}`,
      });
    } else if (segments[3] === "tasks" && segments[4]) {
      const taskId = decodeURIComponent(segments[4]);
      crumbs.push({
        label: `task ${taskId.slice(0, 12)}`,
        to: `${clusterPath}/tasks/${segments[4]}`,
      });
    }
  }

  return crumbs;
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
