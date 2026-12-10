import "fake-indexeddb/auto";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import type { Session } from "@pi-web/protocol";
import { defineTask } from "@pi-web/runtime-host";
import { afterEach, expect, it, vi } from "vitest";
import { createWebHarness } from "./web-harness.js";

// Integration across two Hosts sharing a database and distinct BroadcastChannel endpoints.
// The browser suite separately exercises the installed browser's Web Locks implementation.
afterEach(() => {
  vi.unstubAllGlobals();
});
it("admits a single run, deduplicates retries and routes cancellation to its owner", async () => {
  // Node 22 predates navigator.locks. Reproduce the browser's ifAvailable contract.
  if (!navigator.locks) {
    const held = new Set<string>();
    vi.stubGlobal("navigator", {
      locks: {
        async request(
          name: string,
          _options: unknown,
          action: (lock: unknown) => unknown,
        ) {
          if (held.has(name)) return action(null);
          held.add(name);
          try {
            return await action({ name });
          } finally {
            held.delete(name);
          }
        },
      },
    });
  }
  const opts = { ...createDemoModel(), databaseName: crypto.randomUUID() };
  const first = await createWebHarness(opts);
  const second = await createWebHarness(opts);
  const session = await first.client.sessions.create();
  const statuses: string[] = [];
  const sequences: number[] = [];
  let followed: Session | undefined;
  // The second tab follows a run that the first tab owns, through events sent across tabs.
  const off = second.client.sessions.subscribe(session.id, (update) => {
    followed = update.session;
    sequences.push(update.session.sequence);
    if (update.session.run) statuses.push(update.session.run.status);
  });
  try {
    const input = {
      input: "word ".repeat(4000),
      sessionId: session.id,
      requestId: "original",
    };
    const run = await first.client.runs.start(input);
    await expect(second.client.runs.start(input)).resolves.toEqual(run);
    await expect(
      second.client.runs.start({ ...input, requestId: "other" }),
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });
    await second.client.runs.cancel(run.id);
    await expect.poll(() => statuses).toContain("cancelled");
    const stored = await second.client.sessions.get(session.id);
    expect(stored.run?.status).toBe("cancelled");
    // What the second tab built from events is what the owner ended with.
    expect(stored).toEqual(await first.client.sessions.get(session.id));
    await expect.poll(() => followed).toEqual(stored);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
  } finally {
    off();
    await Promise.all([first.dispose(), second.dispose()]);
  }
});

it("runs a task registered through the harness options", async () => {
  if (!navigator.locks) vi.stubGlobal("navigator", { locks: {} });
  const echo = defineTask<string>({
    name: "echo",
    prepare: (prompt) => ({ prompt }),
  });
  const harness = await createWebHarness({
    ...createDemoModel(),
    databaseName: crypto.randomUUID(),
    tasks: [echo],
  });
  try {
    const result = await harness.client.tasks.run(echo, "ping");
    expect(result.output).toBe("Local demo received: ping");
    expect(await harness.client.sessions.list()).toEqual({ sessions: [] });
  } finally {
    await harness.dispose();
  }
});

it("tells the other tabs when providers change", async () => {
  if (!navigator.locks) vi.stubGlobal("navigator", { locks: {} });
  const name = crypto.randomUUID();
  const harness = () => {
    const store = createIndexedDBStore(name);
    return createWebHarness({
      store,
      models: createProviderRegistry({
        store,
        kinds: [openAICompatible],
        fallback: createDemoModel(),
      }),
    });
  };
  const first = await harness();
  const second = await harness();
  const seen: string[] = [];
  const off = second.client.subscribe((event) => seen.push(event.kind));
  try {
    await first.client.providers.put({
      id: "lab",
      name: "Lab",
      kind: "openai-compatible",
      baseUrl: "https://lab.example/v1",
      models: [{ id: "small" }],
    });
    // The settings open in the second tab read the list again on this notice.
    await expect.poll(() => seen).toEqual(["providers.changed"]);
    expect(
      (await second.client.providers.list()).map((provider) => provider.id),
    ).toEqual(["lab"]);
  } finally {
    off();
    await Promise.all([first.dispose(), second.dispose()]);
  }
});
