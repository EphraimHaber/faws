/**
 * Text as the key presses that type it on a US keyboard.
 *
 * A guest sees which key was pressed and applies its own layout, so this is
 * right only where that layout is US - which is what a fresh image has. A
 * character no US key makes is sent by its own keysym, for a guest that can
 * make something of it.
 */
export interface KeyPress {
  readonly keysym: number;
  readonly code: string | null;
  readonly shift: boolean;
}

const ROWS: ReadonlyArray<readonly [plain: string, shifted: string, codes: readonly string[]]> = [
  [
    "`1234567890-=",
    "~!@#$%^&*()_+",
    ["Backquote", ..."1234567890".split("").map((digit) => `Digit${digit}`), "Minus", "Equal"],
  ],
  [
    "[]\\;',./",
    '{}|:"<>?',
    ["BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash"],
  ],
];

const KEYS = new Map<string, { code: string; shift: boolean }>();
for (const [plain, shifted, codes] of ROWS) {
  for (const [at, code] of codes.entries()) {
    KEYS.set(plain[at]!, { code, shift: false });
    KEYS.set(shifted[at]!, { code, shift: true });
  }
}
for (const letter of "abcdefghijklmnopqrstuvwxyz") {
  const code = `Key${letter.toUpperCase()}`;
  KEYS.set(letter, { code, shift: false });
  KEYS.set(letter.toUpperCase(), { code, shift: true });
}
KEYS.set(" ", { code: "Space", shift: false });

export function keyPresses(text: string): KeyPress[] {
  return [...text.replaceAll("\r\n", "\n")].map((character) => {
    if (character === "\n") return { keysym: 0xff0d, code: "Enter", shift: false };
    if (character === "\t") return { keysym: 0xff09, code: "Tab", shift: false };
    const point = character.codePointAt(0) ?? 0;
    // Latin-1 keysyms are the characters themselves; the rest are offset.
    const keysym = point < 0x100 ? point : 0x1000000 + point;
    const key = KEYS.get(character);
    return { keysym, code: key?.code ?? null, shift: key?.shift ?? false };
  });
}
