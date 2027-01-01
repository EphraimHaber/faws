import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { useKubeScope, useProviderEnabled } from "~/stores/scope";
import { trpc } from "~/lib/trpc";
import type { NavRuntime } from "~/services/registry";

/**
 * Why a Kubernetes page might be empty, asked once per context.
 *
 * Every page reads this before it reads anything else, because the states it
 * reports are ordinary states for a perfectly healthy machine: no `kubectl`, no
 * kubeconfig, a cluster that is not OpenShift, a cluster with no KubeVirt. The
 * procedure answers with facts rather than failing, so there is always
 * something to render a sentence from.
 *
 * Keyed by context, because `openShift` and `kubeVirt` are properties of the
 * cluster rather than of the machine, and a stale answer from the last context
 * would offer `oc rsh` against something that has never heard of it.
 */
export function useKubeDiagnostics() {
  const { context } = useKubeScope();
  // Switched off, nothing spawns kubectl - not even to say it is missing.
  const enabled = useProviderEnabled("kubernetes");
  return useQuery({
    ...trpc.kubernetes.diagnostics.queryOptions(context ? { context } : {}),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

/** What the context in view has, for the navigation to leave out what it does not. */
export function useNavRuntime(): NavRuntime {
  const data = useKubeDiagnostics().data;
  const kubevirt = data?.kubeVirt ?? false;
  const builds = data?.builds ?? false;
  const imageStreams = data?.imageStreams ?? false;
  return React.useMemo(
    () => ({ kubernetes: { kubevirt, builds, imageStreams } }),
    [kubevirt, builds, imageStreams],
  );
}
