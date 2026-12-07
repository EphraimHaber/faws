import { defineProvider } from "@faws/kit";

/**
 * S3-compatible object storage that is not AWS: MinIO, Ceph, Garage, a NAS.
 *
 * Its connections are saved endpoints rather than something discovered on
 * disk, often on a network with its own certificate authority.
 */
export const s3compatManifest = defineProvider({
  id: "s3",
  label: "Storage",
  description: "S3-compatible storage on your own network",
  icon: "warehouse",
  order: 30,
  defaultEnabled: true,
  capabilities: ["objectStorage"],
  runtimeDefaults: {},
  services: [
    {
      // Its own pages rather than a mode of AWS's S3 pages, so buckets on a
      // MinIO or a NAS stay reachable with AWS switched off.
      id: "storage",
      label: "Object storage",
      description: "Buckets on your own S3-compatible endpoints, and the endpoints themselves",
      icon: "warehouse",
      status: "available",
      basePath: "/storage",
      sections: [
        { id: "buckets", label: "Buckets", icon: "database", to: "/storage/buckets" },
        { id: "endpoints", label: "Endpoints", icon: "plug", to: "/storage/endpoints" },
      ],
    },
  ],
});
