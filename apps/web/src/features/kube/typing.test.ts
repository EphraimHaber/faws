import { expect, it } from "vitest";

import { keyPresses } from "./typing.ts";

it("types as a US keyboard does", () => {
  expect(keyPresses("aA;:~\n")).toEqual([
    { keysym: 0x61, code: "KeyA", shift: false },
    { keysym: 0x41, code: "KeyA", shift: true },
    { keysym: 0x3b, code: "Semicolon", shift: false },
    { keysym: 0x3a, code: "Semicolon", shift: true },
    { keysym: 0x7e, code: "Backquote", shift: true },
    { keysym: 0xff0d, code: "Enter", shift: false },
  ]);
  for (let point = 0x20; point < 0x7f; point += 1) {
    expect(keyPresses(String.fromCharCode(point))[0]?.code).not.toBeNull();
  }
  expect(keyPresses("é€")).toEqual([
    { keysym: 0xe9, code: null, shift: false },
    { keysym: 0x10020ac, code: null, shift: false },
  ]);
});
