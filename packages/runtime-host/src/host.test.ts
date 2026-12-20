import "fake-indexeddb/auto";
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";
import {
  createIndexedDBStore,
  createMemoryStore,
  type Store,
} from "@pi-web-harness/persistence";
import {
  type ClientTransport,
  HarnessError,
  type HarnessEvent,
  type Message,
  type Session,
} from "@pi-web-harness/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  type HostTool,
  type RuntimeOptions,
} from "./index.js";

type Model = Pick<RuntimeOptions, "model" | "streamFn">;

function setup(
  model: Model = createDemoModel(),
  store: Store = createIndexedDBStore(crypto.randomUUID()),
) {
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
  const options = { ...model, store, tools: [tool] };
  const host = createRuntimeHost(options);
  return {
    options,
    store,
    host,
    client: createClient(host),
    calls: () => calls,
  };
}

/** The session once its run has ended, however it ended. */
async function settled(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}

/** A store that counts its write transactions and can be made to fail one. */
function counting(store: Store) {
  let writes = 0;
  let failAt = 0;
  const counted: Store = {
    ...store,
    write(sessionId, work) {
      if (++writes === failAt)
        return Promise.reject(
          new HarnessError("STORAGE_QUOTA", "The browser's storage is full"),
        );
      return store.write(sessionId, work);
    },
  };
  return {
    store: counted,
    writes: () => writes,
    /** Fail the write that comes `after` writes from now. */
    failWrite(after: number) {
      failAt = writes + after;
    },
  };
}

const shape = (messages: Message[]) =>
  messages.map((m) => [m.role, ...m.parts.map((p) => p.type)]);
const textOf = (message: Message | undefined) =>
  (message?.parts ?? []).flatMap((p) => ("text" in p ? [p.text] : [])).join("");
/** What a request carries apart from the system prompt. */
const conversation = <M extends { role: string }>(request: { messages: M[] }) =>
  request.messages.filter((m) => m.role !== "system");
