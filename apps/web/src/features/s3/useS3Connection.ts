import { awsConnectionRef, s3EndpointRef } from "@faws/contracts";
import type { ConnectionRef } from "@faws/kit";
import { useSearch } from "@tanstack/react-router";
import * as React from "react";

import { useS3Connections } from "~/features/s3/useS3Connections";
import { useAwsScope } from "~/stores/scope";

/**
 * Which pages a bucket list or bucket lives under: AWS's S3 (`/s3`) or the
 * Storage provider's own (`/storage`), which works with AWS switched off.
 */
export type StorageBase = "/s3" | "/storage";

export interface S3PageConnection {
  /**
   * What every storage query on the page is keyed by. Null on a `/storage`
   * page while no endpoint is saved, so nothing asks AWS on its behalf.
   */
  readonly connection: ConnectionRef | null;
  /** The saved endpoint in view, or undefined on an AWS page. */
  readonly endpointId: string | undefined;
}

/**
 * The storage system a bucket page reads.
 *
 * `/s3` pages read AWS through the profile and region in the title bar.
 * `/storage` pages read the saved endpoint a `connection` search param names,
 * or the first one saved when the link names none. Keeping it in the URL is
 * what lets a pinned bucket or a shared link come back to the same endpoint.
 */
export function useS3Connection(base: StorageBase): S3PageConnection {
  const { connection: named } = useSearch({ strict: false }) as { connection?: string };
  const saved = useS3Connections();
  const aws = useAwsScope();
  const endpointId = base === "/storage" ? (named ?? saved[0]?.id) : undefined;
  return React.useMemo(
    () =>
      base === "/s3"
        ? { connection: awsConnectionRef(aws), endpointId: undefined }
        : { connection: endpointId ? s3EndpointRef(endpointId) : null, endpointId },
    [base, endpointId, aws],
  );
}
