import { defineProvider } from "@faws/kit";

/**
 * Registries of things that are built elsewhere: container images in Quay and
 * its like, and npm, Cargo and PyPI packages. All of it goes straight to the
 * registry's own API, with no Docker, npm, cargo or pip installed.
 */
export const registryManifest = defineProvider({
  id: "registry",
  label: "Registries",
  description: "Push and browse container images, and npm, Cargo and PyPI packages",
  icon: "warehouse",
  order: 50,
  defaultEnabled: false,
  capabilities: [],
  runtimeDefaults: {},
  services: [
    {
      id: "registry",
      label: "Container images",
      description: "Push image archives to Quay and other registries, and look at what is there",
      icon: "container",
      status: "available",
      basePath: "/registry",
      sections: [
        { id: "push", label: "Push images", icon: "rocket", to: "/registry/push" },
        { id: "repositories", label: "Repositories", icon: "layers", to: "/registry/repositories" },
        { id: "registries", label: "Registries", icon: "plug", to: "/registry/registries" },
      ],
    },
    {
      id: "packages",
      label: "Packages",
      description: "Publish npm, Cargo and PyPI packages from files, and look at what is there",
      icon: "boxes",
      status: "available",
      basePath: "/packages",
      sections: [
        { id: "publish", label: "Publish", icon: "rocket", to: "/packages/publish" },
        { id: "browse", label: "Browse", icon: "boxes", to: "/packages/browse" },
        { id: "package-registries", label: "Registries", icon: "plug", to: "/packages/registries" },
      ],
    },
  ],
});
