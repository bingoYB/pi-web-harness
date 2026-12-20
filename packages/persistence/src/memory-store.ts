import type { MemoryEntry, Message, Run } from "@pi-web-harness/protocol";
import {
  DEFAULT_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  fresh,
  matches,
  requireRecord,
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

/** Everything one session owns. */
interface Data {
  session: SessionRecord;
  messages: Message[];
  entries: HistoryEntry[];
  requests: Map<string, RequestRecord>;
  attachments: Map<string, AttachmentRecord>;
}

/** A process-local store for tests and hosts that do not need durability. */
export function createMemoryStore(): Store {
  const sessions = new Map<string, Data>();
  const runs = new Map<string, { sessionId: string; run: Run }>();
  const memory = new Map<string, MemoryEntry>();
  // One transaction at a time, as IndexedDB orders overlapping ones.
  let last: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.catch(() => undefined);
    return result;
  }
  /** Buffers every write and applies them together, so a failed transaction leaves nothing behind. */
  async function transact<T>(
    sessionId: string,
    work: (tx: SessionWriter) => Promise<T>,
  ): Promise<T> {
    const data = sessions.get(sessionId);
    const pending = {
      session: undefined as SessionRecord | undefined,
      messages: new Map<number, Message>(),
      entries: new Map<number, HistoryEntry>(),
      requests: new Map<string, RequestRecord | undefined>(),
      attachments: new Map<string, AttachmentRecord>(),
      runs: [] as Run[],
      removed: false,
    };
    const merged = <V>(base: V[], changes: Map<number, V>, from: number) => {
      const end = Math.max(
        base.length,
        ...[...changes.keys()].map((i) => i + 1),
      );
      const items: V[] = [];
      for (let i = from; i < end; i++) {
        const item = changes.get(i) ?? base[i];
        if (item !== undefined) items.push(item);
      }
      return structuredClone(items);
    };
    const result = await work({
      async session() {
        return structuredClone(requireRecord(pending.session ?? data?.session));
      },
      async messages(from = 0) {
        return merged(data?.messages ?? [], pending.messages, from);
      },
      async entries(from = 0) {
        return merged(data?.entries ?? [], pending.entries, from);
      },
      async request(requestId) {
        return structuredClone(
          pending.requests.has(requestId)
            ? pending.requests.get(requestId)
            : data?.requests.get(requestId),
        );
      },
      async attachment(id) {
        return structuredClone(
          pending.attachments.get(id) ?? data?.attachments.get(id),
        );
      },
      putAttachment(record) {
        pending.attachments.set(record.id, structuredClone(record));
      },
      putSession(record) {
        pending.session = structuredClone(record);
      },
      putMessage(index, message) {
        pending.messages.set(index, structuredClone(message));
      },
      putEntry(index, entry) {
        pending.entries.set(index, structuredClone(entry));
      },
      putRequest(record) {
        pending.requests.set(record.requestId, structuredClone(record));
      },
      async expireRequests(time) {
        for (const record of data?.requests.values() ?? [])
          if (record.createdAt < time)
            pending.requests.set(record.requestId, undefined);
      },
      putRun(run) {
        pending.runs.push(structuredClone(run));
      },
      remove() {
        pending.removed = true;
      },
    });
    if (pending.removed) {
      sessions.delete(sessionId);
      for (const [id, entry] of runs)
        if (entry.sessionId === sessionId) runs.delete(id);
      return result;
    }
    if (!data) return result;
    if (pending.session) data.session = pending.session;
    for (const [i, message] of pending.messages) data.messages[i] = message;
    for (const [i, entry] of pending.entries) data.entries[i] = entry;
    for (const [id, record] of pending.requests) {
      if (record) data.requests.set(id, record);
      else data.requests.delete(id);
    }
    for (const [id, record] of pending.attachments)
      data.attachments.set(id, record);
    for (const run of pending.runs) runs.set(run.id, { sessionId, run });
    return result;
  }
  return {
    name: `memory-${crypto.randomUUID()}`,
    create() {
      return exclusive(async () => {
        const session = fresh();
        sessions.set(session.id, {
          session,
          messages: [],
          entries: [],
          requests: new Map(),
          attachments: new Map(),
        });
        return structuredClone(session);
      });
    },
    list({ limit = DEFAULT_PAGE_SIZE, cursor } = {}) {
      return exclusive(async () => {
        const before = cursor ? decodeCursor(cursor) : undefined;
        const ordered = [...sessions.values()]
          .map((data) => data.session)
          .sort(
            (a, b) =>
              b.updatedAt - a.updatedAt ||
              (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
          )
          .filter(
            (s) =>
              !before ||
              s.updatedAt < before[0] ||
              (s.updatedAt === before[0] && s.id < before[1]),
          );
        const page = ordered.slice(0, limit);
        const lastOfPage = page.at(-1);
        return structuredClone({
          sessions: page,
          ...(ordered.length > limit && lastOfPage
            ? { nextCursor: encodeCursor(lastOfPage) }
            : {}),
        });
      });
    },
    read(sessionId, work) {
      return exclusive(() => transact(sessionId, work));
    },
    write(sessionId, work) {
      return exclusive(() => transact(sessionId, work));
    },
    findRun(runId) {
      return exclusive(async () => structuredClone(runs.get(runId)));
    },
    memory: {
      async put(e) {
        memory.set(JSON.stringify([e.scope, e.id]), structuredClone(e));
      },
      async search(scope, q, tags) {
        return structuredClone(matches([...memory.values()], scope, q, tags));
      },
      async delete(scope, id) {
        memory.delete(JSON.stringify([scope, id]));
      },
    },
    providers: keyValues(),
    credentials: keyValues(),
    settings: keyValues(),
  };
}
