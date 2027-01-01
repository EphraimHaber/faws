/**
 * Enough of a VNC server (RFB 3.8, no password) for a client to draw a picture
 * from and send keys to: one framebuffer, sent raw whenever it is asked for.
 */
import type { Duplex } from "node:stream";

const WIDTH = 640;
const HEIGHT = 400;

export interface FakeScreenInput {
  /** X11 keysyms, in the order they were pressed. */
  readonly keys: number[];
  readonly clicks: Array<{ x: number; y: number }>;
}

export function serveFakeScreen(stream: Duplex, input: FakeScreenInput): void {
  let held = Buffer.alloc(0);
  let wake: (() => void) | null = null;
  stream.on("data", (chunk: Buffer) => {
    held = Buffer.concat([held, chunk]);
    wake?.();
  });
  stream.on("error", () => undefined);
  const take = async (length: number): Promise<Buffer> => {
    while (held.length < length) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    const taken = held.subarray(0, length);
    held = held.subarray(length);
    return taken;
  };

  const talk = async () => {
    stream.write("RFB 003.008\n");
    await take(12);
    stream.write(Buffer.from([1, 1])); // One security type: none.
    await take(1);
    stream.write(Buffer.alloc(4)); // Accepted.
    await take(1);
    const name = Buffer.from("fake guest");
    const init = Buffer.alloc(24);
    init.writeUInt16BE(WIDTH, 0);
    init.writeUInt16BE(HEIGHT, 2);
    init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16], 4);
    init.writeUInt32BE(name.length, 20);
    stream.write(Buffer.concat([init, name]));

    for (let sent = false; ;) {
      const [kind] = await take(1);
      if (kind === 0) await take(19);
      else if (kind === 2) await take(4 * (await take(3)).readUInt16BE(1));
      else if (kind === 3) {
        await take(9);
        if (!sent) stream.write(picture());
        sent = true;
      } else if (kind === 4) {
        const event = await take(7);
        if (event[0]) input.keys.push(event.readUInt32BE(3));
      } else if (kind === 5) {
        const event = await take(5);
        if (event[0]) input.clicks.push({ x: event.readUInt16BE(1), y: event.readUInt16BE(3) });
      } else if (kind === 6) await take((await take(7)).readUInt32BE(3));
      else return stream.end();
    }
  };
  void talk();
}

function picture(): Buffer {
  const head = Buffer.alloc(16);
  head.writeUInt16BE(1, 2);
  head.writeUInt16BE(WIDTH, 8);
  head.writeUInt16BE(HEIGHT, 10);
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let at = 0; at < WIDTH * HEIGHT; at += 1) {
    pixels.writeUInt32LE((((at % WIDTH) >> 2) << 8) | ((at / WIDTH) >> 1), at * 4);
  }
  return Buffer.concat([head, pixels]);
}