const toolCall = fauxAssistantMessage(fauxToolCall("read_document", {}), {
  stopReason: "toolUse",
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runs", () => {
  it("deduplicates an admission across hosts, executes a tool and reports every step in order", async () => {
    const { options, host, client, calls } = setup();
    const other = createRuntimeHost(options);
    const session = await client.sessions.create();
    expect(session).toMatchObject({ title: "", sequence: 0, messages: [] });
    const observed: number[] = [];
    const kinds = new Set<string>();
    let latest: Session | undefined;
    const off = client.sessions.subscribe(session.id, (update) => {
      observed.push(update.event.sequence);
      kinds.add(update.event.kind);
      latest = update.session;
    });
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
      // Input for a session that is running is handed to that run, unless the caller says no.
      client.runs.start({ ...command, requestId: "r2", whenBusy: "reject" }),
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });
    await expect(
      client.runs.start({ ...command, input: "different" }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    const result = await settled(client, session.id);
    expect(result.run).toMatchObject({ id: first.id, status: "completed" });
    expect(result.title).toBe("Read this document");

    // The transcript keeps what happened, in the order it happened.
    expect(shape(result.messages)).toEqual([
      ["user", "text"],
      ["assistant", "tool-call"],
      ["tool", "tool-result"],
      ["assistant", "text"],
    ]);
    const [asked, called, answered, reply] = result.messages;
    expect(asked.parts).toEqual([{ type: "text", text: "Read this document" }]);
    expect(called.parts[0]).toMatchObject({
      name: "read_document",
      args: {},
      status: "completed",
    });
    expect(answered.parts[0]).toMatchObject({
      name: "read_document",
      text: "Test document",
      isError: false,
    });
    expect(textOf(reply)).toContain("Document excerpt: Test document");
    expect(result.messages.every((m) => m.runId === first.id)).toBe(true);
    expect(new Set(result.messages.map((m) => m.id)).size).toBe(4);
    expect(calls()).toBe(1);

    // Usage is reported per model request and summed for the run.
    const used = [called, reply].map((m) => m.usage?.totalTokens ?? 0);
    expect(used.every((tokens) => tokens > 0)).toBe(true);
    expect(result.run?.usage?.totalTokens).toBe(used[0] + used[1]);
    expect(result.run?.tools).toMatchObject([
      { name: "read_document", status: "completed" },
    ]);
    expect(result.run?.endedAt).toBeGreaterThanOrEqual(
      result.run?.startedAt ?? Number.NaN,
    );

    // A subscriber got every event once, in sequence, and ends at the same state.
    expect(observed[0]).toBe(0);
    expect(observed).toEqual(observed.map((_, i) => i));
    expect(latest).toEqual(result);
    expect([...kinds].sort()).toEqual([
      "message.added",
      "message.delta",
      "message.updated",
      "run.updated",
      "session.updated",
      "snapshot",
    ]);
    // The host that does not own the run serves the same final state.
    expect(await createClient(other).sessions.get(session.id)).toEqual(result);
    off();
    await Promise.all([host.dispose(), other.dispose()]);
  });

  it("keeps thinking apart from the answer", async () => {
    const model = createScriptedModel([
      fauxAssistantMessage([
        fauxThinking("The user wants a sum. Two and two."),
        fauxText("It is 4."),
      ]),
    ]);
    const { host, client } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "2 + 2?" });
    const result = await settled(client, id);
    expect(result.messages.at(-1)?.parts).toEqual([
      { type: "thinking", text: "The user wants a sum. Two and two." },
      { type: "text", text: "It is 4." },
    ]);
    await host.dispose();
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
    await settled(first, id);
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
    const result = await settled(second, id);
    expect(result.run?.status).toBe("completed");
    expect(turns).toHaveLength(2);
    expect(JSON.stringify(turns[0])).toContain("Remember violet");
    expect(shape(result.messages)).toEqual([
      ["user", "text"],
      ["assistant", "text"],
      ["user", "text"],
      ["assistant", "text"],
    ]);
    await secondHost.dispose();
  });

  it("writes a streamed answer a fixed number of times, however long it is", async () => {
    async function run(length: number) {
      const answer = "word ".repeat(length / 5);
      const counted = counting(createMemoryStore());
      const { host, client } = setup(
        createScriptedModel([fauxAssistantMessage(answer)]),
        counted.store,
      );
      const { id } = await client.sessions.create();
      let events = 0;
      const off = host.subscribe(() => events++);
      await client.runs.start({ sessionId: id, input: "Write" });
      const result = await settled(client, id);
      off();
      expect(textOf(result.messages.at(-1))).toBe(answer);
      await host.dispose();
      return { writes: counted.writes(), events };
    }
    const short = await run(50);
    const long = await run(200_000);
    // Admission, the finished message and the end of the run.
    expect(short.writes).toBe(3);
    // The model sent the long answer in tens of thousands of pieces.
    expect(long.writes).toBe(short.writes);
    // Events are held back too: text that arrives within the same moment shares one.
    expect(long.events).toBeLessThan(200);
  });

  it("stores a long answer while it streams, so another host can serve it", async () => {
    const model = createScriptedModel(
      [fauxAssistantMessage("word ".repeat(700))],
      { tokensPerSecond: 500 },
    );
    const counted = counting(createMemoryStore());
    const { options, host, client } = setup(model, counted.store);
    // A second host on the same store does not own the run. It serves what is stored.
    const other = createRuntimeHost(options);
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Write" });
    const admitted = counted.writes();
    let partial: Session | undefined;
    await expect
      .poll(
        async () => {
          partial = await createClient(other).sessions.get(id);
          // The answer is the second message. The first is the input.
          return textOf(partial.messages[1]).length;
        },
        { timeout: 5000, interval: 100 },
      )
      .toBeGreaterThan(0);
    expect(partial?.run?.status).toBe("running");
    // What is stored is a state the session really had, with the sequence it had then.
    const live = await client.sessions.get(id);
    expect(partial?.sequence).toBeLessThanOrEqual(live.sequence);
    expect(textOf(live.messages[1])).toContain(textOf(partial?.messages[1]));
    // One write per interval, not per piece of text.
    expect(counted.writes() - admitted).toBeLessThanOrEqual(2);
    await client.runs.cancel((await client.sessions.get(id)).run?.id ?? "");
    await settled(client, id);
    await Promise.all([host.dispose(), other.dispose()]);
  });

  it("cancels a run and releases the session for the next input", async () => {
    const { host, client } = setup();
    const { id } = await client.sessions.create();
    const run = await client.runs.start({
      sessionId: id,
      input: "read document",
    });
    await client.runs.cancel(run.id);
    const result = await settled(client, id);
    expect(result.run?.status).toBe("cancelled");
    expect(result.run?.error).toBeUndefined();
    await client.runs.start({ sessionId: id, input: "again" });
    expect((await settled(client, id)).run?.status).toBe("completed");
    await expect(client.runs.cancel("no-such-run")).rejects.toMatchObject({
      code: "RUN_NOT_FOUND",
    });
    await host.dispose();
  });

  it("sends the completed turns of a cancelled run with the next request", async () => {
    const model = createScriptedModel(
      [
        toolCall,
        fauxAssistantMessage("word ".repeat(3000)),
        fauxAssistantMessage("Short answer"),
      ],
      { tokensPerSecond: 400 },
    );
    const { host, client, calls } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Read it" });
    // Wait for the answer that follows the tool, then stop in the middle of it.
    await expect
      .poll(async () => {
        const { messages } = await client.sessions.get(id);
        return messages.length === 4 && textOf(messages[3]).length > 0;
      })
      .toBe(true);
    await client.runs.cancel(run.id);
    const cancelled = await settled(client, id);
    expect(cancelled.run?.status).toBe("cancelled");
    // The transcript keeps the part of the answer that had arrived.
    const partial = textOf(cancelled.messages[3]);
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(15000);

    await client.runs.start({ sessionId: id, input: "And then?" });
    const result = await settled(client, id);
    expect(result.run?.status).toBe("completed");
    expect(textOf(result.messages.at(-1))).toBe("Short answer");
    expect(calls()).toBe(1);
    // The third request carries the first input, the tool call and its result.
    const sent = conversation(model.requests[2]);
    expect(sent.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      // The reply that was cut off. Providers leave it out when they replay.
      "assistant",
      "user",
    ]);
    expect(JSON.stringify(sent[0])).toContain("Read it");
    expect(JSON.stringify(sent[2])).toContain("Test document");
    expect(sent[3]).toMatchObject({ stopReason: "aborted" });
    expect(JSON.stringify(sent[4])).toContain("And then?");
    await host.dispose();
  });

  it("reports a provider failure with a code and keeps the turns before it", async () => {
    const model = createScriptedModel([
      toolCall,
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Upstream is overloaded",
      }),
      fauxAssistantMessage("Recovered"),
    ]);
    const { host, client } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Read it" });
    const failed = await settled(client, id);
    expect(failed.run).toMatchObject({
      status: "failed",
      error: { code: "PROVIDER_ERROR", message: "Upstream is overloaded" },
    });
    await client.runs.start({ sessionId: id, input: "Try again" });
    expect((await settled(client, id)).run?.status).toBe("completed");
    const roles = conversation(model.requests[2]).map((m) => m.role);
    expect(roles.slice(0, 3)).toEqual(["user", "assistant", "toolResult"]);
    expect(roles.at(-1)).toBe("user");
    await host.dispose();
  });

  it("fails the run with a code when the store is full, and loses nothing once it has room", async () => {
    const counted = counting(createMemoryStore());
    const { host, client } = setup(
      createScriptedModel([fauxAssistantMessage("An answer")]),
      counted.store,
    );
    const { id } = await client.sessions.create();
    // The write after admission is the one that stores the finished answer.
    counted.failWrite(2);
    await client.runs.start({ sessionId: id, input: "Write" });
    const result = await settled(client, id);
    expect(result.run).toMatchObject({
      status: "failed",
      error: { code: "STORAGE_QUOTA" },
    });
    // The answer that could not be written then was written with the end of the run.
    expect(textOf(result.messages.at(-1))).toBe("An answer");
    await host.dispose();
    // It is in the store, not only in the memory of the host that ran it.
    const reopened = setup(createDemoModel(), counted.store);
    expect(await reopened.client.sessions.get(id)).toEqual(result);
    await reopened.host.dispose();
  });

  it("recovers an abandoned run without retrying a tool, and closes its tool calls", async () => {
    const model = createScriptedModel([fauxAssistantMessage("Carrying on")]);
    const { store, client, calls, host } = setup(model);
    const { id } = await client.sessions.create();
    const runId = crypto.randomUUID();
    const call = (callId: string, status: "running" | "pending") => ({
      type: "tool-call" as const,
      id: callId,
      name: "read_document",
      args: {},
      status,
    });
    // What a host leaves behind when it dies after starting one of two tool calls.
    await store.write(id, async (tx) => {
      const record = await tx.session();
      const run = {
        id: runId,
        status: "running" as const,
        startedAt: 1,
        tools: [
          { id: "call-1", name: "read_document", status: "running" as const },
        ],
        // The second call was waiting for the user's answer.
        approvals: [
          { id: "a", toolCallId: "call-2", tool: "read_document", args: {} },
        ],
      };
      tx.putMessage(0, {
        id: "m0",
        role: "user",
        parts: [{ type: "text", text: "Read both" }],
        createdAt: 1,
        runId,
      });
      tx.putMessage(1, {
        id: "m1",
        role: "assistant",
        parts: [call("call-1", "running"), call("call-2", "pending")],
        createdAt: 2,
        runId,
      });
      tx.putEntry(0, {
        runId,
        message: { role: "user", content: "Read both", timestamp: 1 },
      });
      tx.putEntry(1, {
        runId,
        message: fauxAssistantMessage(
          [
            fauxToolCall("read_document", {}, { id: "call-1" }),
            fauxToolCall("read_document", {}, { id: "call-2" }),
          ],
          { stopReason: "toolUse" },
        ),
      });
      tx.putSession({
        ...record,
        sequence: 5,
        // The dead host may have sent events up to here.
        reserved: 517,
        run,
        messageCount: 2,
        entryCount: 2,
        runStart: { message: 0, entry: 0 },
      });
      tx.putRun(run);
    });
    const recovered = await client.sessions.get(id);
    expect(recovered.run).toMatchObject({
      status: "interrupted",
      tools: [{ id: "call-1", status: "unknown" }],
    });
    // A run that ended asks nothing any more.
    expect(recovered.run?.approvals).toBeUndefined();
    // A call that had started may have taken effect. One that had not, did not.
    expect(recovered.messages[1].parts).toMatchObject([
      { id: "call-1", status: "unknown" },
      { id: "call-2", status: "failed" },
    ]);
    // Numbered above anything the dead host can have sent.
    expect(recovered.sequence).toBeGreaterThan(517);
    expect(calls()).toBe(0);

    // The next request is one a provider accepts: every tool call has a result.
    await client.runs.start({ sessionId: id, input: "Carry on" });
    expect((await settled(client, id)).run?.status).toBe("completed");
    const results = model.requests[0].messages.filter(
      (m) => m.role === "toolResult",
    );
    expect(results).toMatchObject([
      { toolCallId: "call-1", isError: true },
      { toolCallId: "call-2", isError: true },
    ]);
    expect(JSON.stringify(results[0])).toContain("may or may not");
    expect(JSON.stringify(results[1])).toContain("before this tool call");
    expect(calls()).toBe(0);
    await host.dispose();
  });
});

