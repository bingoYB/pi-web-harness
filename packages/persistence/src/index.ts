import { openDB, type DBSchema } from "idb";
import { HarnessError, type Session, type MemoryEntry } from "@pi-web/protocol";

export interface SessionRecord {
  snapshot: Session;
  requests: { key: string; runId: string; input: string }[];
  transcript: unknown[];
}
export interface SessionStore {
  create(): Promise<SessionRecord>;
  get(id: string): Promise<SessionRecord>;
  list(): Promise<SessionRecord[]>;
  /** The callback is synchronous. Its read and write share one transaction. */
  update(
    id: string,
    change: (record: SessionRecord) => void,
  ): Promise<SessionRecord>;
}
export interface MemoryStore {
  put(entry: MemoryEntry): Promise<void>;
  search(scope: string, query: string, tags: string[]): Promise<MemoryEntry[]>;
  delete(scope: string, id: string): Promise<void>;
}
export interface Store extends SessionStore {
  memory: MemoryStore;
}
function fresh(): SessionRecord {
  return {
    snapshot: { id: crypto.randomUUID(), sequence: 0, messages: [], run: null },
    requests: [],
    transcript: [],
  };
}
function requireRecord(record: SessionRecord | undefined) {
  if (!record)
    throw new HarnessError("SESSION_NOT_FOUND", "Session does not exist");
  return record;
}
function matches(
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
export function createMemoryStore(): Store {
  const records = new Map<string, SessionRecord>(),
    entries = new Map<string, MemoryEntry>();
  return {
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
  };
}
interface Database extends DBSchema {
  sessions: { key: string; value: SessionRecord };
  memory: {
    key: [string, string];
    value: MemoryEntry;
    indexes: { scope: string };
  };
}
export function createIndexedDBStore(name = "pi-web-harness"): Store {
  const db = openDB<Database>(name, 1, {
    upgrade(db) {
      db.createObjectStore("sessions", { keyPath: "snapshot.id" });
      db.createObjectStore("memory", { keyPath: ["scope", "id"] }).createIndex(
        "scope",
        "scope",
      );
    },
  });
  return {
    async create() {
      const r = fresh();
      await (await db).add("sessions", r);
      return r;
    },
    async get(id) {
      return requireRecord(await (await db).get("sessions", id));
    },
    async list() {
      return (await db).getAll("sessions");
    },
    async update(id, change) {
      const tx = (await db).transaction("sessions", "readwrite");
      const r = requireRecord(await tx.store.get(id));
      change(r);
      await tx.store.put(r);
      await tx.done;
      return r;
    },
    memory: {
      async put(e) {
        await (await db).put("memory", e);
      },
      async search(scope, q, tags) {
        return matches(
          await (await db).getAllFromIndex("memory", "scope", scope),
          scope,
          q,
          tags,
        );
      },
      async delete(scope, id) {
        await (await db).delete("memory", [scope, id]);
      },
    },
  };
}
