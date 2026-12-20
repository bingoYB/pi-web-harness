import { HarnessError, type MemoryEntry } from "@pi-web-harness/protocol";
import type { SessionRecord } from "./types.js";

export const DEFAULT_PAGE_SIZE = 50;

export function fresh(): SessionRecord {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: "",
    createdAt: now,
    updatedAt: now,
    sequence: 0,
    reserved: 0,
    run: null,
    messageCount: 0,
    entryCount: 0,
  };
}

/** A session's title when the user gave none: the start of its first input, on one line. */
export function sessionTitle(input: string) {
  const line = input.trim().replace(/\s+/g, " ");
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

export function requireRecord(record: SessionRecord | undefined) {
  if (!record)
    throw new HarnessError("SESSION_NOT_FOUND", "Session does not exist");
  return record;
}

/** Where a page of sessions continues: the order key of its last session. */
export function encodeCursor(record: SessionRecord) {
  return JSON.stringify([record.updatedAt, record.id]);
}

export function decodeCursor(cursor: string): [number, string] {
  try {
    const key: unknown = JSON.parse(cursor);
    if (
      Array.isArray(key) &&
      key.length === 2 &&
      typeof key[0] === "number" &&
      typeof key[1] === "string"
    )
      return [key[0], key[1]];
  } catch {
    // Reported below.
  }
  throw new HarnessError("INVALID_COMMAND", "Invalid session list cursor");
}

/** A browser's quota error as the typed error clients can act on. */
export function storageError(error: unknown) {
  return error instanceof Error && error.name === "QuotaExceededError"
    ? new HarnessError(
        "STORAGE_QUOTA",
        "The browser's storage quota for this origin is used up",
      )
    : error;
}

/** Case-insensitive substring match on text. Every requested tag must be present. */
export function matches(
  entries: MemoryEntry[],
  scope: string,
  query: string,
  tags: string[],
) {
  return entries.filter(
    (e) =>
      e.scope === scope &&
      e.text.toLowerCase().includes(query.toLowerCase()) &&
      tags.every((t) => e.tags.includes(t)),
  );
}
