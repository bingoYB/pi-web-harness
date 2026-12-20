import type {
  MemoryEntry,
  Message,
  ProviderProfile,
  Run,
} from "@pi-web-harness/protocol";
import {
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  openDB,
  type StoreNames,
} from "idb";
import { migrateSessions } from "./migrate-sessions.js";
import {
  DEFAULT_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  fresh,
  matches,
  requireRecord,
  storageError,
} from "./shared.js";
import type {
  AttachmentRecord,
  HistoryEntry,
  KeyValueStore,
  RequestRecord,
  SessionRecord,
  SessionWriter,
  Store,
} from "./types.js";

export interface Database extends DBSchema {
  sessions: {
    key: string;
    value: SessionRecord;
    indexes: { updated: [number, string] };
  };
  messages: {
    key: [string, number];
    value: { sessionId: string; index: number; message: Message };
  };
  entries: {
    key: [string, number];
    value: HistoryEntry & { sessionId: string; index: number };
  };
  runs: {
    key: string;
    value: Run & { sessionId: string };
    indexes: { session: string };
  };
  requests: {
    key: [string, string];
    value: RequestRecord & { sessionId: string };
  };
  attachments: {
    key: [string, string];
    value: AttachmentRecord & { sessionId: string };
  };
  memory: {
    key: [string, string];
    value: MemoryEntry;
    indexes: { scope: string };
  };
  providers: { key: string; value: ProviderProfile };
  credentials: { key: string; value: unknown };
  settings: { key: string; value: unknown };
}

export type UpgradeTransaction = IDBPTransaction<
  Database,
  StoreNames<Database>[],
  "versionchange"
>;

/**
 * Schema steps, in order. Step `n` takes a database from version `n` to `n + 1`
 * inside the upgrade transaction. A step is never edited once released: a new
 * change is a new step. A step that moves data awaits only requests of the
 * upgrade transaction, which keeps that transaction open.
 */
const migrations: ((
  db: IDBPDatabase<Database>,
  tx: UpgradeTransaction,
) => void | Promise<void>)[] = [
  (db) => {
    // v0.1. The session store was keyed by "snapshot.id" then. Step 3 replaces it.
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
  migrateSessions,
  (db) => {
    // v0.7. Files the user attached, apart from the history that names them.
    db.createObjectStore("attachments", { keyPath: ["sessionId", "id"] });
  },
];

/** The schema version this build reads and writes. */
export const SCHEMA_VERSION = migrations.length;

const SESSION_STORES = [
  "sessions",
  "messages",
  "entries",
  "runs",
  "requests",
  "attachments",
] as const;

/** Every key of one session in a store keyed by `[sessionId, x]`, from `x = from` on. */
const owned = (sessionId: string, from: number | string) =>
  IDBKeyRange.bound([sessionId, from], [sessionId, []]);

/** The durable store shared by every host that opens the same database name. */
export function createIndexedDBStore(name = "pi-web-harness"): Store {
  const db = openDB<Database>(name, SCHEMA_VERSION, {
    upgrade(db, oldVersion, _newVersion, tx) {
      // A failed step must not leave a half-converted database behind.
      void (async () => {
        for (const step of migrations.slice(oldVersion)) await step(db, tx);
      })().catch((error) => {
        console.error("Schema migration failed", error);
        try {
          tx.abort();
        } catch {
          // Already finished. The open request reports the failure.
        }
      });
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
  async function transact<T>(
    sessionId: string,
    mode: "readonly" | "readwrite",
    work: (tx: SessionWriter) => Promise<T>,
  ): Promise<T> {
    // Typed as read-write: a reader never reaches the write methods below.
    const tx = (await db).transaction(SESSION_STORES, mode as "readwrite");
    // A failed write surfaces through `tx.done`, so the request itself may reject unobserved.
    const queue = (request: Promise<unknown>) => {
      request.catch(() => undefined);
    };
    const sessions = tx.objectStore("sessions");
    const messages = tx.objectStore("messages");
    const entries = tx.objectStore("entries");
    const requests = tx.objectStore("requests");
    const runs = tx.objectStore("runs");
    const attachments = tx.objectStore("attachments");
    try {
      const result = await work({
        async session() {
          return requireRecord(await sessions.get(sessionId));
        },
        async messages(from = 0) {
          return (await messages.getAll(owned(sessionId, from))).map(
            (record) => record.message,
          );
        },
        async entries(from = 0) {
          return (await entries.getAll(owned(sessionId, from))).map(
            ({ runId, message }) => ({
              ...(runId === undefined ? {} : { runId }),
              message,
            }),
          );
        },
        async request(requestId) {
          const record = await requests.get([sessionId, requestId]);
          if (!record) return undefined;
          const { sessionId: _owner, ...rest } = record;
          return rest;
        },
        async attachment(id) {
          const record = await attachments.get([sessionId, id]);
          if (!record) return undefined;
          const { sessionId: _owner, ...rest } = record;
          return rest;
        },
        putAttachment(record) {
          queue(attachments.put({ ...record, sessionId }));
        },
        putSession(record) {
          queue(sessions.put(record));
        },
        putMessage(index, message) {
          queue(messages.put({ sessionId, index, message }));
        },
        putEntry(index, entry) {
          queue(entries.put({ ...entry, sessionId, index }));
        },
        putRequest(record) {
          queue(requests.put({ ...record, sessionId }));
        },
        async expireRequests(time) {
          let cursor = await requests.openCursor(owned(sessionId, ""));
          while (cursor) {
            if (cursor.value.createdAt < time) await cursor.delete();
            cursor = await cursor.continue();
          }
        },
        putRun(run) {
          queue(runs.put({ ...run, sessionId }));
        },
        remove() {
          queue(sessions.delete(sessionId));
          queue(messages.delete(owned(sessionId, 0)));
          queue(entries.delete(owned(sessionId, 0)));
          queue(requests.delete(owned(sessionId, "")));
          queue(attachments.delete(owned(sessionId, "")));
          queue(
            (async () => {
              let cursor = await runs.index("session").openCursor(sessionId);
              while (cursor) {
                await cursor.delete();
                cursor = await cursor.continue();
              }
            })(),
          );
        },
      });
      await tx.done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction already ended, which is what an abort would achieve.
      }
      await tx.done.catch(() => undefined);
      throw storageError(error);
    }
  }
  return {
    name,
    async create() {
      const record = fresh();
      try {
        await (await db).add("sessions", record);
      } catch (error) {
        throw storageError(error);
      }
      return record;
    },
    async list({ limit = DEFAULT_PAGE_SIZE, cursor } = {}) {
      const range = cursor
        ? IDBKeyRange.upperBound(decodeCursor(cursor), true)
        : undefined;
      const index = (await db).transaction("sessions").store.index("updated");
      const sessions: SessionRecord[] = [];
      let at = await index.openCursor(range, "prev");
      while (at && sessions.length < limit) {
        sessions.push(at.value);
        at = await at.continue();
      }
      const last = sessions.at(-1);
      return {
        sessions,
        ...(at && last ? { nextCursor: encodeCursor(last) } : {}),
      };
    },
    read(sessionId, work) {
      return transact(sessionId, "readonly", work as never);
    },
    write(sessionId, work) {
      return transact(sessionId, "readwrite", work);
    },
    async findRun(runId) {
      const record = await (await db).get("runs", runId);
      if (!record) return undefined;
      const { sessionId, ...run } = record;
      return { sessionId, run };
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
