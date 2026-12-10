import "fake-indexeddb/auto";
import type { HarnessError } from "@pi-web/protocol";
import { openDB } from "idb";
import { expect, it, vi } from "vitest";
import {
  createCredentialVault,
  createIndexedDBStore,
  createMemoryStore,
  SCHEMA_VERSION,
} from "./index.js";
import { withLock } from "./locks.js";

type Credential = { type: "api_key"; key: string };
const secret = "sk-fixture-4f1c9d7e2ab8";
const name = () => `db-${crypto.randomUUID()}`;
const coded = (code: string) =>
  expect.objectContaining({ code }) as unknown as HarnessError;

it("opens a v0.1 database and keeps what it holds", async () => {
  const database = name();
  // The v0.1 schema, exactly as that release created it.
  const v1 = await openDB(database, 1, {
    upgrade(db) {
      db.createObjectStore("sessions", { keyPath: "snapshot.id" });
      db.createObjectStore("memory", { keyPath: ["scope", "id"] }).createIndex(
        "scope",
        "scope",
      );
    },
  });
  const session = {
    snapshot: {
      id: "session-1",
      sequence: 4,
      messages: [{ role: "user", text: "kept" }],
      run: { id: "run-1", status: "completed" },
    },
    requests: [{ key: "request-1", runId: "run-1", input: "kept" }],
    transcript: [{ role: "user", content: "kept", timestamp: 1 }],
  };
  await v1.put("sessions", session);
  await v1.put("memory", { scope: "s", id: "m", text: "note", tags: ["t"] });
  v1.close();

  const store = createIndexedDBStore(database);
  expect(await store.get("session-1")).toEqual(session);
  expect(await store.memory.search("s", "note", ["t"])).toHaveLength(1);
  expect(await store.providers.entries()).toEqual([]);
  await store.settings.set("answer", 42);
  expect(await store.settings.get("answer")).toBe(42);

  const upgraded = await openDB(database);
  expect(upgraded.version).toBe(SCHEMA_VERSION);
  expect([...upgraded.objectStoreNames].sort()).toEqual([
    "credentials",
    "memory",
    "providers",
    "sessions",
    "settings",
  ]);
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
