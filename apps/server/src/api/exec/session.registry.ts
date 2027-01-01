/**
 * Every live session, and the only thing that owns one.
 *
 * The split that makes this work: a driver produces bytes and knows nothing
 * about sockets, while the registry owns the socket, the replay buffer, the
 * state machine and the prompt broker. That is what lets a tab's socket drop
 * and come back without any driver containing a line of reconnect logic, and it
 * is why `ExecSink` exists rather than handing drivers the socket directly.
 *
 * Sessions are keyed by the client-generated `sessionId`, which outlives the
 * socket that created it - that key is the whole basis of reattach.
 */
import type { ExecHandshakeAuth, ExecPrompt, ExecPromptResponse } from "@faws/contracts";

import { createLogger } from "../../shared/logger.ts";
import { settingsStore } from "../settings/settings.instance.ts";
import type { ExecContext, ExecDriver, ExecDriverFactory, ExecSink } from "./exec.service.ts";
import { ExecSessionError } from "./errors.ts";
import { PromptBroker } from "./prompts.ts";
import { startRecording, type Recorder } from "./recorder.ts";
import { OutputRingBuffer } from "./ringBuffer.ts";
import { DEFAULT_TIMERS, SessionMachine, type SessionTimers } from "./session.state.ts";

const log = createLogger("exec");

/**
 * Bounds, all overridable by env because the right value depends on the
 * machine rather than on us. How many may run at once is a setting too.
 *
 * The concurrency caps are not a policy about how many terminals a person
 * should want - they are a guard against a bug. A reconnect loop that spawns a
 * session per attempt should hit a wall rather than fork-bomb the machine with
 * plugin children.
 */
const MAX_STARTS_PER_MINUTE = envInt("FAWS_EXEC_MAX_STARTS_PER_MINUTE", 20);
const SCROLLBACK_BYTES = envInt("FAWS_EXEC_SCROLLBACK_BYTES", 256 * 1024);

/**
 * How far a client may fall behind before its shell is made to wait, and where
 * it carries on. A `cat` of something huge otherwise queues all of it, here and
 * in the browser, and Ctrl+C seems to do nothing until that has been drawn.
 */
const BEHIND_BYTES = 1024 * 1024;
const CAUGHT_UP_BYTES = 256 * 1024;

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** The session limit the environment sets, which wins over the setting, or null. */
export function maxSessionsFromEnv(): number | null {
  return envInt("FAWS_EXEC_MAX_SESSIONS", 0) || null;
}

/** Read for every start, so a changed setting needs no restart. */
function maxSessions(): number {
  return maxSessionsFromEnv() ?? settingsStore().get().settings.terminal.maxSessions;
}

function timersFromEnv(): SessionTimers {
  return {
    connectMs: envInt("FAWS_EXEC_CONNECT_MS", DEFAULT_TIMERS.connectMs),
    graceMs: envInt("FAWS_EXEC_GRACE_MS", DEFAULT_TIMERS.graceMs),
    // Off by default: a shell left open on purpose is the normal case.
    idleMs: Number.parseInt(process.env["FAWS_EXEC_IDLE_MS"] ?? "0", 10) || 0,
  };
}

/** What the registry needs from whoever is currently holding the session. */
export interface SessionClient {
  data(chunk: Uint8Array): void;
  exit(code: number | null, reason: string | null): void;
  error(code: string, userMessage: string): void;
  status(message: string): void;
  prompt(prompt: ExecPrompt): void;
}

interface Session {
  readonly id: string;
  readonly kind: ExecHandshakeAuth["kind"];
  readonly target: string;
  readonly profile: string | null;
  readonly region: string | null;
  readonly startedAt: string;
  readonly machine: SessionMachine;
  readonly buffer: OutputRingBuffer;
  readonly broker: PromptBroker;
  client: SessionClient | null;
  driver: ExecDriver | null;
  /** Settles once the driver is there, or has failed to be. */
  started: Promise<void>;
  readonly abort: AbortController;
  /** Typed before there was a shell to type into. */
  readonly early: Uint8Array[];
  /** Sent to the client and not yet drawn by it. */
  behind: number;
  paused: boolean;
  readonly recorder: Recorder | null;
  /** Geometry the client last reported, replayed to the driver on reattach. */
  cols: number;
  rows: number;
}

