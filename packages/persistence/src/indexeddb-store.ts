import type { MemoryEntry, ProviderProfile } from "@pi-web/protocol";
import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { fresh, matches, requireRecord } from "./shared.js";
import type { KeyValueStore, SessionRecord, Store } from "./types.js";

interface Database extends DBSchema {
  sessions: { key: string; value: SessionRecord };
  memory: {
    key: [string, string];
    value: MemoryEntry;
    indexes: { scope: string };
  };
  providers: { key: string; value: ProviderProfile };
  credentials: { key: string; value: unknown };
  settings: { key: string; value: unknown };
}

/**
 * Schema steps, in order. Step `n` takes a database from version `n` to `n + 1`
 * inside the upgrade transaction. A step is never edited once released: a new
 * change is a new step.
 */
const migrations: ((db: IDBPDatabase<Database>) => void)[] = [
  (db) => {
    db.createObjectStore("sessions", { keyPath: "snapshot.id" });
    db.createObjectStore("memory", { keyPath: ["scope", "id"] }).createIndex(
      "scope",
      "scope",
    );
  },
  (db) => {
    db.createObjectStore("providers");
    db.createObjectStore("credentials");
    db.createObjectStore("settings");
  },
];

/** The schema version this build reads and writes. */
export const SCHEMA_VERSION = migrations.length;

/** The durable store shared by every host that opens the same database name. */
export function createIndexedDBStore(name = "pi-web-harness"): Store {
  const db = openDB<Database>(name, SCHEMA_VERSION, {
    upgrade(db, oldVersion) {
      for (const step of migrations.slice(oldVersion)) step(db);
    },
    // A newer build in another tab wants to upgrade. Step aside: this tab works again after a reload.
    blocking(_current, _blocked, event) {
      (event.target as IDBDatabase).close();
    },
  });
  function keyValues<T>(
    store: "providers" | "credentials" | "settings",
  ): KeyValueStore<T> {
    return {
      async get(key) {
        return (await (await db).get(store, key)) as T | undefined;
      },
      async entries() {
        const tx = (await db).transaction(store);
        const [keys, values] = await Promise.all([
          tx.store.getAllKeys(),
          tx.store.getAll(),
        ]);
        return keys.map((key, i) => [key, values[i] as T]);
      },
      async set(key, value) {
        await (await db).put(store, value as never, key);
      },
      async delete(key) {
        await (await db).delete(store, key);
      },
    };
  }
  return {
    name,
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
    providers: keyValues("providers"),
    credentials: keyValues("credentials"),
    settings: keyValues("settings"),
  };
}
