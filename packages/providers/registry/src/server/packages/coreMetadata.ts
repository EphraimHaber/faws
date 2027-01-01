/** Python's package metadata: mail-style headers, then the long description. */
export interface CoreMetadata {
  /** Every value of every header, by its lowercase name. */
  readonly fields: ReadonlyMap<string, readonly string[]>;
  readonly description: string | null;
}

export function parseCoreMetadata(text: string): CoreMetadata {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const fields = new Map<string, string[]>();
  let last: string[] | null = null;
  let at = 0;
  for (; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (line === "") break;
    if (/^[ \t]/.test(line)) {
      // A folded value; old descriptions mark each line with a `|`.
      if (last) last[last.length - 1] += `\n${line.replace(/^(?: {7}\|| {8}|[ \t]+)/, "")}`;
      continue;
    }
    const header = /^([A-Za-z][A-Za-z0-9-]*):\s?(.*)$/.exec(line);
    if (!header) break;
    const name = (header[1] ?? "").toLowerCase();
    last = fields.get(name) ?? [];
    last.push(header[2] ?? "");
    fields.set(name, last);
  }
  const body = lines.slice(at + 1).join("\n");
  return { fields, description: body.trim() ? body : (fields.get("description")?.[0] ?? null) };
}