const sessions = new Map<string, Session>();
const recentStarts: number[] = [];

function schedule(ms: number, fn: () => void): () => void {
  const handle = setTimeout(fn, ms);
  // A pending session timer must not be the reason the process stays up.
  handle.unref?.();
  return () => clearTimeout(handle);
}

/** A label for logs and the sessions list; never a secret. */
function describeTarget(auth: ExecHandshakeAuth): string {
  switch (auth.kind) {
    case "ecs":
      return `${auth.cluster}/${auth.taskId}/${auth.containerName}`;
    case "ssm":
      return auth.instanceId;
    case "ssh":
      return auth.transport.via === "direct" || auth.transport.via === "jump"
        ? auth.transport.host
        : auth.transport.instanceId;
    case "kube":
      return auth.target.tool === "virtctl"
        ? `${auth.context}/${auth.namespace}/${auth.target.vm}`
        : `${auth.context}/${auth.namespace}/${auth.target.pod}`;
  }
}

function scopeOf(auth: ExecHandshakeAuth): { profile: string | null; region: string | null } {
  if (auth.kind === "ecs" || auth.kind === "ssm") {
    return { profile: auth.profile, region: auth.region };
  }
  // A kube session is scoped by context and namespace, which are not these two
  // fields and are not AWS's: an account switch must not look like it moved it.
  if (auth.kind === "kube") return { profile: null, region: null };
  const transport = auth.transport;
  if (transport.via === "ec2-instance-connect" || transport.via === "ssm-tunnel") {
    return { profile: transport.profile, region: transport.region };
  }
  return { profile: null, region: null };
}

function admitStart(): void {
  const now = Date.now();
  while (recentStarts.length > 0 && now - (recentStarts[0] ?? 0) > 60_000) recentStarts.shift();
  const limit = maxSessions();
  if (sessions.size >= limit) {
    throw new ExecSessionError(
      "TooManySessions",
      `Already running ${limit} ${limit === 1 ? "session" : "sessions"}. Close one before opening another, or raise the limit in ${maxSessionsFromEnv() === null ? "Settings" : "FAWS_EXEC_MAX_SESSIONS"}.`,
    );
  }
  if (recentStarts.length >= MAX_STARTS_PER_MINUTE) {
    throw new ExecSessionError(
      "TooManySessions",
      "Too many sessions started in the last minute. Wait a moment and try again.",
    );
  }
  recentStarts.push(now);
}

/**
 * Binds a client to a session.
 *
 * `attach` is the difference between "resume this" and "open this". A tab
 * restored after a page reload asks to resume, and if the session is gone -
 * the grace window lapsed, or the server restarted - it is told so rather than
 * quietly given a new one. Silently starting fresh would mean a reload with
 * several tabs open opens that many new remote shells, on hosts the person did
 * not ask to be on again, and bills the account for each. Reopening is a
 * decision, so it stays a button.
 */
export async function attachSession(
  auth: ExecHandshakeAuth,
  client: SessionClient,
  factory: ExecDriverFactory,
): Promise<{ resumed: boolean; replay: Uint8Array | null }> {
  const existing = sessions.get(auth.sessionId);
  if (existing && !existing.machine.isTerminal) {
    resume(existing, auth, client);
    // It may still be connecting, and then this client waits with it.
    await existing.started;
    const replay = existing.buffer.snapshot();
    log.info({ sessionId: existing.id, bytes: replay.length }, "session resumed");
    return { resumed: true, replay };
  }

  if (auth.attach) {
    throw new ExecSessionError(
      "SessionGone",
      "That session is no longer running. It ended while this page was closed.",
    );
  }

  admitStart();
  await start(auth, client, factory);
  return { resumed: false, replay: null };
}

function resume(session: Session, auth: ExecHandshakeAuth, client: SessionClient): void {
  // Two windows cannot both hold one shell. A socket that died without the
  // server noticing yet is told too, and does not hear it.
  session.client?.exit(null, "picked up in another window");
  session.client = client;
  if (session.machine.state.name === "detached") session.machine.transition("running");
  caughtUp(session);
  session.cols = auth.cols;
  session.rows = auth.rows;

  // Size the far end before replaying, so the bytes land in a terminal the
  // shape the client actually has.
  session.driver?.resize(auth.cols, auth.rows);
}

