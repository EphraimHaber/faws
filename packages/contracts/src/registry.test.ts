import { describe, expect, it } from "vitest";

import {
  parseImageName,
  type RegistryConnection,
  registryConnectionInputSchema,
  registryConnectionListSchema,
  ruleMatches,
  suggestTarget,
} from "./registry.ts";

const quay = (
  rules: RegistryConnection["rules"] = [],
  namespace = "quayorg",
): Pick<RegistryConnection, "host" | "namespace" | "rules"> => ({
  host: "quay.example.com",
  namespace,
  rules,
});
const at = (...args: Parameters<typeof suggestTarget>) => {
  const { repository, tag } = suggestTarget(...args);
  return `${repository}:${tag}`;
};

describe("parseImageName", () => {
  it("splits a name the way Docker does", () => {
    expect(parseImageName("quay.io/org/app:1.2")).toEqual({
      host: "quay.io",
      repository: "org/app",
      tag: "1.2",
    });
    expect(parseImageName("localhost:5000/app")).toEqual({
      host: "localhost:5000",
      repository: "app",
      tag: null,
    });
    expect(parseImageName("org/app@sha256:ab")).toMatchObject({
      host: null,
      repository: "org/app",
    });
  });
});

describe("where an image goes", () => {
  const rules = [
    { pattern: "base/*", namespace: "quayorg/base" },
    { pattern: "*-operator", namespace: "operators" },
  ];

  it("follows the first rule its name or its folder fits", () => {
    expect(at("registry.local/base/ubi9:9.4", "x.tar", quay(rules))).toBe("quayorg/base/ubi9:9.4");
    expect(at(null, "images/base/ubi9.tar", quay(rules))).toBe("quayorg/base/ubi9:latest");
    expect(suggestTarget("base/ubi9:1", "x.tar", quay(rules)).rule?.pattern).toBe("base/*");
    expect(at("shop/api:2", "x.tar", quay(rules))).toBe("quayorg/api:2");
  });

  it("does not take part of a folder's name for the folder", () => {
    expect(ruleMatches("base/*", "database/postgres:1", "x.tar")).toBe(false);
    expect(ruleMatches("base/*", "app:1", "base/app.tar")).toBe(true);
    expect(ruleMatches("[z-a]", "app:1", "app.tar")).toBe(false);
  });

  it("leaves an image already named for the registry where it says", () => {
    expect(at("quay.example.com/team/app:3", "x.tar", quay())).toBe("team/app:3");
  });

  it("makes a name out of the file's when there is none", () => {
    expect(at(null, "My App_v2.tar.gz", quay([], ""))).toBe("my-app-v2:latest");
  });
});

describe("a saved registry", () => {
  it("takes the host out of an address, and refuses a path", () => {
    const host = (value: string) =>
      registryConnectionInputSchema.safeParse({ name: "Quay", host: value }).data?.host;
    expect(host("https://quay.example.com/")).toBe("quay.example.com");
    expect(host("localhost:5000")).toBe("localhost:5000");
    expect(host("quay.io/org")).toBeUndefined();
  });

  it("loses only its broken rules, and the list only its broken records", () => {
    const [kept, ...rest] = registryConnectionListSchema.parse([
      { id: "a", host: "quay.io", rules: [{ pattern: "a/*", namespace: "b" }, { pattern: 1 }] },
      { host: "no id" },
    ]);
    expect(kept?.rules).toEqual([{ pattern: "a/*", namespace: "b" }]);
    expect(rest).toEqual([]);
  });
});
