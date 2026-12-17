import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web/client";
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createMemoryStore, type Store } from "@pi-web/persistence";
import type { HarnessEvent, Part, Session } from "@pi-web/protocol";
import { describe, expect, it } from "vitest";
import { createOpenAIEndpoint } from "../../../test/fixtures/openai-endpoint.js";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  type HostTool,
  type RuntimeOptions,
  type ToolContext,
  type TraceEvent,
} from "./index.js";

const call = (name: string, args: Record<string, string> = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
  details: null,
});
/** A tool that answers with what `run` returns. */
const tool = (
  name: string,
  run: HostTool["execute"],
  more: Partial<HostTool> = {},
): HostTool => ({
  name,
  label: name,
  description: name,
  parameters: { type: "object", properties: {} },
  execute: run,
  ...more,
});

/** A host on a scripted model that records the sampling options of each request. */
function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> = {},
  tokensPerSecond?: number,
) {
  const model = createScriptedModel(replies, { tokensPerSecond });
  const sampling: (SimpleStreamOptions | undefined)[] = [];
  const store = options.store ?? createMemoryStore();
  const trace: TraceEvent[] = [];
  const host = createRuntimeHost({
    model: model.model,
    streamFn: ((m, context, given?: SimpleStreamOptions) => {
      sampling.push(given);
      return model.streamFn(m, context, given);
    }) as typeof model.streamFn,
    store,
    onTrace: (event) => trace.push(event),
    ...options,
  });
  const events: HarnessEvent[] = [];
  host.subscribe((event) => events.push(event));
  return {
    model,
    host,
    client: createClient(host),
    events,
    sampling,
    store,
    trace,
  };
}

async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}
/** Start a run, in a new session unless one is named, and wait for its end. */
async function run(client: HarnessClient, input = "Go", sessionId?: string) {
  const id = sessionId ?? (await client.sessions.create()).id;
  await client.runs.start({ sessionId: id, input });
  return ended(client, id);
}
function parts<T extends Part["type"]>(session: Session, type: T) {
  return session.messages.flatMap((message) =>
    message.parts.filter(
      (part): part is Extract<Part, { type: T }> => part.type === type,
    ),
  );
}
type Request = ReturnType<typeof createScriptedModel>["requests"][number];
/** The system prompt of a request, however the request carries it. */
const system = (request: Request) =>
  JSON.stringify([
    request.systemPrompt,
    request.messages.filter((m) => (m.role as string) === "system"),
  ]);