async function start(
  auth: ExecHandshakeAuth,
  client: SessionClient,
  factory: ExecDriverFactory,
): Promise<void> {
  const scope = scopeOf(auth);
  const sessionLog = log.child({ sessionId: auth.sessionId, kind: auth.kind });

  const session: Session = {
    id: auth.sessionId,
    kind: auth.kind,
    target: describeTarget(auth),
    profile: scope.profile,
    region: scope.region,
    startedAt: new Date().toISOString(),
    machine: new SessionMachine({
      timers: timersFromEnv(),
      schedule,
      onEnter: (state, previous) => {
        sessionLog.info(
          { from: previous.name, to: state.name, reason: state.reason },
          "session state",
        );
        if (state.name === "closing") void closeSession(auth.sessionId, state.reason ?? "closing");
      },
    }),
    buffer: new OutputRingBuffer(SCROLLBACK_BYTES),
    broker: new PromptBroker({
      deliver: (prompt) => {
        if (!session.client) return false;
        session.client.prompt(prompt);
        return true;
      },
      schedule,
    }),
    client,
    driver: null,
    started: Promise.resolve(),
    abort: new AbortController(),
    early: [],
    behind: 0,
    paused: false,
    recorder: auth.record
      ? startRecording({
          sessionId: auth.sessionId,
          kind: auth.kind,
          target: describeTarget(auth),
          profile: scope.profile,
          region: scope.region,
          cols: auth.cols,
          rows: auth.rows,
        })
      : null,
    cols: auth.cols,
    rows: auth.rows,
  };

  sessions.set(auth.sessionId, session);

  const sink: ExecSink = {
    data: (chunk) => output(session, chunk),
    exit: (code, reason) => {
      session.client?.exit(code, reason);
      session.machine.transition("closing", { reason: reason ?? "driver exited", code });
    },
    error: (code, userMessage) => session.client?.error(code, userMessage),
    status: (message) => session.client?.status(message),
  };

  session.started = open(session, auth, sink, sessionLog, factory);
  await session.started;
  if (session.recorder) session.client?.status(`Recording to ${session.recorder.path}`);
}

/** Output for everyone who keeps it: the replay, the recording and the client. */
function output(session: Session, chunk: Uint8Array): void {
  session.buffer.append(chunk);
  session.recorder?.output(chunk);
  if (!session.client) return;
  session.client.data(chunk);
  session.behind += chunk.length;
  if (session.behind > BEHIND_BYTES && !session.paused && session.driver?.pause) {
    session.paused = true;
    session.driver.pause();
  }
}

/** Runs the driver's connect, and settles what happened to the session while it ran. */
async function open(
  session: Session,
  auth: ExecHandshakeAuth,
  sink: ExecSink,
  sessionLog: ExecContext["log"],
  factory: ExecDriverFactory,
): Promise<void> {
  let driver: ExecDriver;
  try {
    driver = await factory(auth, sink, {
      log: sessionLog,
      signal: session.abort.signal,
      ask: async (prompt) => {
        session.machine.setWaitingForUser(true);
        try {
          return await session.broker.ask(prompt);
        } finally {
          session.machine.setWaitingForUser(false);
        }
      },
    });
    if (session.abort.signal.aborted) {
      // Closed while it was connecting; nobody is left to close this shell.
      await driver.close("closed while connecting");
      throw new Error("closed while connecting");
    }
  } catch (err) {
    sessions.delete(auth.sessionId);
    session.recorder?.close();
    session.machine.dispose();
    session.broker.close("the session failed to start");
    const reason: unknown = session.abort.signal.reason;
    throw reason instanceof ExecSessionError ? reason : err;
  }

  session.driver = driver;
  // The size it was asked for at may be one the window no longer has.
  if (session.cols !== auth.cols || session.rows !== auth.rows) {
    driver.resize(session.cols, session.rows);
  }
  for (const chunk of session.early.splice(0)) driver.write(chunk);
  session.machine.transition("running");
  // The window went away while it connected: held for the grace period, as any
  // other shell is, rather than for good.
  if (!session.client) session.machine.transition("detached", { reason: "no client" });
}

/** Forgets how far behind the client was, and lets the shell print again. */
function caughtUp(session: Session): void {
  session.behind = 0;
  if (!session.paused) return;
  session.paused = false;
  session.driver?.resume?.();
}

