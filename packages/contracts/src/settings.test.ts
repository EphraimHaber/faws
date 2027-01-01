import { describe, expect, it } from "vitest";

import {
  DEFAULT_LOG_GUTTER,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  applyPatch,
  DEFAULT_SETTINGS,
  MAX_SILENCE_ENTRIES,
  pruneSilenced,
  type SilenceEntry,
  settingsPatchSchema,
  updateFeedFormSchema,
  settingsSchema,
} from "./settings.ts";

function entry(arn: string, at: string): SilenceEntry {
  return { arn, label: arn, context: "", at };
}

describe("settingsSchema", () => {
  it("fills every section from an empty object", () => {
    expect(DEFAULT_SETTINGS.providers.aws.scope.profile).toBe("default");
    expect(DEFAULT_SETTINGS.logs.gutter).toBe(DEFAULT_LOG_GUTTER);
    expect(DEFAULT_SETTINGS.appearance.theme).toBe("dark");
    expect(DEFAULT_SETTINGS.terminal.recordByDefault).toBe(true);
    expect(DEFAULT_SETTINGS.silenced).toEqual({ dismissed: {}, muted: {} });
  });

  it("defaults the sidebar width, and clamps one that is out of range", () => {
    expect(DEFAULT_SETTINGS.layout.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    // A width outside the range is a value the rail cannot render usefully, so
    // it falls back rather than being honoured.
    expect(
      settingsSchema.parse({ layout: { sidebarWidth: MIN_SIDEBAR_WIDTH - 1 } }).layout,
    ).toEqual({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
    expect(
      settingsSchema.parse({ layout: { sidebarWidth: MAX_SIDEBAR_WIDTH + 1 } }).layout,
    ).toEqual({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
  });

  it("carries a layout patch through applyPatch", () => {
    // The easy miss: `settingsPatchSchema` is strict, so a section added there
    // but not to `applyPatch` validates and is then silently dropped.
    const patch = settingsPatchSchema.parse({ layout: { sidebarWidth: 300 } });
    expect(applyPatch(DEFAULT_SETTINGS, patch).layout.sidebarWidth).toBe(300);
  });

  it("carries a provider scope patch through applyPatch, leaving the rest of it", () => {
    // The easy miss, and the reason this test exists: `settingsPatchSchema` is
    // strict, so a section added there and forgotten in `applyPatch` validates
    // cleanly and is then dropped by the merge - which looks from the outside
    // exactly like a preference that will not stick.
    const patch = settingsPatchSchema.parse({
      providers: { kubernetes: { scope: { context: "prod", namespace: "payments" } } },
    });
    const next = applyPatch(DEFAULT_SETTINGS, patch);
    expect(next.providers.kubernetes).toEqual({
      enabled: true,
      scope: { context: "prod", namespace: "payments" },
      namespaces: {},
    });
    expect(next.providers.aws).toBe(DEFAULT_SETTINGS.providers.aws);
  });

  it("switches a provider off without touching where it was pointed", () => {
    const pointed = applyPatch(DEFAULT_SETTINGS, {
      providers: { aws: { scope: { profile: "prod" } } },
    });
    const off = applyPatch(pointed, { providers: { aws: { enabled: false } } });
    expect(off.providers.aws).toEqual({ enabled: false, scope: { profile: "prod", region: "" } });
  });

  it("starts every provider on, and falls back to on for a value that is not a boolean", () => {
    expect(DEFAULT_SETTINGS.providers.aws.enabled).toBe(true);
    expect(DEFAULT_SETTINGS.providers.kubernetes.enabled).toBe(true);
    expect(DEFAULT_SETTINGS.providers.s3.enabled).toBe(true);
    expect(
      settingsSchema.parse({ providers: { aws: { enabled: "no" } } }).providers.aws.enabled,
    ).toBe(true);
  });

  it("refuses a patch naming a provider this build does not have", () => {
    expect(() => settingsPatchSchema.parse({ providers: { azure: { enabled: true } } })).toThrow();
  });

  it("starts with no kube scope, meaning the kubeconfig's own", () => {
    expect(DEFAULT_SETTINGS.providers.kubernetes.scope).toEqual({ context: "", namespace: "" });
    expect(
      settingsSchema.parse({ providers: { kubernetes: { scope: { context: 7 } } } }).providers
        .kubernetes.scope.context,
    ).toBe("");
  });

  it("checks for stable updates by default, and carries a choice to stop", () => {
    expect(DEFAULT_SETTINGS.updates).toEqual({
      autoCheck: true,
      channel: "stable",
      feedUrl: "",
      skippedVersion: "",
      lastSeenVersion: "",
    });
    expect(settingsSchema.parse({ updates: { channel: "nightly" } }).updates.channel).toBe(
      "stable",
    );
    const patch = settingsPatchSchema.parse({ updates: { autoCheck: false } });
    expect(applyPatch(DEFAULT_SETTINGS, patch).updates.autoCheck).toBe(false);
  });

  it("updates from GitHub unless an http(s) folder is named", () => {
    const feedUrl = (value: unknown) =>
      settingsSchema.parse({ updates: { feedUrl: value } }).updates.feedUrl;
    expect(feedUrl(" https://nexus.corp/repository/faws/ ")).toBe(
      "https://nexus.corp/repository/faws/",
    );
    expect(feedUrl("file:///etc/passwd")).toBe("");
    expect(feedUrl(42)).toBe("");
    expect(updateFeedFormSchema.safeParse({ feedUrl: "nexus.corp" }).success).toBe(false);
    expect(updateFeedFormSchema.safeParse({ feedUrl: "" }).success).toBe(true);
  });

  it("starts the first-run screen not yet done", () => {
    expect(DEFAULT_SETTINGS.onboarding.completed).toBe(false);
  });

  it("leaves SSM shells on the default shell unless asked, and carries the choice", () => {
    expect(DEFAULT_SETTINGS.terminal.ssmBash).toBe(false);
    expect(settingsSchema.parse({ terminal: { ssmBash: "yes" } }).terminal.ssmBash).toBe(false);
    expect(applyPatch(DEFAULT_SETTINGS, { terminal: { ssmBash: true } }).terminal.ssmBash).toBe(
      true,
    );
  });

  it("allows 32 open sessions unless told otherwise, and never none", () => {
    expect(DEFAULT_SETTINGS.terminal.maxSessions).toBe(32);
    expect(settingsSchema.parse({ terminal: { maxSessions: 0 } }).terminal.maxSessions).toBe(32);
    expect(
      applyPatch(DEFAULT_SETTINGS, { terminal: { maxSessions: 64 } }).terminal.maxSessions,
    ).toBe(64);
  });

  it("keeps a finished deploy on screen for two minutes unless told otherwise, and carries the choice", () => {
    expect(DEFAULT_SETTINGS.ecs.deployedLingerSeconds).toBe(120);
    expect(
      settingsSchema.parse({ ecs: { deployedLingerSeconds: 45 } }).ecs.deployedLingerSeconds,
    ).toBe(120);
    const patch = settingsPatchSchema.parse({ ecs: { deployedLingerSeconds: 0 } });
    expect(applyPatch(DEFAULT_SETTINGS, patch).ecs.deployedLingerSeconds).toBe(0);
  });

  it("costs one bad leaf only itself", () => {
    const parsed = settingsSchema.parse({ version: 1, logs: { gutter: "nope", taskGutter: 200 } });
    expect(parsed.logs.gutter).toBe(DEFAULT_LOG_GUTTER);
    expect(parsed.logs.taskGutter).toBe(200);
  });

  it("rejects a gutter narrower than the floor by falling back", () => {
    expect(settingsSchema.parse({ logs: { gutter: 4 } }).logs.gutter).toBe(DEFAULT_LOG_GUTTER);
  });

  it("replaces a section of the wrong type with a defaulted one", () => {
    expect(settingsSchema.parse({ version: 1, providers: "nonsense" }).providers).toEqual(
      DEFAULT_SETTINGS.providers,
    );
    expect(
      settingsSchema.parse({ providers: { aws: { scope: "nonsense" } } }).providers.aws.scope,
    ).toEqual(DEFAULT_SETTINGS.providers.aws.scope);
  });

  it("only accepts refresh intervals that are on the menu", () => {
    expect(settingsSchema.parse({ refresh: { seconds: 60 } }).refresh.seconds).toBe(60);
    expect(settingsSchema.parse({ refresh: { seconds: 7 } }).refresh.seconds).toBe(30);
    // A missing key coerces to nothing, not to 0 - an interval that isn't even
    // on the menu is exactly what the membership check exists to stop.
    expect(settingsSchema.parse({ refresh: {} }).refresh.seconds).toBe(30);
  });
});

describe("settingsPatchSchema", () => {
  it("accepts a partial section", () => {
    expect(settingsPatchSchema.parse({ logs: { gutter: 90 } })).toEqual({ logs: { gutter: 90 } });
  });

  it("refuses a silenced patch rather than dropping it silently", () => {
    expect(settingsPatchSchema.safeParse({ silenced: { muted: {} } }).success).toBe(false);
  });
});

describe("silencedSettingsSchema", () => {
  it("costs one unreadable entry only itself", () => {
    const parsed = settingsSchema.parse({
      silenced: {
        muted: { good: entry("good", "2026-01-01T00:00:00.000Z"), broken: { arn: "" } },
        dismissed: {},
      },
    });
    expect(Object.keys(parsed.silenced.muted)).toEqual(["good"]);
  });
});

describe("pruneSilenced", () => {
  it("leaves a map under the cap alone", () => {
    const muted = { a: entry("a", "2026-01-01T00:00:00.000Z") };
    expect(pruneSilenced({ dismissed: {}, muted }).muted).toBe(muted);
  });

  it("evicts the oldest entries once the cap is passed", () => {
    const muted: Record<string, SilenceEntry> = {};
    for (let i = 0; i < MAX_SILENCE_ENTRIES + 10; i++) {
      // Lexicographic order on an ISO stamp is chronological order.
      muted[`arn-${i}`] = entry(`arn-${i}`, `2026-01-01T00:00:${String(i).padStart(5, "0")}Z`);
    }
    const pruned = pruneSilenced({ dismissed: {}, muted }).muted;
    expect(Object.keys(pruned)).toHaveLength(MAX_SILENCE_ENTRIES);
    expect(pruned["arn-0"]).toBeUndefined();
    expect(pruned[`arn-${MAX_SILENCE_ENTRIES + 9}`]).toBeDefined();
  });
});

describe("s3 endpoints", () => {
  const endpoint = {
    id: "abc",
    name: "MinIO",
    endpoint: "https://s3.corp.internal:9000",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { mode: "stored", ref: "cred-1" },
    tls: {
      verify: true,
      caPaths: [],
      caPem: null,
      clientCertPath: null,
      clientKeyPath: null,
      servername: null,
      pinnedSha256: null,
    },
    features: { storageMetrics: false, presign: true },
    revision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("keeps the endpoints it can read and drops only the ones it cannot", () => {
    const parsed = settingsSchema.parse({
      providers: {
        s3: { connections: [endpoint, { id: "broken" }, { ...endpoint, id: "def", name: "Ceph" }] },
      },
    });

    expect(parsed.providers.s3.connections.map((entry) => entry.id)).toEqual(["abc", "def"]);
  });

  it("turns an endpoint with an unreadable section back into a safe default", () => {
    const parsed = settingsSchema.parse({
      providers: { s3: { connections: [{ ...endpoint, tls: "nonsense" }] } },
    });

    expect(parsed.providers.s3.connections[0]?.tls.verify).toBe(true);
  });

  it("has no endpoints in a file written before they existed", () => {
    expect(settingsSchema.parse({ version: 1 }).providers.s3.connections).toEqual([]);
  });
});
