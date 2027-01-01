import type { SshMachine } from "@faws/contracts";
import { describe, expect, it } from "vitest";

import { machineAddress, machineTarget } from "./machines";

const base: SshMachine = {
  id: "1",
  name: "db",
  host: "db.internal",
  user: "",
  port: 22,
  jump: [],
  notes: "",
};

describe("machineTarget", () => {
  it("dials directly and leaves user and port to ~/.ssh/config when unset", () => {
    expect(machineTarget(base)).toEqual({
      kind: "ssh",
      name: "db",
      transport: { via: "direct", host: "db.internal" },
    });
  });

  it("rides the jump chain and carries an explicit login and port", () => {
    expect(machineTarget({ ...base, user: "ops", port: 2222, jump: ["bastion"] })).toEqual({
      kind: "ssh",
      name: "db",
      transport: { via: "jump", host: "db.internal", jump: ["bastion"] },
      user: "ops",
      port: 2222,
    });
  });
});

describe("machineAddress", () => {
  it("writes what ssh would be given", () => {
    expect(machineAddress(base)).toBe("db.internal");
    expect(machineAddress({ ...base, user: "ops", port: 2222 })).toBe("ops@db.internal:2222");
  });
});
