/**
 * Orders version numbers, for lists and for deciding what is newest. Covers
 * semantic versions and the common forms of Python's (`1.2rc1`, `1.2.post1`).
 */
interface Parts {
  readonly release: number[];
  /** Null for a release; compared part by part otherwise. */
  readonly pre: Array<number | string> | null;
  readonly post: number;
}

function parse(version: string): Parts {
  const bare = version.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const release = /^(?:\d+!)?(\d+(?:\.\d+)*)/.exec(bare)?.[1] ?? "";
  const rest = bare.slice(bare.indexOf(release) + release.length);
  const post = /^[.-]?(?:post|rev|r)[.-]?(\d*)$/i.exec(rest);
  const numbers = release.split(".").map(Number);
  if (post) return { release: numbers, pre: null, post: Number(post[1] || 0) + 1 };
  const pre = rest.replace(/^[.-]/, "").match(/\d+|[a-z]+/gi);
  return {
    release: numbers,
    pre: pre?.map((part) => (/^\d+$/.test(part) ? Number(part) : part.toLowerCase())) ?? null,
    post: 0,
  };
}

export function isPrerelease(version: string): boolean {
  return parse(version).pre !== null;
}

export function compareVersions(a: string, b: string): number {
  const left = parse(a);
  const right = parse(b);
  for (let at = 0; at < Math.max(left.release.length, right.release.length); at += 1) {
    const difference = (left.release[at] ?? 0) - (right.release[at] ?? 0);
    if (difference !== 0) return difference;
  }
  if (left.pre === null || right.pre === null) {
    if (left.pre === right.pre) return left.post - right.post;
    // `1.0-rc.1` comes before `1.0`.
    return left.pre === null ? 1 : -1;
  }
  for (let at = 0; at < Math.max(left.pre.length, right.pre.length); at += 1) {
    const x = left.pre[at];
    const y = right.pre[at];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    // `dev` sorts before `alpha`, `beta` and `rc` in Python.
    if (x === "dev") return -1;
    if (y === "dev") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Newest first, leaving the given list alone. */
export function newestFirst<T>(items: readonly T[], version: (item: T) => string): T[] {
  return items.toSorted((a, b) => compareVersions(version(b), version(a)));
}