describe("clients", () => {
  /** A transport that loses events on the way to the client. */
  function lossy(
    transport: ClientTransport,
    lose: (event: HarnessEvent, index: number) => boolean,
  ): ClientTransport {
    let index = 0;
    return {
      request: (command) => transport.request(command),
      subscribe: (listener) =>
        transport.subscribe((event) => {
          if (!lose(event, index++)) listener(event);
        }),
    };
  }

  it("brings a client that misses events to the same state as one that does not", async () => {
    const model = createScriptedModel(
      [toolCall, fauxAssistantMessage("word ".repeat(400))],
      { tokensPerSecond: 2000 },
    );
    const { host, client } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    let lost = 0;
    const unreliable = createClient(
      lossy(host, (event, index) => {
        // Every third event is lost. The last one of a run is not: nothing
        // follows it that would show the gap.
        const last =
          "run" in event && event.kind === "run.updated" && !!event.run.endedAt;
        if (index % 3 !== 1 || last) return false;
        lost++;
        return true;
      }),
    );
    let complete: Session | undefined;
    let patchy: Session | undefined;
    const sequences: number[] = [];
    let snapshots = 0;
    const offs = [
      client.sessions.subscribe(id, (update) => {
        complete = update.session;
      }),
      unreliable.sessions.subscribe(id, (update) => {
        patchy = update.session;
        sequences.push(update.session.sequence);
        if (update.event.kind === "snapshot") snapshots++;
      }),
    ];
    await client.runs.start({ sessionId: id, input: "Read it" });
    const result = await settled(client, id);
    await expect.poll(() => patchy?.run?.status).toBe("completed");
    expect(lost).toBeGreaterThan(5);
    // It asked for the state again instead of applying events to the wrong base.
    expect(snapshots).toBeGreaterThan(1);
    expect(patchy).toEqual(result);
    expect(complete).toEqual(result);
    // It never went back, and never showed a state out of order.
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    for (const off of offs) off();
    await host.dispose();
  });
});

