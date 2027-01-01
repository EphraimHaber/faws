/**
 * What a drop onto a terminal says in that terminal.
 *
 * Written into the session's output rather than shown by the client, so it is
 * in the scrollback where the shell's own account of the same minutes is, and
 * is still there after a reload. The shell never sees any of it.
 *
 * A drop says one line when it starts and one when it ends, however many files
 * it holds, and a line for each file that failed.
 */
const CYAN = "\x1b[36m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const RESET = "\x1b[0m";

/** A folder refused file by file says so this many times, and then counts. */
const MAX_FAILURES = 10;

/** A file's name is not ours, and can hold an escape sequence. */
export function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "?");
}

export interface Drop {
  /** The one file or folder that was dropped, or null for several things. */
  readonly name: string | null;
  /** Whether `name` is a folder. */
  readonly folder: boolean;
  /** How many files it holds in all. */
  readonly files: number;
  /** Where it goes: the file's or folder's own path, or the folder that several go into. */
  readonly target: string;
}

export class DropReport {
  private copied = 0;
  private failed = 0;
  private stopped = false;
  private readonly drop: Drop;
  private readonly print: (text: string) => void;

  constructor(drop: Drop, print: (text: string) => void) {
    this.drop = drop;
    this.print = print;
    this.line(CYAN, `⇡ uploading ${this.what}…`);
  }

  /** True once every file has been accounted for. */
  get done(): boolean {
    return this.stopped || this.copied + this.failed >= this.drop.files;
  }

  succeed(): void {
    if (this.done) return;
    this.copied += 1;
    this.finish();
  }

  fail(reason: string): void {
    if (this.done) return;
    this.failed += 1;
    if (this.failed <= MAX_FAILURES) this.line(RED, `✗ ${reason}`);
    this.finish();
  }

  /** The client went away or cancelled: no more of it is coming. */
  cutOff(): void {
    if (this.done) return;
    this.stopped = true;
    const progress = this.single ? "" : ` after ${this.copied} of ${this.drop.files} files`;
    this.line(RED, `✗ ${this.what}: the upload was stopped${progress}`);
  }

  private get single(): boolean {
    return this.drop.files === 1 && !this.drop.folder;
  }

  private get what(): string {
    const { name, folder, files } = this.drop;
    const count = `${files} ${files === 1 ? "file" : "files"}`;
    if (name === null) return count;
    return folder ? `${name}/ (${count})` : name;
  }

  private finish(): void {
    if (!this.done) return;
    if (this.failed === 0) {
      this.line(GREEN, `✓ ${this.what} → ${this.drop.target}`);
      return;
    }
    // The one file's own line has said it.
    if (this.single) return;
    if (this.failed > MAX_FAILURES) {
      this.line(RED, `✗ and ${this.failed - MAX_FAILURES} more`);
    }
    this.line(RED, `✗ ${this.copied} of ${this.drop.files} files → ${this.drop.target}`);
  }

  private line(color: string, text: string): void {
    this.print(`\r\n${color}${printable(text)}${RESET}\r\n`);
  }
}
