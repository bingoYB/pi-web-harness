import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { Session } from "@pi-web-harness/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { createScriptedModel } from "../../runtime-host/test/scripted-model.js";
import { startSharedWorkerHost } from "./shared-worker.js";
import { connectSharedWorker } from "./shared-worker-client.js";
import { LOCK_PREFIX } from "./worker-wire.js";

/**
 * Locks as a browser grants them, in memory, so that a test can make a page
 * disappear: `drop` releases what the page held without the page saying so.
 */
function fakeLocks() {
  const held = new Map<string, () => void>();
  const waiting = new Map<string, (() => void)[]>();
  const free = (name: string) => {
    held.delete(name);
    waiting.get(name)?.shift()?.();
  };
  return {
    drop: (prefix: string) => {
      for (const [name, release] of [...held])
        if (name.startsWith(prefix)) release();
    },
    names: () => [...held.keys()],
    async request(
      name: string,
      second: unknown,
      third?: (lock: unknown) => unknown,
    ) {
      const action = (third ?? second) as (lock: unknown) => unknown;
      const options = (third ? second : {}) as { ifAvailable?: boolean };
      if (held.has(name)) {
        if (options.ifAvailable) return action(null);
        await new Promise<void>((resolve) => {
          waiting.set(name, [...(waiting.get(name) ?? []), resolve]);
        });
      }
      let release = () => {};
      const dropped = new Promise<void>((resolve) => {
        release = resolve;
      });
      held.set(name, release);
      try {
        return await Promise.race([action({ name }), dropped]);
      } finally {
        free(name);
      }
    },
  };
}

const call = (name: string) =>
  fauxAssistantMessage(fauxToolCall(name, {}), { stopReason: "toolUse" });

function worker(
  replies: Parameters<typeof createScriptedModel>[0],
  options: { tokensPerSecond?: number } = {},
) {
  const model = createScriptedModel(replies, options);
  const scope = { onconnect: null } as Parameters<
    typeof startSharedWorkerHost
  >[1] & {};
  const host = startSharedWorkerHost(
    {
      model: model.model,
      streamFn: model.streamFn,
      store: createMemoryStore(),
      toolPolicy: () => "auto",
    },
    scope,
  );
  const channels: MessageChannel[] = [];
  return {
    host,
    model,
    /** A page that opens the worker. */
    page() {
      const channel = new MessageChannel();
      channels.push(channel);
      scope.onconnect?.({ ports: [channel.port2] });
      return connectSharedWorker({ port: channel.port1 });
    },
    async close() {
      await host.dispose();
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
    },
  };
}
async function followed(
  client: ReturnType<typeof connectSharedWorker>,
  id: string,
) {
  const seen: { session?: Session } = {};
  const off = client.sessions.subscribe(id, (update) => {
    seen.session = update.session;
  });
  return { seen, off };
}

afterEach(() => vi.unstubAllGlobals());

it("serves every page from one host, and goes on with a run when the page that started it leaves", async () => {
  const locks = fakeLocks();
  vi.stubGlobal("navigator", { locks });
  const shared = worker([fauxAssistantMessage("word ".repeat(60))], {
    tokensPerSecond: 150,
  });
  const first = shared.page();
  const second = shared.page();
  const { id } = await first.sessions.create();
  // Both pages see the same sessions, because there is one host.
  expect((await second.sessions.list()).sessions.map((s) => s.id)).toEqual([
    id,
  ]);
  const { seen, off } = await followed(second, id);
  await first.runs.start({ sessionId: id, input: "Count" });
  await expect.poll(() => seen.session?.run?.status).toBe("running");
  first.disconnect();
  await expect
    .poll(() => seen.session?.run?.status, { timeout: 10000 })
    .toBe("completed");
  // The whole answer arrived, though nobody who asked was there to see it.
  const [answer] = seen.session?.messages.at(-1)?.parts ?? [];
  expect(answer?.type === "text" && answer.text.trim()).toBe(
    "word ".repeat(60).trim(),
  );
  off();
  second.disconnect();
  await shared.close();
});

