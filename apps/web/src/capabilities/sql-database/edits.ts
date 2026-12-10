import type { SqlCell, SqlEdit, SqlInputValue, SqlRowKey } from "@faws/kit";

/** what the grid holds before a commit: changed cells by row, new rows, and rows to delete. */
export interface PendingEdits {
  readonly updates: ReadonlyMap<string, { key: SqlRowKey; values: Record<string, SqlInputValue> }>;
  readonly inserts: ReadonlyArray<{ id: number; values: Record<string, SqlInputValue> }>;
  readonly deletes: ReadonlyMap<string, SqlRowKey>;
}

export const NO_EDITS: PendingEdits = { updates: new Map(), inserts: [], deletes: new Map() };

export function keyId(key: SqlRowKey): string {
  return JSON.stringify(Object.entries(key).toSorted(([a], [b]) => a.localeCompare(b)));
}

export function rowKey(
  primaryKey: ReadonlyArray<string>,
  columns: ReadonlyArray<{ name: string }>,
  row: ReadonlyArray<SqlCell>,
): SqlRowKey | null {
  if (primaryKey.length === 0) return null;
  const key: SqlRowKey = {};
  for (const name of primaryKey) {
    const index = columns.findIndex((column) => column.name === name);
    if (index === -1) return null;
    key[name] = row[index] ?? null;
  }
  return key;
}

export function pendingCount(edits: PendingEdits): number {
  return edits.updates.size + edits.inserts.length + edits.deletes.size;
}

export function setCell(
  edits: PendingEdits,
  key: SqlRowKey,
  column: string,
  value: SqlInputValue,
): PendingEdits {
  const id = keyId(key);
  const updates = new Map(edits.updates);
  const current = updates.get(id);
  updates.set(id, { key, values: { ...current?.values, [column]: value } });
  return { ...edits, updates };
}

export function revertCell(edits: PendingEdits, key: SqlRowKey, column: string): PendingEdits {
  const id = keyId(key);
  const current = edits.updates.get(id);
  if (!current) return edits;
  const { [column]: _removed, ...rest } = current.values;
  const updates = new Map(edits.updates);
  if (Object.keys(rest).length === 0) updates.delete(id);
  else updates.set(id, { key, values: rest });
  return { ...edits, updates };
}

export function toggleDelete(edits: PendingEdits, key: SqlRowKey): PendingEdits {
  const id = keyId(key);
  const deletes = new Map(edits.deletes);
  if (deletes.has(id)) deletes.delete(id);
  else deletes.set(id, key);
  return { ...edits, deletes };
}

let nextInsert = 1;

export function addInsert(edits: PendingEdits): PendingEdits {
  nextInsert += 1;
  return { ...edits, inserts: [...edits.inserts, { id: nextInsert, values: {} }] };
}

export function setInsertCell(
  edits: PendingEdits,
  id: number,
  column: string,
  value: SqlInputValue,
): PendingEdits {
  return {
    ...edits,
    inserts: edits.inserts.map((insert) =>
      insert.id === id ? { ...insert, values: { ...insert.values, [column]: value } } : insert,
    ),
  };
}

export function removeInsert(edits: PendingEdits, id: number): PendingEdits {
  return { ...edits, inserts: edits.inserts.filter((insert) => insert.id !== id) };
}

/** deletes win over updates to the same row, which would otherwise fail the batch. */
export function toBatch(edits: PendingEdits): SqlEdit[] {
  const batch: SqlEdit[] = [];
  for (const [id, update] of edits.updates) {
    if (!edits.deletes.has(id))
      batch.push({ kind: "update", key: update.key, values: update.values });
  }
  for (const insert of edits.inserts) batch.push({ kind: "insert", values: insert.values });
  for (const key of edits.deletes.values()) batch.push({ kind: "delete", key });
  return batch;
}

export function inputText(value: SqlInputValue | undefined): string | null | undefined {
  if (!value) return undefined;
  if (value.kind === "null") return null;
  if (value.kind === "default") return undefined;
  return value.text;
}
