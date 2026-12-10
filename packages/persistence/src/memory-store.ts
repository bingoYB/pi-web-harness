import type { MemoryEntry } from "@pi-web/protocol";
import { fresh, matches, requireRecord } from "./shared.js";
import type { KeyValueStore, SessionRecord, Store } from "./types.js";

// Values are cloned on the way in and out, as IndexedDB does.
function keyValues<T>(): KeyValueStore<T> {
  const values = new Map<string, T>();
  return {
    async get(key) {
      return structuredClone(values.get(key));
    },
    async entries() {
      return structuredClone([...values.entries()]);
    },
    async set(key, value) {
      values.set(key, structuredClone(value));
    },
    async delete(key) {
      values.delete(key);
    },
  };
}

/** A process-local store for tests and hosts that do not need durability. */
export function createMemoryStore(): Store {
  const records = new Map<string, SessionRecord>(),
    entries = new Map<string, MemoryEntry>();
  return {
    name: `memory-${crypto.randomUUID()}`,
    async create() {
      const record = fresh();
      records.set(record.snapshot.id, record);
      return structuredClone(record);
    },
    async get(id) {
      return structuredClone(requireRecord(records.get(id)));
    },
    async list() {
      return structuredClone([...records.values()]);
    },
    async update(id, change) {
      const record = structuredClone(requireRecord(records.get(id)));
      change(record);
      records.set(id, structuredClone(record));
      return record;
    },
    memory: {
      async put(e) {
        entries.set(JSON.stringify([e.scope, e.id]), structuredClone(e));
      },
      async search(scope, q, tags) {
        return structuredClone(matches([...entries.values()], scope, q, tags));
      },
      async delete(scope, id) {
        entries.delete(JSON.stringify([scope, id]));
      },
    },
    providers: keyValues(),
    credentials: keyValues(),
    settings: keyValues(),
  };
}