/** The session, if this client is the one holding it. */
function heldBy(sessionId: string, client: SessionClient): Session | null {
  const session = sessions.get(sessionId);
  return session?.client === client && !session.machine.isTerminal ? session : null;
}

/** The client has drawn this much more of what it was sent. */
export function acknowledge(sessionId: string, client: SessionClient, bytes: number): void {
  const session = heldBy(sessionId, client);
  if (!session) return;
  session.behind = Math.max(0, session.behind - bytes);
  if (session.behind < CAUGHT_UP_BYTES && session.paused) {
    session.paused = false;
    session.driver?.resume?.();
  }
}

export function writeToSession(sessionId: string, client: SessionClient, chunk: Uint8Array): void {
  const session = heldBy(sessionId, client);
  if (!session) return;
  session.machine.noteInput();
  session.recorder?.input(chunk);
  if (session.driver) session.driver.write(chunk);
  else session.early.push(chunk);
}

export function resizeSession(
  sessionId: string,
  client: SessionClient,
  cols: number,
  rows: number,
): void {
  const session = heldBy(sessionId, client);
  if (!session) return;
  session.cols = cols;
  session.rows = rows;
  session.recorder?.resize(cols, rows);
  session.driver?.resize(cols, rows);
}

/**
 * The far end's files for an open session, for a drop onto its terminal.
 * Null when the session is gone or its kind cannot take files.
 */
export async function sessionFiles(sessionId: string) {
  const session = sessions.get(sessionId);
  if (!session || session.machine.isTerminal || !session.driver?.files) return null;
  // A copy is use, as typing is.
  session.machine.noteInput();
  return {
    target: session.target,
    files: await session.driver.files(),
    /** Prints in the terminal, as if the far end had. The shell is not told. */
    print: (text: string) => {
      if (sessions.get(sessionId) === session) output(session, Buffer.from(text, "utf8"));
    },
  };
}

/** The folder an open session's shell is in, or null when it cannot say. */
export async function sessionFolder(sessionId: string): Promise<string | null> {
  return (await sessions.get(sessionId)?.driver?.folder?.()) ?? null;
}

export function answerSessionPrompt(
  sessionId: string,
  client: SessionClient,
  response: ExecPromptResponse,
): void {
  heldBy(sessionId, client)?.broker.answer(response);
}

/**
 * The client's socket went away. The session is held for the grace window
 * rather than torn down, so a dropped websocket does not kill a running shell.
 * A socket that somebody has already replaced detaches nothing.
 */
export function detachSession(sessionId: string, client: SessionClient, reason: string): void {
  const session = heldBy(sessionId, client);
  if (!session) return;
  session.client = null;
  // It keeps printing meanwhile, so what is replayed later is up to date.
  caughtUp(session);
  // Outstanding questions are refused now rather than at their own timeout:
  // a driver blocked on something nobody can see holds a connection for nothing.
  session.broker.abandon("the client disconnected before answering");
  session.machine.transition("detached", { reason });
}

export async function closeSession(sessionId: string, reason: string): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);

  session.abort.abort(
    new ExecSessionError("ConnectTimeout", `The connection was given up: ${reason}.`),
  );
  session.broker.close(reason);
  // A reader that is paused would never see its child end.
  caughtUp(session);
  try {
    await session.driver?.close(reason);
  } catch (err) {
    log.warn({ err, sessionId }, "driver close failed");
  }
  session.recorder?.close();
  session.machine.transition("closed", { reason });
  session.machine.dispose();
  session.buffer.clear();
}

/** Tears everything down on shutdown, so no plugin child outlives the server. */
export async function closeAllSessions(reason: string): Promise<void> {
  await Promise.all([...sessions.keys()].map((id) => closeSession(id, reason)));
}

export function listSessions(): ReadonlyArray<{
  sessionId: string;
  kind: ExecHandshakeAuth["kind"];
  target: string;
  profile: string | null;
  region: string | null;
  startedAt: string;
  state: string;
  recordingPath: string | null;
}> {
  return [...sessions.values()].map((session) => ({
    sessionId: session.id,
    kind: session.kind,
    target: session.target,
    profile: session.profile,
    region: session.region,
    startedAt: session.startedAt,
    state: session.machine.state.name,
    recordingPath: session.recorder?.path ?? null,
  }));
}
