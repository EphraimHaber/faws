import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ExecHandshakeAuth } from "@faws/contracts";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { settingsStore } from "../settings/settings.instance.ts";
import type { ExecDriver, ExecDriverFactory, ExecSink } from "./exec.service.ts";
import {
  acknowledge,
  attachSession,
  closeAllSessions,
  closeSession,
  detachSession,
  listSessions,
  resizeSession,
  type SessionClient,
  writeToSession,
} from "./session.registry.ts";

// Before anything asks for the store, which would otherwise be the real one.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "faws-sessions-"));
process.env["FAWS_DATA_DIR"] = dir;

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");

const auth = (extra: object = {}) =>
  ({
    kind: "ssh",
    sessionId: "s1",
    transport: { via: "direct", host: "box" },
    cols: 80,
    rows: 24,
    record: false,
    attach: false,
    ...extra,
  }) as unknown as ExecHandshakeAuth;

function client() {
  const seen: string[] = [];
  const made: SessionClient = {
    data: (chunk) => seen.push(text(chunk)),
    exit: (_code, reason) => seen.push(`exit: ${reason}`),
    error: () => {},
    status: () => {},
    prompt: () => {},
  };
  return { made, seen };
}

/** A far end whose connect finishes when told to. */
function farEnd() {
  const written: string[] = [];
  const driver = {
    write: (chunk: Uint8Array) => void written.push(text(chunk)),
    resize: vi.fn(),
    close: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  } satisfies ExecDriver;
  let sink: ExecSink | undefined;
  let connected: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  const factory: ExecDriverFactory = async (_auth, given, ctx) => {
    sink = given;
    signal = ctx.signal;
    await new Promise<void>((resolve) => {
      connected = resolve;
    });
    return driver;
  };
  return {
    driver,
    written,
    factory,
    connected: () => connected?.(),
    print: (line: string) => sink?.data(Buffer.from(line)),
    aborted: () => signal?.aborted,
  };
}

afterAll(async () => {
  await settingsStore().flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

const stateOf = () => listSessions().map((session) => session.state);

afterEach(async () => {
  vi.useRealTimers();
  await closeAllSessions("test over");
});

describe("a session that is still connecting", () => {
  it("keeps what is typed for the shell that is coming", async () => {
    const far = farEnd();
    const a = client();
    const opening = attachSession(auth(), a.made, far.factory);
    writeToSession("s1", a.made, Buffer.from("ls\n"));
    far.connected();
    await opening;
    expect(far.written).toEqual(["ls\n"]);
  });

  it("is picked up by a page that reloaded, at its size", async () => {
    const far = farEnd();
    const before = client();
    const after = client();
    const opening = attachSession(auth(), before.made, far.factory);
    detachSession("s1", before.made, "reload");
    const again = attachSession(
      auth({ attach: true, cols: 100, rows: 30 }),
      after.made,
      far.factory,
    );
    far.connected();
    await opening;
    expect(await again).toMatchObject({ resumed: true });
    expect(far.driver.resize).toHaveBeenLastCalledWith(100, 30);
    expect(stateOf()).toEqual(["running"]);
  });

  it("is not left running for good when its window closed meanwhile", async () => {
    vi.useFakeTimers();
    const far = farEnd();
    const a = client();
    const opening = attachSession(auth(), a.made, far.factory);
    detachSession("s1", a.made, "closed");
    far.connected();
    await opening;
    expect(stateOf()).toEqual(["detached"]);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(far.driver.close).toHaveBeenCalled();
    expect(stateOf()).toEqual([]);
  });

  it("closes the shell that arrives after it was closed", async () => {
    const far = farEnd();
    const opening = attachSession(auth(), client().made, far.factory);
    await closeSession("s1", "closed by client");
    expect(far.aborted()).toBe(true);
    far.connected();
    await expect(opening).rejects.toThrow("given up");
    expect(far.driver.close).toHaveBeenCalled();
  });
});

describe("how many may be open", () => {
  const open = async (id: string) => {
    const far = farEnd();
    const opening = attachSession(auth({ sessionId: id }), client().made, far.factory);
    far.connected();
    await opening;
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    settingsStore().update({ terminal: { maxSessions: 32 } });
  });

  it("follows the setting as it changes", async () => {
    settingsStore().update({ terminal: { maxSessions: 1 } });
    await open("a");
    await expect(open("b")).rejects.toThrow("raise the limit in Settings");
    settingsStore().update({ terminal: { maxSessions: 2 } });
    await open("b");
    expect(stateOf()).toHaveLength(2);
  });

  it("takes the environment's word over the setting", async () => {
    vi.stubEnv("FAWS_EXEC_MAX_SESSIONS", "1");
    await open("a");
    await expect(open("b")).rejects.toThrow("FAWS_EXEC_MAX_SESSIONS");
  });

  it("goes by the setting when the environment's is not a number", async () => {
    vi.stubEnv("FAWS_EXEC_MAX_SESSIONS", "lots");
    await open("a");
    await open("b");
    expect(stateOf()).toHaveLength(2);
  });
});

describe("a session that changes hands", () => {
  async function running() {
    const far = farEnd();
    const a = client();
    const opening = attachSession(auth(), a.made, far.factory);
    far.connected();
    await opening;
    return { far, a };
  }

  it("replays once, in the answer rather than as output", async () => {
    const { far, a } = await running();
    far.print("hello");
    detachSession("s1", a.made, "blink");
    far.print(" again");
    const b = client();
    const { replay } = await attachSession(auth({ attach: true }), b.made, far.factory);
    expect(replay && text(replay)).toBe("hello again");
    expect(b.seen).toEqual([]);
  });

  it("listens only to whoever holds it, and is not detached by the one before", async () => {
    const { far, a } = await running();
    const b = client();
    await attachSession(auth({ attach: true }), b.made, far.factory);
    expect(a.seen).toEqual(["exit: picked up in another window"]);

    far.driver.resize.mockClear();
    writeToSession("s1", a.made, Buffer.from("old"));
    resizeSession("s1", a.made, 10, 10);
    detachSession("s1", a.made, "ping timeout");
    writeToSession("s1", b.made, Buffer.from("new"));
    expect(far.written).toEqual(["new"]);
    expect(far.driver.resize).not.toHaveBeenCalled();
    expect(stateOf()).toEqual(["running"]);
  });

  it("makes the shell wait for a terminal that is behind", async () => {
    const { far, a } = await running();
    const chunk = "x".repeat(600 * 1024);
    far.print(chunk);
    expect(far.driver.pause).not.toHaveBeenCalled();
    far.print(chunk);
    expect(far.driver.pause).toHaveBeenCalledTimes(1);
    acknowledge("s1", a.made, 600 * 1024);
    expect(far.driver.resume).not.toHaveBeenCalled();
    acknowledge("s1", a.made, 500 * 1024);
    expect(far.driver.resume).toHaveBeenCalledTimes(1);
  });

  it("does not wait for a terminal that has gone", async () => {
    const { far, a } = await running();
    far.print("x".repeat(1100 * 1024));
    detachSession("s1", a.made, "reload");
    expect(far.driver.resume).toHaveBeenCalledTimes(1);
  });
});
