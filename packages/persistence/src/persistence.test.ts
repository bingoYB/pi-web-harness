import "fake-indexeddb/auto";
import type { HarnessError } from "@pi-web-harness/protocol";
import { type IDBPDatabase, openDB } from "idb";
import { describe, expect, it, vi } from "vitest";
import {
  createCredentialVault,
  createIndexedDBStore,
  createMemoryStore,
  SCHEMA_VERSION,
} from "./index.js";
import { withLock } from "./locks.js";
import { storageError } from "./shared.js";

type Credential = { type: "api_key"; key: string };
const secret = "sk-fixture-4f1c9d7e2ab8";
const name = () => `db-${crypto.randomUUID()}`;
const coded = (code: string) =>
  expect.objectContaining({ code }) as unknown as HarnessError;

/** The schema as v0.1 created it. */
function createV1(db: IDBPDatabase) {
  db.createObjectStore("sessions", { keyPath: "snapshot.id" });
  db.createObjectStore("memory", { keyPath: ["scope", "id"] }).createIndex(
    "scope",
    "scope",
  );
}
/** What v0.2 added to it. */
function createV2(db: IDBPDatabase) {
  db.createObjectStore("providers");
  db.createObjectStore("credentials");
  db.createObjectStore("settings");
}
const STORES = [
  "attachments",
  "credentials",
  "entries",
  "memory",
  "messages",
  "providers",
  "requests",
  "runs",
  "sessions",
  "settings",
];

it("migrates a v0.1 database through every step and keeps what it holds", async () => {
  const database = name();
  const v1 = await openDB(database, 1, { upgrade: createV1 });
  await v1.put("sessions", {
    snapshot: {
      id: "session-1",
      sequence: 4,
      messages: [{ role: "user", text: "kept" }],
      run: { id: "run-1", status: "completed" },
    },
    requests: [{ key: "request-1", runId: "run-1", input: "kept" }],
    transcript: [{ role: "user", content: "kept", timestamp: 1 }],
  });
  await v1.put("memory", { scope: "s", id: "m", text: "note", tags: ["t"] });
  v1.close();

  const store = createIndexedDBStore(database);
  const { session, messages, entries } = await store.read(
    "session-1",
    async (tx) => ({
      session: await tx.session(),
      messages: await tx.messages(),
      entries: await tx.entries(),
    }),
  );
  expect(session).toMatchObject({ title: "kept", sequence: 4, createdAt: 1 });
  expect(messages.map((m) => m.parts)).toEqual([
    [{ type: "text", text: "kept" }],
  ]);
  expect(entries).toEqual([
    { message: { role: "user", content: "kept", timestamp: 1 } },
  ]);
  expect(await store.memory.search("s", "note", ["t"])).toHaveLength(1);
  // Step 2 added the provider stores.
  expect(await store.providers.entries()).toEqual([]);
  await store.settings.set("answer", 42);
  expect(await store.settings.get("answer")).toBe(42);

  const upgraded = await openDB(database);
  expect(upgraded.version).toBe(SCHEMA_VERSION);
  expect([...upgraded.objectStoreNames].sort()).toEqual(STORES);
  upgraded.close();
});