describe("a tool's session and run", () => {
  it("are given to the tool, with the application's data for the session, kept in the store", async () => {
    const told: { sessionId?: string; runId?: string }[] = [];
    const remember = tool("remember", async (_id, args, _s, _u, context) => {
      told.push({ sessionId: context?.sessionId, runId: context?.runId });
      const seen = (context?.data.get("seenBookmarkIds") ?? []) as string[];
      context?.data.set("seenBookmarkIds", [...seen, args.id]);
      return text(`Seen before: ${seen.join(",") || "none"}`);
    });
    const replies = [
      call("remember", { id: "b1" }),
      fauxAssistantMessage("Noted"),
      call("remember", { id: "b2" }),
      fauxAssistantMessage("Noted"),
    ];
    const first = setup(replies, { tools: [remember] });
    const one = await run(first.client);
    const other = await run(first.client);
    expect(told).toEqual([
      { sessionId: one.id, runId: one.run?.id },
      { sessionId: other.id, runId: other.run?.id },
    ]);
    // Each session has data of its own.
    expect(parts(other, "tool-result")[0].text).toBe("Seen before: none");
    await first.host.dispose();

    // A host that starts later on the same store finds what the first wrote.
    const second = setup(
      [call("remember", { id: "b3" }), fauxAssistantMessage("Noted")],
      { tools: [remember], store: first.store },
    );
    const again = await run(second.client, "More", one.id);
    expect(parts(again, "tool-result").at(-1)?.text).toBe("Seen before: b1");
    expect((await first.store.read(one.id, (tx) => tx.session())).data).toEqual(
      { seenBookmarkIds: ["b1", "b3"] },
    );
    // Clients never see it.
    for (const seen of [first.events, second.events, again])
      expect(JSON.stringify(seen)).not.toContain("seenBookmarkIds");
    await second.host.dispose();
  });

  it("refuses data that is not JSON or too much, hands out copies, and stops changing once the run ended", async () => {
    let kept: ToolContext | undefined;
    const probe = tool("probe", async (_id, _args, _s, _u, context) => {
      if (!context) throw new Error("No context");
      kept = context;
      const refused: string[] = [];
      for (const [key, value] of [
        ["function", () => 1],
        ["bigint", 1n],
        ["large", "x".repeat(70_000)],
      ] as const)
        try {
          context.data.set(key, value);
        } catch {
          refused.push(key);
        }
      context.data.set("list", [1]);
      (context.data.get("list") as number[]).push(2);
      context.data.set("when", new Date(0));
      context.data.set("gone", true);
      context.data.set("gone", undefined);
      return text(
        JSON.stringify({
          refused,
          list: context.data.get("list"),
          when: context.data.get("when"),
          gone: context.data.get("gone") ?? "gone",
          inherited: context.data.get("toString") ?? "none",
        }),
      );
    });
    const { client, store, host } = setup(
      [call("probe"), fauxAssistantMessage("Done")],
      { tools: [probe] },
    );
    const session = await run(client);
    expect(JSON.parse(parts(session, "tool-result")[0].text)).toEqual({
      refused: ["function", "bigint", "large"],
      list: [1],
      when: "1970-01-01T00:00:00.000Z",
      gone: "gone",
      inherited: "none",
    });
    expect((await store.read(session.id, (tx) => tx.session())).data).toEqual({
      list: [1],
      when: "1970-01-01T00:00:00.000Z",
    });
    expect(kept?.data.get("list")).toEqual([1]);
    expect(() => kept?.data.set("late", 1)).toThrow();
    await host.dispose();
  });

  it("is not given to a task's tool, which has no session", async () => {
    let given: unknown = "unset";
    const probe = tool("probe", async (_id, _args, _s, _u, context) => {
      given = context;
      return text("ok");
    });
    const { client, host } = setup(
      [call("probe"), fauxAssistantMessage("Done")],
      {
        tasks: [
          {
            name: "check",
            prepare: () => ({ prompt: "Go", tools: [probe], loop: true }),
          },
        ],
      },
    );
    await client.tasks.run({ name: "check" }, undefined);
    expect(given).toBeUndefined();
    await host.dispose();
  });
});

