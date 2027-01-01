/**
 * Socket.IO event contracts, shared by `apps/server` and `apps/web`.
 *
 * Three namespaces:
 *   - default (`/`)      - server log fan-out and renderer navigation.
 *   - `/exec`            - interactive SSH / SSM / ECS Exec terminal streams.
 *   - `/storage-scan`    - recursive key walks, streamed and cancellable.
 */
import type {
  ExecHandshakeAuth,
  ExecPrompt,
  ExecPromptResponse,
  LogEvent,
  SettingsChangedPayload,
  WriteMode,
} from "@faws/contracts";
import type {
  ConnectionRef,
  StorageObjectSummary,
  StoragePrefixRollup,
  StorageScanProgress,
} from "@faws/kit";

export interface ServerToClientEvents {
  "log:line": (payload: { json: string }) => void;
  /** Main process asking the renderer to navigate (menu accelerators). */
  nav: (payload: { target: string }) => void;
  /** Tail of a CloudWatch log group the renderer subscribed to. */
  "logs:event": (payload: { subscriptionId: string; events: ReadonlyArray<LogEvent> }) => void;
  "logs:error": (payload: { subscriptionId: string; message: string }) => void;
  /**
   * Preferences changed, from this window or another one.
   *
   * The whole settings object, not a delta: it is small, and it makes a
   * reconnect and an update indistinguishable on the client, which removes
   * the entire class of "patch applied to the wrong base". `originId` is the
   * window that caused it, so that window can ignore its own echo.
   */
  "settings:changed": (payload: SettingsChangedPayload) => void;
  /**
   * Write mode changed, in this window or another one.
   *
   * Broadcast for the same reason settings are, but the stakes are higher:
   * two windows disagreeing about whether deletion is armed is precisely the
   * state the second switch exists to prevent.
   */
  "write-mode:changed": (payload: WriteMode) => void;
}

export interface ClientToServerEvents {
  "logs:subscribe": (payload: {
    subscriptionId: string;
    profile: string;
    region: string;
    logGroup: string;
    logStreamPrefix?: string;
  }) => void;
  "logs:unsubscribe": (payload: { subscriptionId: string }) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  readonly connectedAt: string;
}

/**
 * Handshake `auth` payload for a `/exec` connection.
 *
 * Defined in `@faws/contracts` because it is a zod schema first: the server
 * parses the handshake rather than trusting it, and the client builds one from
 * the same definition. Re-exported here so both sides can keep importing their
 * socket types from one place.
 */
export type { ExecHandshakeAuth } from "@faws/contracts";

export interface ExecServerToClientEvents {
  /**
   * The shell is there. Picking one back up carries its recent output, which
   * stands in for everything the terminal showed before: in one message, so it
   * can be told apart from output that is new.
   */
  "exec:ready": (payload: {
    sessionId: string;
    resumed: boolean;
    replay: Uint8Array | null;
  }) => void;
  /**
   * Terminal output, as bytes.
   *
   * Not a string: a PTY emits bytes, and a UTF-8 code point routinely splits
   * across two reads. Decoding each chunk server-side would cut those sequences
   * at arbitrary offsets and emit replacement characters - xterm's own
   * `write(Uint8Array)` carries the partial sequence across chunks instead.
   * Bytes also mean a stray `cat` of a binary, or a mouse report, survives.
   */
  "exec:data": (payload: { chunk: Uint8Array }) => void;
  "exec:exit": (payload: { code: number | null; reason: string | null }) => void;
  "exec:error": (payload: { code: string; userMessage: string }) => void;
  /**
   * Progress while connecting. SSH over an SSM tunnel takes several seconds,
   * and a blank terminal for that long reads as a hang.
   */
  "exec:status": (payload: { message: string }) => void;
  /** A decision only the person can make; the session waits for the answer. */
  "exec:prompt": (payload: ExecPrompt) => void;
  "exec:recording": (payload: { path: string | null }) => void;
}

export interface ExecClientToServerEvents {
  "exec:input": (payload: { chunk: Uint8Array }) => void;
  "exec:resize": (payload: { cols: number; rows: number }) => void;
  /** How much output the terminal has drawn since it last said so. */
  "exec:ack": (payload: { bytes: number }) => void;
  "exec:close": () => void;
  "exec:prompt:response": (payload: ExecPromptResponse) => void;
}

export interface ExecInterServerEvents {
  ping: () => void;
}

export interface ExecSocketData {
  /** Assigned by the namespace middleware once the handshake has parsed. */
  auth: ExecHandshakeAuth;
}

/**
 * Handshake `auth` for a `/storage-scan` connection.
 *
 * A scan belongs to its connection rather than to a message, so closing the
 * socket is one of the ways to cancel it: leaving the page cannot leave a walk
 * running against someone's bucket.
 */
export interface StorageScanHandshakeAuth {
  readonly scanId: string;
  /** Which provider and connection the bucket is reached through. */
  readonly ref: ConnectionRef;
  readonly bucket: string;
  readonly prefix: string;
  /** Absent walks every key, which is what a size rollup asks for. */
  readonly pattern?: string;
  readonly maxObjects: number;
  readonly maxSeconds: number;
}

export interface StorageScanServerToClientEvents {
  "scan:chunk": (payload: { objects: ReadonlyArray<StorageObjectSummary> }) => void;
  "scan:progress": (payload: StorageScanProgress) => void;
  "scan:done": (payload: { progress: StorageScanProgress; rollup: StoragePrefixRollup }) => void;
  "scan:error": (payload: { code: string; userMessage: string }) => void;
}

export interface StorageScanClientToServerEvents {
  "scan:cancel": () => void;
}

export interface StorageScanInterServerEvents {
  ping: () => void;
}

export interface StorageScanSocketData {
  readonly auth: StorageScanHandshakeAuth;
}