describe("sessions", () => {
  it("names a session after its first input and lists sessions by last use, in pages", async () => {
    const { host, client } = setup(createDemoModel(), createMemoryStore());
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push((await client.sessions.create()).id);
      // Creation times a millisecond apart, so that the order is by time.
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect((await client.sessions.list()).sessions.map((s) => s.id)).toEqual(
      [...ids].reverse(),
    );
    await client.runs.start({
      sessionId: ids[0],
      input: `  Summarize   the report\nand list the risks ${"x".repeat(200)}`,
    });
    await settled(client, ids[0]);
    const first = await client.sessions.list({ limit: 2 });
    // The session that was used last comes first.
    expect(first.sessions.map((s) => s.id)).toEqual([ids[0], ids[2]]);
    expect(first.sessions[0]).toMatchObject({
      // The input, the tool call, its result and the answer.
      messageCount: 4,
      run: { status: "completed" },
    });
    expect(first.sessions[0].title).toMatch(/^Summarize the report and list/);
    expect(first.sessions[0].title.length).toBeLessThanOrEqual(80);
    expect("messages" in first.sessions[0]).toBe(false);
    const second = await client.sessions.list({
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.sessions.map((s) => s.id)).toEqual([ids[1]]);
    expect(second.nextCursor).toBeUndefined();
    await host.dispose();
  });

  it("renames a session, also while it runs, and keeps the name over the generated one", async () => {
    const model = createScriptedModel(
      [fauxAssistantMessage("word ".repeat(300)), fauxAssistantMessage("Ok")],
      { tokensPerSecond: 1000 },
    );
    const { host, client } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    const sequences: number[] = [];
    let latest: Session | undefined;
    const off = client.sessions.subscribe(id, (update) => {
      sequences.push(update.event.sequence);
      latest = update.session;
    });
    await client.sessions.rename(id, "  Quarterly report  ");
    expect(await client.sessions.get(id)).toMatchObject({
      title: "Quarterly report",
      sequence: 1,
    });
    await client.runs.start({ sessionId: id, input: "Something else" });
    await client.sessions.rename(id, "Renamed while running");
    expect((await client.sessions.get(id)).run?.status).toBe("running");
    const result = await settled(client, id);
    expect(result.title).toBe("Renamed while running");
    expect(result.run?.status).toBe("completed");
    expect(latest).toEqual(result);
    expect(sequences).toEqual(sequences.map((_, i) => i));
    const [listed] = (await client.sessions.list()).sessions;
    expect(listed.title).toBe("Renamed while running");
    // Renaming does not move a session up the list.
    await client.sessions.rename(id, "Once more");
    expect((await client.sessions.get(id)).updatedAt).toBe(result.updatedAt);
    await expect(client.sessions.rename("nobody", "x")).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    off();
    await host.dispose();
  });

  it("deletes a session with its history, but not while it runs", async () => {
    const model = createScriptedModel(
      [fauxAssistantMessage("word ".repeat(2000))],
      { tokensPerSecond: 400 },
    );
    const { host, client, store } = setup(model, createMemoryStore());
    const { id } = await client.sessions.create();
    const kept = await client.sessions.create();
    const events: string[] = [];
    const errors: unknown[] = [];
    const off = client.sessions.subscribe(
      id,
      (update) => events.push(update.event.kind),
      (error) => errors.push(error),
    );
    const run = await client.runs.start({ sessionId: id, input: "Write" });
    await expect(client.sessions.delete(id)).rejects.toMatchObject({
      code: "SESSION_BUSY",
    });
    await client.runs.cancel(run.id);
    await settled(client, id);
    await client.sessions.delete(id);
    expect(events.at(-1)).toBe("session.deleted");
    await expect(client.sessions.get(id)).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    await expect(client.runs.cancel(run.id)).rejects.toMatchObject({
      code: "RUN_NOT_FOUND",
    });
    await expect(
      client.runs.start({ sessionId: id, input: "Again" }),
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    expect(await store.read(id, (tx) => tx.entries())).toEqual([]);
    expect((await client.sessions.list()).sessions.map((s) => s.id)).toEqual([
      kept.id,
    ]);
    expect(errors).toEqual([]);
    off();
    await host.dispose();
  });
});

describe("the host", () => {
  it("says when it starts to have work and when it has none left", async () => {
    const busy: boolean[] = [];
    const model = createScriptedModel([
      fauxAssistantMessage("One"),
      fauxAssistantMessage("Two"),
    ]);
    const host = createRuntimeHost({
      model: model.model,
      streamFn: model.streamFn,
      store: createMemoryStore(),
      onBusy: (value) => busy.push(value),
    });
    const client = createClient(host);
    const [a, b] = await Promise.all([
      client.sessions.create(),
      client.sessions.create(),
    ]);
    expect(busy).toEqual([]);
    // Two runs at once are one stretch of work.
    await Promise.all([
      client.runs.start({ sessionId: a.id, input: "Hi" }),
      client.runs.start({ sessionId: b.id, input: "Hi" }),
    ]);
    expect(busy).toEqual([true]);
    await expect.poll(() => busy).toEqual([true, false]);
    for (const { id } of [a, b])
      expect((await client.sessions.get(id)).run?.status).toBe("completed");
    await host.dispose();
  });

  it("says what it speaks, and tells a client of another version so", async () => {
    const { host, client } = setup(createDemoModel(), createMemoryStore());
    expect(await client.hello()).toEqual({
      protocol: [2],
      capabilities: [
        "task-progress",
        "approvals",
        "provided-tools",
        "steering",
        "resume",
        "compaction",
        "images",
        "thinking",
      ],
    });
    // A client asks before it knows the version, so `hello` is answered at any.
    await expect(
      host.request({ v: 1, type: "hello" } as never),
    ).resolves.toMatchObject({ protocol: [2] });
    await expect(
      host.request({ v: 1, type: "session.create" } as never),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_VERSION" });
    await expect(
      host.request({ v: 2, type: "no.such.command" } as never),
    ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    await host.dispose();
    await expect(client.hello()).rejects.toMatchObject({ code: "HOST_CLOSED" });
  });

  it("reports storage use and asks for persistence where the browser has the API", async () => {
    const { host, client } = setup(createDemoModel(), createMemoryStore());
    vi.stubGlobal("navigator", {});
    expect(await client.storage.usage()).toEqual({ persisted: false });
    expect(await client.storage.persist()).toBe(false);
    let asked = 0;
    vi.stubGlobal("navigator", {
      storage: {
        estimate: async () => ({ usage: 1200, quota: 50_000 }),
        persisted: async () => asked > 0,
        persist: async () => {
          asked++;
          return true;
        },
      },
    });
    expect(await client.storage.usage()).toEqual({
      usage: 1200,
      quota: 50_000,
      persisted: false,
    });
    // The host asks only when told to: some browsers show a prompt.
    expect(asked).toBe(0);
    expect(await client.storage.persist()).toBe(true);
    expect((await client.storage.usage()).persisted).toBe(true);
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
