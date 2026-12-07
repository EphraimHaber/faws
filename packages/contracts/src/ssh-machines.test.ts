import { describe, expect, it } from "vitest";

import {
  applySshMachineOp,
  parseJumpList,
  type SshMachine,
  sshMachineFormSchema,
  sshMachineListSchema,
} from "./ssh-machines.ts";

const machine = (id: string, name = id): SshMachine => ({
  id,
  name,
  host: `${id}.example.com`,
  user: "",
  port: 22,
  jump: [],
  notes: "",
});

describe("sshMachineListSchema", () => {
  it("drops only the entry it cannot read", () => {
    const parsed = sshMachineListSchema.parse([machine("a"), { id: "b" }, machine("c")]);
    expect(parsed.map((entry) => entry.id)).toEqual(["a", "c"]);
  });

  it("fills a bad port and jump list with their defaults", () => {
    const [parsed] = sshMachineListSchema.parse([{ ...machine("a"), port: "x", jump: "y" }]);
    expect(parsed?.port).toBe(22);
    expect(parsed?.jump).toEqual([]);
  });
});

describe("applySshMachineOp", () => {
  it("replaces an edited machine where it stood", () => {
    const list = [machine("a"), machine("b"), machine("c")];
    const next = applySshMachineOp(list, { op: "save", machine: machine("b", "renamed") });
    expect(next.map((entry) => entry.name)).toEqual(["a", "renamed", "c"]);
  });

  it("appends a new one and removes by id", () => {
    const added = applySshMachineOp([machine("a")], { op: "save", machine: machine("b") });
    expect(added.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(applySshMachineOp(added, { op: "remove", id: "a" })).toEqual([machine("b")]);
  });
});

describe("jump hosts", () => {
  it("splits on commas and spaces alike", () => {
    expect(parseJumpList("ops@bastion:2222, inner  third")).toEqual([
      "ops@bastion:2222",
      "inner",
      "third",
    ]);
  });

  it("refuses more hops than ssh would sensibly chain", () => {
    const result = sshMachineFormSchema.safeParse({
      name: "x",
      host: "x",
      port: 22,
      jump: Array.from({ length: 9 }, (_, index) => `h${index}`).join(","),
    });
    expect(result.success).toBe(false);
  });
});
