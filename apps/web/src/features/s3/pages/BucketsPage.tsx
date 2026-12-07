import { useNavigate } from "@tanstack/react-router";

import { BucketList } from "~/capabilities/object-storage/BucketList";
import { StorageConnectionProvider } from "~/capabilities/object-storage/connection";
import { ConnectionPicker } from "~/features/s3/components/ConnectionPicker";
import { NoEndpoint } from "~/features/s3/components/NoEndpoint";
import { type StorageBase, useS3Connection } from "~/features/s3/useS3Connection";

/** Every bucket on AWS (`/s3`), or on the saved endpoint in view (`/storage`). */
export function BucketsPage({ base }: { base: StorageBase }) {
  const { connection, endpointId } = useS3Connection(base);
  const navigate = useNavigate();

  if (!connection) return <NoEndpoint />;

  return (
    <StorageConnectionProvider connection={connection}>
      <BucketList
        toolbar={<ConnectionPicker base={base} />}
        onOpen={(bucket) =>
          void (endpointId
            ? navigate({
                to: "/storage/buckets/$bucket",
                params: { bucket },
                search: { connection: endpointId },
              })
            : navigate({ to: "/s3/buckets/$bucket", params: { bucket } }))
        }
      />
    </StorageConnectionProvider>
  );
}

/** AWS's bucket list, at `/s3/buckets`. */
export function AwsBucketsPage() {
  return <BucketsPage base="/s3" />;
}

/** A saved endpoint's bucket list, at `/storage/buckets`. */
export function StorageBucketsPage() {
  return <BucketsPage base="/storage" />;
}
