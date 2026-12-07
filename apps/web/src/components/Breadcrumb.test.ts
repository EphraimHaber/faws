import { describe, expect, it } from "vitest";

import { deriveCrumbs } from "./Breadcrumb.tsx";
import { SERVICES } from "~/services/registry";

/**
 * The trail is derived from the pathname alone, so it is testable without a
 * router - and worth testing, because a crumb that points at a route nobody
 * registered is a dead end that renders perfectly.
 */

function paths(pathname: string): string[] {
  return deriveCrumbs(pathname).map((crumb) => crumb.to);
}

function labels(pathname: string): string[] {
  return deriveCrumbs(pathname).map((crumb) => crumb.label);
}

describe("deriveCrumbs", () => {
  it("gives the root a single crumb", () => {
    expect(deriveCrumbs("/")).toEqual([{ label: "Overview", to: "/" }]);
  });

  it("always starts at the overview, so there is a way up", () => {
    for (const path of ["/ecs/clusters", "/s3/buckets/b", "/ec2/instances", "/settings"]) {
      expect(paths(path)[0]).toBe("/");
    }
  });

  it("names the shell routes", () => {
    expect(labels("/logs")).toEqual(["Overview", "Diagnostics"]);
    expect(labels("/settings")).toEqual(["Overview", "Settings"]);
  });

  it("walks the ECS trail down to a service", () => {
    expect(labels("/ecs/clusters/prod/services/api")).toEqual([
      "Overview",
      "ECS",
      "Clusters",
      "prod",
      "api",
    ]);
  });

  it("shortens a task id rather than showing the whole thing", () => {
    expect(labels("/ecs/clusters/prod/tasks/0123456789abcdef0123").at(-1)).toBe(
      "task 0123456789ab",
    );
  });

  it("decodes a segment that had to be encoded", () => {
    expect(labels("/s3/buckets/my%2Fodd%20bucket").at(-1)).toBe("my/odd bucket");
  });

  it("puts self-hosted buckets and endpoints under Storage, not under S3", () => {
    expect(labels("/storage/endpoints")).toEqual(["Overview", "Object storage", "Endpoints"]);
    expect(labels("/storage/buckets/media")).toEqual([
      "Overview",
      "Object storage",
      "Buckets",
      "media",
    ]);
    expect(paths("/storage/buckets/media")).toEqual([
      "/",
      "/storage",
      "/storage/buckets",
      "/storage/buckets/media",
    ]);
  });

  it("names the Kubernetes sections as the registry writes them", () => {
    expect(labels("/kubernetes/workloads")).toEqual(["Overview", "Kubernetes", "Workloads"]);
    expect(labels("/kubernetes/virtual-machines")).toEqual([
      "Overview",
      "Kubernetes",
      "Virtual machines",
    ]);
    expect(paths("/kubernetes/contexts")).toEqual(["/", "/kubernetes", "/kubernetes/contexts"]);
  });

  it("never says cluster on a Kubernetes path, since that word is ECS's", () => {
    for (const path of ["/kubernetes", "/kubernetes/contexts", "/kubernetes/workloads"]) {
      for (const label of labels(path)) {
        expect(label.toLowerCase()).not.toContain("cluster");
      }
    }
  });

  it("names every registered section as the registry does", () => {
    for (const service of SERVICES) {
      for (const section of service.sections) {
        if (!section.to) continue;
        expect(deriveCrumbs(section.to).at(-1)).toEqual({ label: section.label, to: section.to });
      }
    }
  });

  it("stops at the service for an ECS path nobody registered", () => {
    expect(labels("/ecs/nodes")).toEqual(["Overview", "ECS"]);
  });

  it("stops at the section for a Kubernetes path nobody registered", () => {
    expect(labels("/kubernetes/nodes")).toEqual(["Overview", "Kubernetes"]);
  });

  it("names a log group whole, slashes and all", () => {
    expect(labels("/cloudwatch/log-groups/%2Faws%2Flambda%2Fapi")).toEqual([
      "Overview",
      "CloudWatch",
      "Log groups",
      "/aws/lambda/api",
    ]);
    expect(paths("/cloudwatch/log-groups/%2Faws%2Flambda%2Fapi").at(-1)).toBe(
      "/cloudwatch/log-groups/%2Faws%2Flambda%2Fapi",
    );
  });

  it("names a REST API by its name when one is known, and by its id until then", () => {
    expect(labels("/api-gateway/rest-apis/a1b2c3d4e5")).toEqual([
      "Overview",
      "API Gateway",
      "REST APIs",
      "a1b2c3d4e5",
    ]);
    const named = deriveCrumbs("/api-gateway/rest-apis/a1b2c3d4e5", {
      "/api-gateway/rest-apis/a1b2c3d4e5": "orders",
    });
    expect(named.at(-1)).toEqual({ label: "orders", to: "/api-gateway/rest-apis/a1b2c3d4e5" });
  });

  it("puts a tail of several groups under the log groups", () => {
    expect(labels("/cloudwatch/tail")).toEqual(["Overview", "CloudWatch", "Log groups", "Tail"]);
  });

  it("reaches the EC2 instance list", () => {
    // Stopping at "EC2" would leave the page it is on out of the trail.
    expect(labels("/ec2/instances")).toEqual(["Overview", "EC2", "Instances"]);
    expect(paths("/ec2/instances")).toEqual(["/", "/ec2", "/ec2/instances"]);
  });
});
