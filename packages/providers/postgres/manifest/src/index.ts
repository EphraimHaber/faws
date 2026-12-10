import { defineProvider } from "@faws/kit";

/** PostgreSQL databases reached by host and port: browse, filter, edit rows, run sql. */
export const postgresManifest = defineProvider({
  id: "postgres",
  label: "PostgreSQL",
  description: "Browse, query and edit PostgreSQL databases",
  icon: "database",
  order: 40,
  defaultEnabled: false,
  capabilities: ["sqlDatabase"],
  runtimeDefaults: {},
  services: [
    {
      id: "postgres",
      label: "PostgreSQL",
      description: "Tables, rows, a SQL console and schema diagrams for saved databases",
      icon: "database",
      status: "available",
      basePath: "/postgres",
      sections: [
        { id: "databases", label: "Databases", icon: "database", to: "/postgres/databases" },
      ],
    },
  ],
});