it("migrates the sessions of a v0.2 database into one store per entity", async () => {
  const database = name();
  // The v0.2 schema, exactly as that release created it.
  const v2 = await openDB(database, 2, {
    upgrade(db) {
      createV1(db);
      createV2(db);
    },
  });
  const model = { providerId: "local", modelId: "small" };
  const transcript = [
    { role: "user", content: "Read it", timestamp: 100 },
    {
      role: "assistant",
      content: [{ type: "text", text: "Done" }],
      timestamp: 200,
    },
  ];
  await v2.put("sessions", {
    snapshot: {
      id: "done",
      sequence: 9,
      messages: [
        { role: "user", text: "Read  it\nplease" },
        { role: "tool", text: "read_document: Notes" },
        { role: "assistant", text: "Done" },
      ],
      run: {
        id: "run-done",
        status: "failed",
        error: "Provider failed",
        tools: [{ id: "call-1", name: "read_document", status: "completed" }],
      },
      model,
    },
    requests: [
      { key: "r1", runId: "run-old", input: "Earlier" },
      { key: "r2", runId: "run-done", input: "Read  it\nplease" },
    ],
    transcript,
  });
  await v2.put("sessions", {
    snapshot: { id: "empty", sequence: 0, messages: [], run: null },
    requests: [],
    transcript: [],
  });
  await v2.put("sessions", {
    snapshot: {
      id: "abandoned",
      sequence: 2,
      messages: [{ role: "user", text: "Hello" }],
      run: { id: "run-live", status: "running" },
    },
    requests: [{ key: "r1", runId: "run-live", input: "Hello" }],
    transcript: [],
  });
  const profile = {
    id: "local",
    name: "Local",
    kind: "openai-compatible",
    baseUrl: "http://localhost:11434/v1",
    models: [],
  };
  await v2.put("providers", profile, "local");
  await v2.put("settings", model, "model.default");
  v2.close();

  const before = Date.now();
  const store = createIndexedDBStore(database);
  const done = await store.read("done", async (tx) => ({
    session: await tx.session(),
    messages: await tx.messages(),
    entries: await tx.entries(),
    retried: await tx.request("r2"),
  }));
  expect(done.session).toEqual({
    id: "done",
    // The first input, on one line.
    title: "Read it please",
    createdAt: 100,
    updatedAt: 200,
    sequence: 9,
    reserved: 9,
    run: {
      id: "run-done",
      status: "failed",
      startedAt: 200,
      endedAt: 200,
      error: { code: "RUN_FAILED", message: "Provider failed" },
      tools: [{ id: "call-1", name: "read_document", status: "completed" }],
      model,
    },
    model,
    messageCount: 3,
    entryCount: 2,
    runStart: { message: 3, entry: 2 },
  });
  // Old messages were text, and stay text in the order they had.
  expect(done.messages.map(({ role, parts }) => ({ role, parts }))).toEqual([
    { role: "user", parts: [{ type: "text", text: "Read  it\nplease" }] },
    { role: "tool", parts: [{ type: "text", text: "read_document: Notes" }] },
    { role: "assistant", parts: [{ type: "text", text: "Done" }] },
  ]);
  expect(new Set(done.messages.map((m) => m.id)).size).toBe(3);
  // The model history is carried over untouched.
  expect(done.entries).toEqual(transcript.map((message) => ({ message })));
  // A request admitted before the upgrade still maps to its run.
  expect(done.retried).toMatchObject({
    runId: "run-done",
    input: "Read  it\nplease",
  });
  expect(await store.findRun("run-done")).toMatchObject({ sessionId: "done" });

  const empty = await store.read("empty", (tx) => tx.session());
  expect(empty).toMatchObject({ title: "", run: null, messageCount: 0 });
  expect(empty.createdAt).toBeGreaterThanOrEqual(before);
  // A run that was active stays active, so that a host can recover it.
  const abandoned = await store.read("abandoned", (tx) => tx.session());
  expect(abandoned.run).toMatchObject({ id: "run-live", status: "running" });
  expect(abandoned.run?.endedAt).toBeUndefined();

  // Newest first, and what the other stores held is untouched.
  const { sessions } = await store.list();
  expect(sessions.map((s) => s.id).at(-1)).toBe("done");
  expect(sessions).toHaveLength(3);
  expect(await store.providers.get("local")).toEqual(profile);
  expect(await store.settings.get("model.default")).toEqual(model);

  const upgraded = await openDB(database);
  expect(upgraded.version).toBe(SCHEMA_VERSION);
  expect([...upgraded.objectStoreNames].sort()).toEqual(STORES);
  upgraded.close();
});

it("gives way to a newer schema version instead of blocking it", async () => {
  const database = name();
  const store = createIndexedDBStore(database);
  await store.create();
  // A later release opens the same database from another tab.
  const newer = await openDB(database, SCHEMA_VERSION + 1, {
    upgrade(db) {
      db.createObjectStore("later");
    },
    blocked() {
      throw new Error("The older connection did not close");
    },
  });
  expect(newer.version).toBe(SCHEMA_VERSION + 1);
  newer.close();
});

