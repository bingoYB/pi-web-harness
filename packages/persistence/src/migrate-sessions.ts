import type {
  Message,
  ModelRef,
  Run,
  RunStatus,
  ToolCallRecord,
} from "@pi-web-harness/protocol";
import type { IDBPDatabase } from "idb";
import type { Database, UpgradeTransaction } from "./indexeddb-store.js";
import { sessionTitle } from "./shared.js";
import type { SessionRecord } from "./types.js";

/** A session as schema versions 1 and 2 stored it: one record, rewritten on every change. */
interface LegacyRecord {
  snapshot: {
    id: string;
    sequence: number;
    messages: { role: Message["role"]; text: string }[];
    run: {
      id: string;
      status: RunStatus;
      error?: string;
      tools?: ToolCallRecord[];
    } | null;
    model?: ModelRef;
  };
  requests: { key: string; runId: string; input: string }[];
  transcript: unknown[];
}

const timestamp = (message: unknown) =>
  typeof message === "object" &&
  message !== null &&
  "timestamp" in message &&
  typeof message.timestamp === "number"
    ? message.timestamp
    : undefined;

/**
 * Schema step 3: split each session record into one store per kind of thing
 * it holds. The old record carried no times, so they come from the model
 * history where it has them and from the moment of the migration otherwise.
 * Old messages were text only and stay text.
 */
export async function migrateSessions(
  db: IDBPDatabase<Database>,
  tx: UpgradeTransaction,
) {
  const legacy = (await tx
    .objectStore("sessions")
    .getAll()) as unknown as LegacyRecord[];
  // A key path cannot be changed, so the store is replaced.
  db.deleteObjectStore("sessions");
  const sessions = db.createObjectStore("sessions", { keyPath: "id" });
  sessions.createIndex("updated", ["updatedAt", "id"]);
  const messages = db.createObjectStore("messages", {
    keyPath: ["sessionId", "index"],
  });
  const entries = db.createObjectStore("entries", {
    keyPath: ["sessionId", "index"],
  });
  const runs = db.createObjectStore("runs", { keyPath: "id" });
  runs.createIndex("session", "sessionId");
  const requests = db.createObjectStore("requests", {
    keyPath: ["sessionId", "requestId"],
  });

  const now = Date.now();
  const writes: Promise<unknown>[] = [];
  for (const { snapshot, requests: admitted, transcript } of legacy) {
    const sessionId = snapshot.id;
    const times = transcript
      .map(timestamp)
      .filter((time) => time !== undefined);
    const createdAt = times.length ? Math.min(...times) : now;
    const updatedAt = times.length ? Math.max(...times) : now;
    const run: Run | null = snapshot.run && {
      id: snapshot.run.id,
      status: snapshot.run.status,
      startedAt: updatedAt,
      ...(snapshot.run.status === "running" ? {} : { endedAt: updatedAt }),
      ...(snapshot.run.error === undefined
        ? {}
        : // The old record did not say where a failure came from.
          { error: { code: "RUN_FAILED", message: snapshot.run.error } }),
      ...(snapshot.run.tools ? { tools: snapshot.run.tools } : {}),
      ...(snapshot.model ? { model: snapshot.model } : {}),
    };
    const record: SessionRecord = {
      id: sessionId,
      title: sessionTitle(
        snapshot.messages.find((message) => message.role === "user")?.text ??
          "",
      ),
      createdAt,
      updatedAt,
      sequence: snapshot.sequence,
      reserved: snapshot.sequence,
      run,
      ...(snapshot.model ? { model: snapshot.model } : {}),
      messageCount: snapshot.messages.length,
      entryCount: transcript.length,
      // The old layout cannot tell which records a run wrote, so closing it touches none.
      runStart: {
        message: snapshot.messages.length,
        entry: transcript.length,
      },
    };
    writes.push(sessions.put(record));
    snapshot.messages.forEach(({ role, text }, index) => {
      const message: Message = {
        id: crypto.randomUUID(),
        role,
        parts: [{ type: "text", text }],
        createdAt,
      };
      writes.push(messages.put({ sessionId, index, message }));
    });
    transcript.forEach((message, index) => {
      writes.push(entries.put({ sessionId, index, message }));
    });
    for (const { key, runId, input } of admitted)
      writes.push(
        requests.put({
          sessionId,
          requestId: key,
          runId,
          input,
          createdAt: now,
        }),
      );
    if (run) writes.push(runs.put({ ...run, sessionId }));
  }
  await Promise.all(writes);
}
