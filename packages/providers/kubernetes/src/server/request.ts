/**
 * Changes and logs, made through the person's own CLI with `--raw`, so they
 * carry exactly the credentials a list would and nothing here decides how a
 * context authenticates.
 *
 * `--raw` names an API path rather than a subcommand, which is what lets
 * `kubectl` start an OpenShift build and a KubeVirt machine with neither `oc`
 * nor `virtctl` installed, whatever versions of them the cluster expects.
 */
import { DomainError } from "@faws/kit";
import { isExecSessionError } from "@faws/kit/server";

import { KubeCliError, runKubeText } from "./cli.ts";
import { KubeRequestError, KubeUnauthorizedError } from "./errors.ts";
import { args, type KubeScope, readFailure } from "./resources.ts";

/** A log or a large answer takes longer than a list. */
const TIMEOUT_MS = 30_000;

export type KubeRequest =
  | { readonly verb: "get"; readonly path: string }
  | { readonly verb: "create" | "replace"; readonly path: string; readonly body: object }
  | { readonly verb: "patch"; readonly resource: string; readonly body: object };

export async function kubeRequest(
  scope: KubeScope,
  request: KubeRequest,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const { file, prefix, target } = await args(scope.context, scope.namespace, options.signal);
  const argv =
    request.verb === "patch"
      ? [
          "patch",
          request.resource,
          "--type=merge",
          "--output=json",
          `--patch=${JSON.stringify(request.body)}`,
        ]
      : request.verb === "get"
        ? ["get", "--raw", request.path]
        : [request.verb, "--raw", request.path, "--filename=-"];
  try {
    return await runKubeText(file, [...prefix, ...argv], {
      timeoutMs: TIMEOUT_MS,
      ...(options.signal ? { signal: options.signal } : {}),
      ...("path" in request && "body" in request ? { input: JSON.stringify(request.body) } : {}),
    });
  } catch (err) {
    const failure = readFailure(err, target);
    if (failure instanceof KubeUnauthorizedError || failure instanceof DomainError) throw failure;
    // A binary that is gone or a server out of reach keeps its own advice.
    if (
      isExecSessionError(failure) &&
      !["Internal", "KubeForbidden", "KubePodNotFound"].includes(failure.code)
    ) {
      throw failure;
    }
    throw new KubeRequestError(err instanceof KubeCliError ? said(err.stderr) : failure.message);
  }
}

/** `Error from server (Conflict): VM is already running` without the preamble. */
function said(stderr: string): string {
  return stderr.replace(/^error(?: from server(?: \(\w+\))?)?:\s*/i, "").trim();
}

/** A namespaced API path; every part has already been checked as a Kubernetes name. */
export function apiPath(
  groupVersion: string,
  namespace: string,
  plural: string,
  name: string,
  subresource: string,
): string {
  return `/apis/${groupVersion}/namespaces/${encodeURIComponent(namespace)}/${plural}/${encodeURIComponent(name)}/${subresource}`;
}