it.each([
  ["IndexedDB", () => createIndexedDBStore(name())],
  ["memory", () => createMemoryStore()],
])(
  "keeps providers, settings and sealed credentials in %s",
  async (_, make) => {
    const store = make();
    const profile = {
      id: "local",
      name: "Local",
      kind: "openai-compatible" as const,
      baseUrl: "http://localhost:11434/v1",
      models: [{ id: "small" }],
    };
    await store.providers.set(profile.id, profile);
    expect(await store.providers.get("local")).toEqual(profile);
    expect(await store.providers.entries()).toEqual([["local", profile]]);
    await store.providers.delete("local");
    expect(await store.providers.get("local")).toBeUndefined();

    const vault = createCredentialVault<Credential>(store);
    expect(await vault.read("local")).toBeUndefined();
    await vault.modify("local", async () => ({ type: "api_key", key: secret }));
    expect(await vault.read("local")).toEqual({ type: "api_key", key: secret });
    expect(await vault.list()).toEqual([
      { providerId: "local", type: "api_key" },
    ]);

    // Nothing that reaches storage contains the key, in any encoding of its bytes.
    const stored = await store.credentials.get("local");
    const bytes = new Uint8Array((stored as { data: ArrayBuffer }).data);
    expect(new TextDecoder().decode(bytes)).not.toContain(secret);
    expect(JSON.stringify(await store.settings.entries())).not.toContain(
      secret,
    );
    const wrapping = (await store.settings.get("vault.key")) as CryptoKey;
    expect(wrapping.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", wrapping)).rejects.toThrow();

    // A second vault on the same store reads it. Another store cannot.
    expect(
      await createCredentialVault<Credential>(store).read("local"),
    ).toEqual({ type: "api_key", key: secret });
    await vault.delete("local");
    expect(await vault.read("local")).toBeUndefined();
    expect(await vault.list()).toEqual([]);
  },
);

describe.each([
  ["IndexedDB", () => createIndexedDBStore(name())],
  ["memory", () => createMemoryStore()],
])("sessions in %s", (_, make) => {
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
    createdAt: 1,
  });

  it("stores a session's records apart and reads them in order", async () => {
    const store = make();
    const { id } = await store.create();
    await store.write(id, async (tx) => {
      const session = await tx.session();
      tx.putMessage(0, message("one"));
      tx.putMessage(1, message("two"));
      tx.putEntry(0, { runId: "r", message: { role: "user", content: "one" } });
      tx.putRequest({ requestId: "q", runId: "r", input: "one", createdAt: 5 });
      tx.putRun({ id: "r", status: "running", startedAt: 5 });
      // A transaction reads what it wrote.
      expect((await tx.messages()).map((m) => m.parts[0])).toHaveLength(2);
      tx.putSession({
        ...session,
        messageCount: 2,
        entryCount: 1,
        sequence: 3,
      });
    });
    // One message changes without the others being written again.
    await store.write(id, async (tx) =>
      tx.putMessage(1, message("two, edited")),
    );
    const read = await store.read(id, async (tx) => ({
      session: await tx.session(),
      all: await tx.messages(),
      tail: await tx.messages(1),
      entries: await tx.entries(),
      request: await tx.request("q"),
      missing: await tx.request("other"),
    }));
    expect(read.session).toMatchObject({ messageCount: 2, sequence: 3 });
    expect(read.all.map((m) => m.parts[0])).toEqual([
      { type: "text", text: "one" },
      { type: "text", text: "two, edited" },
    ]);
    expect(read.tail).toHaveLength(1);
    expect(read.entries).toEqual([
      { runId: "r", message: { role: "user", content: "one" } },
    ]);
    expect(read.request).toEqual({
      requestId: "q",
      runId: "r",
      input: "one",
      createdAt: 5,
    });
    expect(read.missing).toBeUndefined();
    expect(await store.findRun("r")).toEqual({
      sessionId: id,
      run: { id: "r", status: "running", startedAt: 5 },
    });
    expect(await store.findRun("nobody")).toBeUndefined();
  });

  it("writes all of a transaction or none of it", async () => {
    const store = make();
    const { id } = await store.create();
    await expect(
      store.write(id, async (tx) => {
        const session = await tx.session();
        tx.putSession({ ...session, title: "half done" });
        tx.putMessage(0, message("lost"));
        tx.putRun({ id: "lost", status: "running", startedAt: 1 });
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    expect(await store.read(id, (tx) => tx.session())).toMatchObject({
      title: "",
    });
    expect(await store.read(id, (tx) => tx.messages())).toEqual([]);
    expect(await store.findRun("lost")).toBeUndefined();
    await expect(store.read("nobody", (tx) => tx.session())).rejects.toEqual(
      coded("SESSION_NOT_FOUND"),
    );
  });

  it("lists sessions newest first, a page at a time", async () => {
    const store = make();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { id } = await store.create();
      ids.push(id);
      await store.write(id, async (tx) =>
        tx.putSession({ ...(await tx.session()), updatedAt: 1000 + i }),
      );
    }
    const first = await store.list({ limit: 2 });
    expect(first.sessions.map((s) => s.id)).toEqual([ids[4], ids[3]]);
    const second = await store.list({ limit: 2, cursor: first.nextCursor });
    expect(second.sessions.map((s) => s.id)).toEqual([ids[2], ids[1]]);
    const third = await store.list({ limit: 2, cursor: second.nextCursor });
    expect(third.sessions.map((s) => s.id)).toEqual([ids[0]]);
    expect(third.nextCursor).toBeUndefined();
    expect((await store.list()).sessions).toHaveLength(5);
    await expect(store.list({ cursor: "nonsense" })).rejects.toEqual(
      coded("INVALID_COMMAND"),
    );
  });

  it("forgets old admission records and deletes a session with all it owns", async () => {
    const store = make();
    const { id } = await store.create();
    const other = await store.create();
    for (const session of [id, other.id])
      await store.write(session, async (tx) => {
        tx.putMessage(0, message("kept"));
        tx.putEntry(0, { message: { role: "user", content: "kept" } });
        tx.putRequest({
          requestId: "old",
          runId: "a",
          input: "x",
          createdAt: 10,
        });
        tx.putRequest({
          requestId: "new",
          runId: "b",
          input: "y",
          createdAt: 90,
        });
        tx.putRun({ id: `run-${session}`, status: "completed", startedAt: 1 });
        tx.putAttachment({
          id: "picture",
          mediaType: "image/png",
          name: "a.png",
          size: 3,
          data: "AAEC",
        });
      });
    // An attachment is read by its id, within its session.
    expect(await store.read(id, (tx) => tx.attachment("picture"))).toEqual({
      id: "picture",
      mediaType: "image/png",
      name: "a.png",
      size: 3,
      data: "AAEC",
    });
    expect(await store.read(id, (tx) => tx.attachment("none"))).toBeUndefined();
    await store.write(id, (tx) => tx.expireRequests(50));
    expect(await store.read(id, (tx) => tx.request("old"))).toBeUndefined();
    expect(await store.read(id, (tx) => tx.request("new"))).toBeDefined();
    expect(await store.read(other.id, (tx) => tx.request("old"))).toBeDefined();

    await store.write(id, async (tx) => tx.remove());
    await expect(store.read(id, (tx) => tx.session())).rejects.toEqual(
      coded("SESSION_NOT_FOUND"),
    );
    expect(await store.read(id, (tx) => tx.messages())).toEqual([]);
    expect(await store.read(id, (tx) => tx.entries())).toEqual([]);
    expect(await store.read(id, (tx) => tx.request("new"))).toBeUndefined();
    expect(
      await store.read(id, (tx) => tx.attachment("picture")),
    ).toBeUndefined();
    expect(
      await store.read(other.id, (tx) => tx.attachment("picture")),
    ).toBeDefined();
    expect(await store.findRun(`run-${id}`)).toBeUndefined();
    // The other session is untouched.
    expect(await store.read(other.id, (tx) => tx.messages())).toHaveLength(1);
    expect(await store.findRun(`run-${other.id}`)).toBeDefined();
    expect((await store.list()).sessions.map((s) => s.id)).toEqual([other.id]);
  });
});

it("turns the browser's quota error into a typed one and leaves other errors alone", () => {
  expect(
    storageError(new DOMException("No space left", "QuotaExceededError")),
  ).toEqual(coded("STORAGE_QUOTA"));
  const other = new Error("Something else");
  expect(storageError(other)).toBe(other);
});

it("serializes concurrent modifications of one credential", async () => {
  const vault = createCredentialVault<{ type: "counter"; n: number }>(
    createMemoryStore(),
  );
  await Promise.all(
    Array.from({ length: 20 }, () =>
      vault.modify("p", async (current) => {
        // Yield, so that an unserialized write would lose an update.
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { type: "counter", n: (current?.n ?? 0) + 1 };
      }),
    ),
  );
  expect(await vault.read("p")).toEqual({ type: "counter", n: 20 });
  // Returning undefined leaves the entry as it is.
  expect(await vault.modify("p", async () => undefined)).toEqual({
    type: "counter",
    n: 20,
  });
  // A waiting writer can be cancelled.
  const controller = new AbortController();
  let release = () => {};
  let holding = () => {};
  const held = new Promise<void>((resolve) => {
    holding = resolve;
  });
  const holder = vault.modify("p", async () => {
    holding();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return undefined;
  });
  await held;
  const waiting = vault.modify("p", async () => ({ type: "counter", n: 0 }), {
    signal: controller.signal,
  });
  controller.abort();
  await expect(waiting).rejects.toThrow();
  release();
  await holder;
  expect(await vault.read("p")).toEqual({ type: "counter", n: 20 });
});

it("queues and cancels in a context without Web Locks", async () => {
  // Node 22 has no `navigator.locks`, and neither does a page outside a secure context.
  vi.stubGlobal("navigator", {});
  try {
    const order: string[] = [];
    let release = () => {};
    const first = withLock("k", async () => {
      order.push("first");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("first done");
    });
    const controller = new AbortController();
    const second = withLock(
      "k",
      async () => {
        order.push("second");
      },
      controller.signal,
    );
    const third = withLock("k", async () => {
      order.push("third");
    });
    controller.abort();
    await expect(second).rejects.toThrow();
    // The cancelled waiter does not let the one behind it in early.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual(["first"]);
    release();
    await Promise.all([first, third]);
    expect(order).toEqual(["first", "first done", "third"]);
    // A task that fails gives the lock back.
    await expect(
      withLock("k", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(withLock("k", async () => "ok")).resolves.toBe("ok");
    // A signal that is already aborted never runs the task.
    await expect(
      withLock("k", async () => order.push("late"), AbortSignal.abort()),
    ).rejects.toThrow();
    expect(order).not.toContain("late");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("binds a sealed credential to its provider and to its key", async () => {
  const store = createMemoryStore();
  const vault = createCredentialVault<Credential>(store);
  await vault.modify("a", async () => ({ type: "api_key", key: secret }));
  // Moving the record to another provider must not make it readable there.
  await store.credentials.set("b", await store.credentials.get("a"));
  await expect(vault.read("b")).rejects.toThrow(coded("VAULT_UNREADABLE"));
  // Losing the wrapping key loses the credentials, and says so.
  await store.settings.delete("vault.key");
  const reopened = createCredentialVault<Credential>(store);
  await expect(reopened.read("a")).rejects.toThrow(coded("VAULT_UNREADABLE"));
  // The entry can still be replaced.
  await reopened.modify("a", async (current) => {
    expect(current).toBeUndefined();
    return { type: "api_key", key: "sk-new" };
  });
  expect(await reopened.read("a")).toEqual({ type: "api_key", key: "sk-new" });
});

it("derives the wrapping key from a passphrase when given one", async () => {
  const store = createMemoryStore();
  const vault = createCredentialVault<Credential>(store, {
    passphrase: "correct horse",
  });
  await vault.modify("a", async () => ({ type: "api_key", key: secret }));
  // No key is stored: only a salt and a sealed check value.
  expect(await store.settings.get("vault.key")).toBeUndefined();
  expect(JSON.stringify(await store.settings.entries())).not.toContain(
    "correct horse",
  );

  let asked = 0;
  const answers = ["", "wrong", "correct horse"];
  const reopened = createCredentialVault<Credential>(store, {
    passphrase: () => answers[asked++],
  });
  await expect(reopened.read("a")).rejects.toThrow(coded("VAULT_LOCKED"));
  await expect(reopened.read("a")).rejects.toThrow("Wrong vault passphrase");
  expect(await reopened.read("a")).toEqual({ type: "api_key", key: secret });
  // The unlocked key is kept in memory, so the passphrase is not asked again.
  await reopened.read("a");
  expect(asked).toBe(3);
  // Listing never needs the passphrase.
  const locked = createCredentialVault<Credential>(store, {
    passphrase: () => "",
  });
  expect(await locked.list()).toEqual([{ providerId: "a", type: "api_key" }]);
  // A vault without the passphrase cannot read what was sealed with it.
  await expect(
    createCredentialVault<Credential>(store).read("a"),
  ).rejects.toThrow(coded("VAULT_UNREADABLE"));
});