describe("what a tool hands to clients", () => {
  const found = { ids: ["b1", "b2"], query: "react" };
  const tools = [
    tool("search", async () => ({ ...text("2 found"), details: found }), {
      shareDetails: true,
    }),
    tool("private", async () => ({ ...text("1"), details: { key: "k" } })),
    tool(
      "huge",
      async () => ({ ...text("big"), details: { blob: "x".repeat(20_000) } }),
      { shareDetails: true },
    ),
    tool("nothing", async () => text("none"), { shareDetails: true }),
    tool(
      "broken",
      async () => {
        throw new Error("Index unavailable");
      },
      { shareDetails: true },
    ),
  ];

  it("is the details of a tool that opts in, as JSON, within 16 KiB", async () => {
    const { client, host, events } = setup(
      [
        fauxAssistantMessage(
          tools.map((one) => fauxToolCall(one.name, {})),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Done"),
      ],
      { tools },
    );
    const session = await run(client);
    const results = Object.fromEntries(
      parts(session, "tool-result").map((part) => [part.name, part]),
    );
    expect(results.search).toMatchObject({ text: "2 found", details: found });
    for (const name of ["private", "huge", "nothing"])
      expect(results[name]).not.toHaveProperty("details");
    // A tool that throws has pi's empty details.
    expect(results.broken).toMatchObject({ isError: true, details: {} });
    // The model read the text, never the details.
    expect(JSON.stringify(events)).not.toContain('"key":"k"');
    // Kept with the transcript.
    expect(
      parts(await client.sessions.get(session.id), "tool-result")[0],
    ).toEqual(results[parts(session, "tool-result")[0].name]);
    await host.dispose();
  });
});

describe("a tool's label", () => {
  it("names the call in the transcript, unless it is the name", async () => {
    const tools = [
      tool("search_bookmarks", async () => text("ok"), {
        label: "Search bookmarks",
      }),
      tool("plain", async () => text("ok")),
      tool("long", async () => text("ok"), { label: "L".repeat(500) }),
    ];
    const { client, host } = setup(
      [
        fauxAssistantMessage(
          tools.map((one) => fauxToolCall(one.name, {})),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Done"),
      ],
      { tools },
    );
    const session = await run(client);
    const calls = parts(session, "tool-call");
    expect(calls.map((part) => part.label)).toEqual([
      "Search bookmarks",
      undefined,
      "L".repeat(200),
    ]);
    expect(calls[1]).not.toHaveProperty("label");
    await host.dispose();
  });
});

describe("the system prompt of a run", () => {
  it("can be written by a function when the run starts, from the session's data", async () => {
    let language = "en";
    const asked: { sessionId: string; runId: string }[] = [];
    const pin = tool("pin", async (_id, _args, _s, _u, context) => {
      context?.data.set("pinned", "bookmarks");
      return text("Pinned");
    });
    const { client, host, model } = setup(
      [
        call("pin"),
        fauxAssistantMessage("Pinned it"),
        fauxAssistantMessage("你好"),
      ],
      {
        tools: [pin],
        systemPrompt: async ({ sessionId, runId, data, signal }) => {
          expect(signal.aborted).toBe(false);
          asked.push({ sessionId, runId });
          const pinned = data.get("pinned");
          return [
            language === "zh" ? "用中文回答。" : "Answer in English.",
            pinned ? `Pinned: ${pinned}.` : "",
          ].join(" ");
        },
      },
    );
    const first = await run(client);
    language = "zh";
    const second = await run(client, "你好", first.id);
    // Once per run, not per request.
    expect(asked).toEqual([
      { sessionId: first.id, runId: first.run?.id },
      { sessionId: first.id, runId: second.run?.id },
    ]);
    expect(model.requests).toHaveLength(3);
    expect(system(model.requests[0])).toContain("Answer in English.");
    expect(system(model.requests[1])).not.toContain("Pinned:");
    expect(system(model.requests[2])).toContain(
      "用中文回答。 Pinned: bookmarks.",
    );
    await host.dispose();
  });

  it("fails the request when the function throws, and records nothing", async () => {
    const { client, host, model } = setup([fauxAssistantMessage("Hi")], {
      systemPrompt: () => {
        throw new Error("No language chosen");
      },
    });
    const { id } = await client.sessions.create();
    await expect(
      client.runs.start({ sessionId: id, input: "Hi" }),
    ).rejects.toThrow("No language chosen");
    const session = await client.sessions.get(id);
    expect(session.run).toBeNull();
    expect(session.messages).toEqual([]);
    expect(model.requests).toHaveLength(0);
    await host.dispose();
  });
});

describe("a run's temperature", () => {
  it("is sent with every model request of a run, and is not sent when not set", async () => {
    const replies = [call("noop"), fauxAssistantMessage("Done")];
    const noop = tool("noop", async () => text("ok"));
    const without = setup(replies, { tools: [noop] });
    await run(without.client);
    expect(without.sampling).toHaveLength(2);
    for (const given of without.sampling)
      expect(given?.temperature).toBeUndefined();
    await without.host.dispose();

    const cool = setup(replies, { tools: [noop], temperature: 0.2 });
    await run(cool.client);
    expect(cool.sampling.map((given) => given?.temperature)).toEqual([
      0.2, 0.2,
    ]);
    await cool.host.dispose();
  });

  it("reaches an OpenAI-compatible endpoint", async () => {
    const key = "sk-fixture-3a1f";
    const endpoint = createOpenAIEndpoint({ key, models: [{ id: "small" }] });
    const store: Store = createMemoryStore();
    const models = createProviderRegistry({
      store,
      kinds: [openAICompatible],
      fetch: endpoint.fetch,
    });
    await models.putProvider({
      id: "lab",
      name: "Lab",
      kind: "openai-compatible",
      baseUrl: "https://llm.test/v1",
      models: [{ id: "small" }],
    });
    await models.setCredential("lab", key);
    await models.setDefaultModel({ providerId: "lab", modelId: "small" });
    const host = createRuntimeHost({ store, models, temperature: 0.2 });
    await run(createClient(host));
    const bodies = endpoint.requests.flatMap((r) => (r.body ? [r.body] : []));
    expect(bodies.at(-1)?.temperature).toBe(0.2);
    await host.dispose();
  });

  it("and the turn limit are checked when the host is made", () => {
    const { model } = createScriptedModel([]);
    const make = (options: Partial<RuntimeOptions>) => () =>
      createRuntimeHost({
        model,
        streamFn: createScriptedModel([]).streamFn,
        ...options,
      });
    for (const temperature of [-0.1, Number.NaN])
      expect(make({ temperature })).toThrow(
        expect.objectContaining({ code: "INVALID_OPTIONS" }),
      );
    for (const maxTurns of [0, 1.5, -2])
      expect(make({ maxTurns })).toThrow(
        expect.objectContaining({ code: "INVALID_OPTIONS" }),
      );
    expect(make({ temperature: 0, maxTurns: 1 })).not.toThrow();
  });
});

describe("a run's turn limit", () => {
  it("ends a run that would ask the model again, after the calls of its last reply", async () => {
    let executed = 0;
    const step = tool("step", async () => text(`Step ${++executed}`));
    const { client, host, model, trace } = setup(
      [call("step"), call("step"), call("step"), fauxAssistantMessage("Done")],
      { tools: [step], maxTurns: 2 },
    );
    const first = await run(client);
    expect(model.requests).toHaveLength(2);
    expect(executed).toBe(2);
    expect(first.run).toMatchObject({
      status: "failed",
      error: {
        code: "TURN_LIMIT",
        message: "The run stopped after 2 model requests.",
      },
    });
    expect(parts(first, "tool-call").map((part) => part.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(trace).toContainEqual(
      expect.objectContaining({ type: "run", error: "TURN_LIMIT" }),
    );

    // More input starts a run that reads what the last one left, within its own limit.
    const second = await run(client, "Go on", first.id);
    expect(second.run?.status).toBe("completed");
    expect(JSON.stringify(model.requests[2].messages)).toContain("Step 2");
    expect(model.requests).toHaveLength(4);
    expect(executed).toBe(3);
    await host.dispose();
  });

  it("ends a run at the limit that was given input while it answered, and keeps the input for the next", async () => {
    const { client, host, model } = setup(
      [
        fauxAssistantMessage("An answer that takes a while to arrive."),
        fauxAssistantMessage("Done"),
      ],
      { maxTurns: 1 },
      40,
    );
    const { id } = await client.sessions.create();
    const started = await client.runs.start({ sessionId: id, input: "First" });
    await expect
      .poll(async () => (await client.sessions.get(id)).messages.length)
      .toBe(2);
    expect(
      await client.runs.start({ sessionId: id, input: "And this" }),
    ).toEqual(started);
    const stopped = await ended(client, id);
    expect(stopped.run?.error?.code).toBe("TURN_LIMIT");
    expect(model.requests).toHaveLength(1);
    const next = await run(client, "Go on", id);
    expect(next.run?.status).toBe("completed");
    const history = JSON.stringify(model.requests[1].messages);
    expect(history.match(/And this/g)).toHaveLength(1);
    expect(history.indexOf("And this")).toBeLessThan(history.indexOf("Go on"));
    await host.dispose();
  });

  it("lets a run that answers at the limit complete", async () => {
    const { client, host } = setup(
      [call("noop"), fauxAssistantMessage("Done")],
      { tools: [tool("noop", async () => text("ok"))], maxTurns: 2 },
    );
    const session = await run(client);
    expect(session.run?.status).toBe("completed");
    expect(session.run?.error).toBeUndefined();
    await host.dispose();
  });
});
