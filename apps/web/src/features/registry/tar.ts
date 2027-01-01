/**
 * Writes a tar in the browser, as a blob made of the files themselves, so an
 * unpacked image can be sent as the one file the server reads.
 */
const BLOCK = 512;

export function packTar(entries: ReadonlyArray<{ path: string; file: Blob }>): Blob {
  const parts: BlobPart[] = [];
  for (const { path, file } of entries) {
    const name = new TextEncoder().encode(path);
    if (name.length > 100) {
      // A name too long for the header goes before it as an entry of its own.
      parts.push(header(new TextEncoder().encode("././@LongLink"), name.length + 1, "L"));
      parts.push(name, new Uint8Array(padding(name.length + 1) + 1));
    }
    parts.push(header(name.slice(0, 100), file.size, "0"), file);
    parts.push(new Uint8Array(padding(file.size)));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  return new Blob(parts);
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

function header(name: Uint8Array, size: number, type: string): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(BLOCK);
  const text = (value: string, at: number) => block.set(new TextEncoder().encode(value), at);
  block.set(name, 0);
  text("0000644\0", 100);
  text("0000000\0", 108);
  text("0000000\0", 116);
  if (size < 8 ** 11) {
    text(`${size.toString(8).padStart(11, "0")}\0`, 124);
  } else {
    // Past 8 GiB the size is binary, with the top bit saying so.
    block[124] = 0x80;
    for (let at = 135, rest = size; at > 124 && rest > 0; at -= 1, rest = Math.floor(rest / 256)) {
      block[at] = rest % 256;
    }
  }
  text("00000000000\0", 136);
  text(" ".repeat(8), 148);
  text(type, 156);
  text("ustar\u000000", 257);
  const sum = block.reduce((total, byte) => total + byte, 0);
  text(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}