it("runs a page's tool in the page that started the run, and withdraws the tool when that page is gone", async () => {
  const locks = fakeLocks();
  vi.stubGlobal("navigator", { locks });
  const shared = worker([
    call("read_page"),
    fauxAssistantMessage("Read"),
    call("read_page"),
    fauxAssistantMessage("Read again"),
    call("read_page"),
    fauxAssistantMessage("Read once more"),
    fauxAssistantMessage("Nothing to read with"),
  ]);
  const first = shared.page();
  const second = shared.page();
  const asked: string[] = [];
  const tool = (who: string) => ({
    name: "read_page",
    description: "Read the page",
    parameters: { type: "object", properties: {} },
    execute: () => {
      asked.push(who);
      return `The page of ${who}`;
    },
  });
  // Every tab of an application provides the tool that reads its own page.
  await first.tools.provide([tool("first")]).ready;
  await second.tools.provide([tool("second")]).ready;
  const read = async (page: ReturnType<typeof shared.page>) => {
    const { id } = await page.sessions.create();
    const { seen, off } = await followed(page, id);
    await page.runs.start({ sessionId: id, input: "Read the page" });
    await expect.poll(() => seen.session?.run?.status).toBe("completed");
    off();
    return JSON.stringify(seen.session?.messages);
  };
  expect(await read(second)).toContain("The page of second");
  expect(await read(first)).toContain("The page of first");
  expect(asked).toEqual(["second", "first"]);

  // The first page closes without a word. The browser lets go of its lock.
  await expect.poll(() => locks.names().length).toBe(2);
  const [gone] = locks.names();
  locks.drop(gone);
  // Once the worker has noticed, the tool of that page is no longer offered.
  await expect.poll(() => locks.names().length).toBe(1);
  expect(await read(second)).toContain("The page of second");
  second.disconnect();
  // With the last page gone there is no such tool, and the model is not offered one.
  const third = shared.page();
  const { id } = await third.sessions.create();
  const { seen, off } = await followed(third, id);
  await third.runs.start({ sessionId: id, input: "Read the page" });
  await expect.poll(() => seen.session?.run?.status).toBe("completed");
  expect(JSON.stringify(seen.session?.messages)).toContain(
    "Nothing to read with",
  );
  expect(asked).toEqual(["second", "first", "second"]);
  off();
  third.disconnect();
  await shared.close();
});

it("offers a page's tools only once the worker can tell that the page is gone", async () => {
  const locks = fakeLocks();
  // The browser takes its time to give a page the lock it asked for.
  let grant = () => {};
  const granted = new Promise<void>((resolve) => {
    grant = resolve;
  });
  const asked = new Set<string>();
  vi.stubGlobal("navigator", {
    locks: {
      ...locks,
      async request(name: string, ...rest: [unknown, never?]) {
        // The first to ask for a page's lock is the page itself.
        if (name.startsWith(LOCK_PREFIX) && !asked.has(name)) {
          asked.add(name);
          await granted;
        }
        return locks.request(name, ...rest);
      },
    },
  });
  const shared = worker([]);
  const page = shared.page();
  const provision = page.tools.provide([
    {
      name: "read_page",
      description: "Read the page",
      parameters: { type: "object", properties: {} },
      execute: () => "The page",
    },
  ]);
  let offered = false;
  void provision.ready.then(() => {
    offered = true;
  });
  // Other commands do not wait.
  await page.sessions.create();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // A page that left now would have left nothing behind to withdraw.
  expect(offered).toBe(false);
  expect(locks.names()).toEqual([]);
  grant();
  await provision.ready;
  expect(locks.names()).toHaveLength(1);
  page.disconnect();
  await shared.close();
});

it("works where there are no locks, and asks the page for what only a page can do", async () => {
  const persist = vi.fn(async () => true);
  vi.stubGlobal("navigator", { storage: { persist } });
  const shared = worker([fauxAssistantMessage("Hello")]);
  const page = shared.page();
  const { id } = await page.sessions.create();
  const { seen, off } = await followed(page, id);
  await page.runs.start({ sessionId: id, input: "Hi" });
  await expect.poll(() => seen.session?.run?.status).toBe("completed");
  // A worker cannot ask the browser to keep the data. The page does.
  expect(await page.storage.persist()).toBe(true);
  expect(persist).toHaveBeenCalledOnce();
  off();
  page.disconnect();
  await expect(page.sessions.list()).rejects.toMatchObject({
    code: "DISCONNECTED",
  });
  await shared.close();
});
