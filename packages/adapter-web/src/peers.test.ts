import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { createDemoModel } from "../../model-pi-ai/src/index";
import { createWebHarness } from "./index.js";

// Integration across two Hosts sharing a database and distinct BroadcastChannel endpoints.
// The browser suite separately exercises the installed browser's Web Locks implementation.
afterEach(() => { vi.unstubAllGlobals(); });
it("admits a single run, deduplicates retries and routes cancellation to its owner", async () => {
  // Node 22 predates navigator.locks. Reproduce the browser's ifAvailable contract.
  if (!navigator.locks) {
    const held = new Set<string>();
    vi.stubGlobal("navigator", { locks: {
      async request(name: string, _options: unknown, action: (lock: unknown) => unknown) {
        if (held.has(name)) return action(null);
        held.add(name);
        try { return await action({ name }); } finally { held.delete(name); }
      },
    } });
  }
  const opts = { ...createDemoModel(), databaseName: crypto.randomUUID() };
  const first = await createWebHarness(opts);
  const second = await createWebHarness(opts);
  const session = await first.client.sessions.create();
  const statuses: string[] = [];
  const off = second.client.sessions.subscribe(session.id, event => {
    if (event.snapshot.run) statuses.push(event.snapshot.run.status);
  });
  try {
    const input = { input: "word ".repeat(4000), sessionId: session.id, requestId: "original" };
    const run = await first.client.runs.start(input);
    await expect(second.client.runs.start(input)).resolves.toEqual(run);
    await expect(second.client.runs.start({ ...input, requestId: "other" })).rejects.toMatchObject({ code: "SESSION_BUSY" });
    await second.client.runs.cancel(run.id);
    await expect.poll(() => statuses).toContain("cancelled");
    expect((await second.client.sessions.get(session.id)).run?.status).toBe("cancelled");
  } finally {
    off();
    await Promise.all([first.dispose(), second.dispose()]);
  }
});
