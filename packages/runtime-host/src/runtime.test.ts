import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import { createClient } from "../../client/src/index";
import { createDemoModel } from "../../model-pi-ai/src/index";
import { createIndexedDBStore } from "../../persistence/src/index";
import { createRuntimeHost, type HostTool } from "./index";

function setup() {
  const store = createIndexedDBStore(crypto.randomUUID());
  let calls = 0;
  const tool: HostTool = {
    name: "read_document",
    label: "Read",
    description: "Read document",
    parameters: { type: "object", properties: {} },
    async execute() {
      calls++;
      return {
        content: [{ type: "text", text: "Test document" }],
        details: null,
      };
    },
  };
  const options = { ...createDemoModel(), store, tools: [tool] };
  const host = createRuntimeHost(options);
  return {
    options,
    store,
    host,
    client: createClient(host),
    calls: () => calls,
  };
}

describe("runtime and browser storage", () => {
  it("deduplicates an admission across hosts, executes a tool and streams its result", async () => {
    const { options, host, client, calls } = setup();
    const other = createRuntimeHost(options);
    const session = await client.sessions.create();
    const observed: number[] = [];
    const off = client.sessions.subscribe(session.id, (e) =>
      observed.push(e.sequence),
    );
    const command = {
      sessionId: session.id,
      input: "Read this document",
      requestId: "r1",
    };
    const [first, second] = await Promise.all([
      client.runs.start(command),
      createClient(other).runs.start(command),
    ]);
    expect(first.id).toBe(second.id);
    await expect(
      client.runs.start({ ...command, requestId: "r2" }),
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });
    await expect(
      client.runs.start({ ...command, input: "different" }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    await expect
      .poll(async () => (await client.sessions.get(session.id)).run?.status)
      .toBe("completed");
    const result = await client.sessions.get(session.id);
    expect(result.messages.at(-1)?.text).toContain(
      "Document excerpt: Test document",
    );
    expect(
      result.messages.some(
        (m) => m.role === "tool" && m.text.includes("Test document"),
      ),
    ).toBe(true);
    expect(calls()).toBe(1);
    expect(observed).toEqual([...new Set(observed)].sort((a, b) => a - b));
    off();
    await Promise.all([host.dispose(), other.dispose()]);
  });

  it("restores completed model history in a new host with the same database", async () => {
    const dbName = crypto.randomUUID();
    const runtime = createDemoModel();
    const firstHost = createRuntimeHost({
      ...runtime,
      store: createIndexedDBStore(dbName),
    });
    const first = createClient(firstHost);
    const { id } = await first.sessions.create();
    await first.runs.start({ sessionId: id, input: "Remember violet" });
    await expect
      .poll(async () => (await first.sessions.get(id)).run?.status)
      .toBe("completed");
    await firstHost.dispose();
    let turns: unknown[] = [];
    const secondHost = createRuntimeHost({
      ...runtime,
      store: createIndexedDBStore(dbName),
      streamFn(model, context, options) {
        turns = context.messages
          .filter((m) => m.role === "user")
          .map((m) => m.content);
        return runtime.streamFn(model, context, options);
      },
    });
    const second = createClient(secondHost);
    await second.runs.start({ sessionId: id, input: "What colour?" });
    await expect
      .poll(async () => (await second.sessions.get(id)).run?.status)
      .toBe("completed");
    expect(turns).toHaveLength(2);
    expect(JSON.stringify(turns[0])).toContain("Remember violet");
    await secondHost.dispose();
  });

  it("cancels a run and releases the session for the next input", async () => {
    const { host, client } = setup();
    const { id } = await client.sessions.create();
    const run = await client.runs.start({
      sessionId: id,
      input: "read document",
    });
    await client.runs.cancel(run.id);
    await expect
      .poll(async () => (await client.sessions.get(id)).run?.status)
      .toBe("cancelled");
    await host.dispose();
  });

  it("recovers an abandoned run without retrying a tool", async () => {
    const { store, client, calls, host } = setup();
    const { id } = await client.sessions.create();
    await store.update(id, (r) => {
      r.snapshot.run = { id: crypto.randomUUID(), status: "running" };
    });
    expect((await client.sessions.get(id)).run?.status).toBe("interrupted");
    expect(calls()).toBe(0);
    await host.dispose();
  });

  it("isolates explicit memory by scope and filters tags", async () => {
    const { client, host } = setup();
    for (const scope of ["a", "b"])
      await client.memory.put({
        scope,
        id: "theme",
        text: "Dark mode",
        tags: ["ui"],
      });
    expect(await client.memory.search("a", "DARK", ["ui"])).toHaveLength(1);
    expect(await client.memory.search("a", "", ["missing"])).toEqual([]);
    await client.memory.delete("a", "theme");
    expect(await client.memory.search("a")).toEqual([]);
    expect(await client.memory.search("b")).toHaveLength(1);
    await host.dispose();
  });
});
