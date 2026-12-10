import { HarnessError, type MemoryEntry } from "@pi-web/protocol";
import type { SessionRecord } from "./types.js";

export function fresh(): SessionRecord {
  return {
    snapshot: { id: crypto.randomUUID(), sequence: 0, messages: [], run: null },
    requests: [],
    transcript: [],
  };
}

export function requireRecord(record: SessionRecord | undefined) {
  if (!record)
    throw new HarnessError("SESSION_NOT_FOUND", "Session does not exist");
  return record;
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
