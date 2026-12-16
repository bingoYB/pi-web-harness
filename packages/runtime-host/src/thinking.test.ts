import {
  createProvider,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web/client";
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { anthropicCompatible } from "@pi-web/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createMemoryStore, type Store } from "@pi-web/persistence";
import type {
  Command,
  ModelRef,
  Session,
  ThinkingLevel,
} from "@pi-web/protocol";
import { describe, expect, it } from "vitest";
import { createOpenAIEndpoint } from "../../../test/fixtures/openai-endpoint.js";
import { createScriptedModel } from "../test/scripted-model.js";
import { createRuntimeHost, defineTask, type RuntimeOptions } from "./index.js";

const key = "sk-fixture-7d20c4e1b93f";
// biome-ignore lint/suspicious/noExplicitAny: request bodies are read loosely in assertions
type Body = Record<string, any>;

/** The `event:`/`data:` frames of Anthropic's Messages stream. */
const frame = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/**
 * An Anthropic-compatible endpoint that records what it is sent. Asked to
 * think, it shows a thought before its answer, as Claude does.
 */
function anthropicEndpoint() {
  const bodies: Body[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    const blocks: string[] = [];
    if (body.thinking?.type === "enabled")
      blocks.push(
        frame("content_block_start", {
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        }),
        frame("content_block_delta", {
          index: 0,
          delta: { type: "thinking_delta", thinking: "Weighing it." },
        }),
        frame("content_block_delta", {
          index: 0,
          delta: { type: "signature_delta", signature: "sig-fixture" },
        }),
        frame("content_block_stop", { index: 0 }),
      );
    const index = blocks.length ? 1 : 0;
    blocks.push(
      frame("content_block_start", {
        index,
        content_block: { type: "text", text: "" },
      }),
      frame("content_block_delta", {
        index,
        delta: { type: "text_delta", text: "Hello" },
      }),
      frame("content_block_stop", { index }),
    );
    return new Response(
      frame("message_start", {
        message: {
          id: "msg_fixture",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 4, output_tokens: 1 },
        },
      }) +
        blocks.join("") +
        frame("message_delta", {
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 2 },
        }) +
        frame("message_stop", {}),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  return { bodies, fetch };
}

/** A host whose user added one endpoint of each compatible kind, each with a model that reasons and one that does not. */
async function setup(options: Partial<RuntimeOptions> = {}) {
  const openai = createOpenAIEndpoint({
    key,
    models: [{ id: "thinker" }, { id: "plain" }],
  });
  const anthropic = anthropicEndpoint();
  const store = createMemoryStore();
  const models = createProviderRegistry({
    store,
    kinds: [openAICompatible, anthropicCompatible],
    // Each kind has its own address, so one `fetch` can answer for both.
    fetch: (input, init) =>
      String(input instanceof Request ? input.url : input).startsWith(
        "https://claude.test",
      )
        ? anthropic.fetch(input, init)
        : openai.fetch(input, init),
  });
  await models.putProvider({
    id: "lab",
    name: "Lab gateway",
    kind: "openai-compatible",
    baseUrl: "https://llm.test/v1",
    models: [{ id: "thinker", reasoning: true }, { id: "plain" }],
  });
  await models.putProvider({
    id: "claude",
    name: "Claude",
    kind: "anthropic-compatible",
    baseUrl: "https://claude.test",
    models: [
      { id: "claude-thinker", reasoning: true, maxTokens: 32_000 },
      { id: "claude-plain", maxTokens: 32_000 },
    ],
  });
  await models.setCredential("lab", key);
  await models.setCredential("claude", key);
  const host = createRuntimeHost({
    store,
    models,
    tasks: [ask],
    ...options,
  });
  const client = createClient(host);
  return {
    host,
    client,
    /** What the OpenAI-compatible endpoint was sent, request by request. */
    openai: () => openai.requests.flatMap((r) => (r.body ? [r.body] : [])),
    anthropic: () => anthropic.bodies,
  };
}

const ask = defineTask<{
  model: ModelRef;
  thinkingLevel?: ThinkingLevel;
  maxTokens?: number;
  temperature?: number;
}>({
  name: "ask",
  prepare: (input) => ({ prompt: "Say hello", ...input }),
});

const thinker = { providerId: "lab", modelId: "thinker" };
const plain = { providerId: "lab", modelId: "plain" };
const claudeThinker = { providerId: "claude", modelId: "claude-thinker" };
const claudePlain = { providerId: "claude", modelId: "claude-plain" };

async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status)
    .not.toBe("running");
  return client.sessions.get(id);
}

/** Start a run in a new session and wait for its end. */
async function run(
  client: HarnessClient,
  model: ModelRef,
  thinkingLevel?: ThinkingLevel,
) {
  const { id } = await client.sessions.create();
  await client.runs.start({
    sessionId: id,
    input: "Hi",
    model,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  });
  const session = await ended(client, id);
  expect(session.run?.status).toBe("completed");
  return session;
}

/** A request without what changes from one session to the next. */
const fixed = ({ messages: _messages, ...rest }: Body) => rest;
const thoughts = (session: Session) =>
  session.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "thinking" ? [part.text] : [],
    ),
  );

describe("a reasoning level", () => {
  it("changes nothing when it is off or not named, as before it existed", async () => {
    const before = await setup();
    await run(before.client, thinker);
    await run(before.client, claudeThinker);
    for (const thinkingLevel of [undefined, "off"] as const) {
      const after = await setup(thinkingLevel ? { thinkingLevel } : {});
      await run(after.client, thinker, thinkingLevel);
      await run(after.client, claudeThinker, thinkingLevel);
      expect(after.openai().map(fixed)).toEqual(before.openai().map(fixed));
      expect(after.anthropic().map(fixed)).toEqual(
        before.anthropic().map(fixed),
      );
    }
    // What is sent today: no effort to an OpenAI-compatible model, and
    // thinking turned off for an Anthropic one that has it.
    expect(before.openai()[0]).not.toHaveProperty("reasoning_effort");
    expect(before.anthropic()[0].thinking).toEqual({ type: "disabled" });
  });

  it("reaches an OpenAI-compatible endpoint as reasoning_effort, and the thought is a thinking part", async () => {
    const { client, openai } = await setup();
    const session = await run(client, thinker, "high");
    expect(openai()[0].reasoning_effort).toBe("high");
    expect(thoughts(session)).toEqual(["Thinking at high."]);
    expect(session.messages.at(-1)?.parts.map((part) => part.type)).toEqual([
      "thinking",
      "text",
    ]);
    // A level the model does not have is lowered by pi to the highest it has.
    await run(client, thinker, "max");
    expect(openai()[1].reasoning_effort).toBe("high");
    await run(client, thinker, "minimal");
    expect(openai()[2].reasoning_effort).toBe("minimal");
  });

  it("reaches an Anthropic-compatible endpoint as a thinking budget", async () => {
    const { client, anthropic } = await setup();
    const session = await run(client, claudeThinker, "high");
    expect(anthropic()[0]).toMatchObject({
      thinking: { type: "enabled", budget_tokens: 16_384 },
      max_tokens: 32_000,
    });
    expect(thoughts(session)).toEqual(["Weighing it."]);
    await run(client, claudeThinker, "low");
    expect(anthropic()[1].thinking).toMatchObject({
      type: "enabled",
      budget_tokens: 2048,
    });
  });

  it("is not sent to a model whose info says it does not reason, and is no error", async () => {
    const { client, openai, anthropic } = await setup();
    await run(client, plain);
    await run(client, plain, "high");
    expect(openai()[1]).not.toHaveProperty("reasoning_effort");
    expect(fixed(openai()[1])).toEqual(fixed(openai()[0]));
    await run(client, claudePlain);
    await run(client, claudePlain, "high");
    expect(anthropic()[1]).not.toHaveProperty("thinking");
    expect(fixed(anthropic()[1])).toEqual(fixed(anthropic()[0]));
    // Given a level, pi would raise the output limit by a thinking budget and
    // drop the temperature, also for a model without thinking. So it gets none.
    const sampled = { model: claudePlain, maxTokens: 512, temperature: 0.2 };
    await client.tasks.run(ask, sampled);
    await client.tasks.run(ask, { ...sampled, thinkingLevel: "high" });
    expect(anthropic()[3]).toMatchObject({ max_tokens: 512, temperature: 0.2 });
    expect(anthropic()[3]).toEqual(anthropic()[2]);
  });

  it("comes from the host's default when a run names none, and a run's own wins", async () => {
    const { client, openai } = await setup({ thinkingLevel: "medium" });
    await run(client, thinker);
    await run(client, thinker, "low");
    await run(client, thinker, "off");
    expect(openai().map((body) => body.reasoning_effort)).toEqual([
      "medium",
      "low",
      undefined,
    ]);
  });

  it("is asked for by a task, which does not take the host's default", async () => {
    const { client, openai } = await setup({ thinkingLevel: "high" });
    await client.tasks.run(ask, { model: thinker });
    await client.tasks.run(ask, { model: thinker, thinkingLevel: "medium" });
    await client.tasks.run(ask, { model: plain, thinkingLevel: "medium" });
    expect(openai().map((body) => body.reasoning_effort)).toEqual([
      undefined,
      "medium",
      undefined,
    ]);
    // A task's result is its answer. What the model thought is not part of it.
    expect(
      await client.tasks.run(ask, { model: thinker, thinkingLevel: "low" }),
    ).toMatchObject({ output: "Hello", text: "Hello" });
  });

  it("refuses a level pi does not have", async () => {
    const { host } = await setup();
    const { id } = await createClient(host).sessions.create();
    for (const type of ["run.start", "run.resume"])
      await expect(
        host.request({
          v: 2,
          type,
          sessionId: id,
          requestId: "r",
          input: "Hi",
          thinkingLevel: "extreme",
        } as unknown as Command),
      ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    expect(() =>
      createRuntimeHost({
        ...createScriptedModel([]),
        thinkingLevel: "extreme" as ThinkingLevel,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_OPTIONS" }));
    const odd = defineTask({
      name: "odd",
      prepare: () => ({
        prompt: "Hi",
        thinkingLevel: "extreme" as ThinkingLevel,
      }),
    });
    const tasks = createClient(
      createRuntimeHost({ ...createScriptedModel([]), tasks: [odd] }),
    ).tasks;
    await expect(tasks.run(odd, {})).rejects.toMatchObject({
      code: "INVALID_TASK",
      message: expect.stringContaining("extreme"),
    });
  });

  it("says that the host takes one", async () => {
    const { client } = await setup();
    expect((await client.hello()).capabilities).toContain("thinking");
  });
});

describe("a reasoning level for other models", () => {
  /** A model that answers "Hello" and records the options of each request. */
  function recording(reasoning: boolean) {
    const scripted = createScriptedModel(
      Array.from({ length: 4 }, () => fauxAssistantMessage("Hello")),
    );
    const levels: (string | undefined)[] = [];
    return {
      model: { ...scripted.model, reasoning },
      streamFn: ((model, context, options?: SimpleStreamOptions) => {
        levels.push(options?.reasoning);
        return scripted.streamFn(model, context, options);
      }) as typeof scripted.streamFn,
      levels,
    };
  }

  it("reaches the stream function of the application's own model", async () => {
    const own = recording(true);
    const client = createClient(
      createRuntimeHost({ model: own.model, streamFn: own.streamFn }),
    );
    for (const level of [undefined, "off", "medium"] as const) {
      const { id } = await client.sessions.create();
      await client.runs.start({
        sessionId: id,
        input: "Hi",
        ...(level ? { thinkingLevel: level } : {}),
      });
      await ended(client, id);
    }
    // pi's agent leaves the option out for "off".
    expect(own.levels).toEqual([undefined, undefined, "medium"]);

    const without = recording(false);
    const other = createClient(
      createRuntimeHost({ model: without.model, streamFn: without.streamFn }),
    );
    const { id } = await other.sessions.create();
    await other.runs.start({
      sessionId: id,
      input: "Hi",
      thinkingLevel: "high",
    });
    await ended(other, id);
    expect(without.levels).toEqual([undefined]);
  });

  it("reaches a built-in pi-ai provider", async () => {
    const faux = createFauxCore({ api: "builtin-test", provider: "acme" });
    faux.setResponses([
      fauxAssistantMessage("Hello"),
      fauxAssistantMessage("Hello"),
    ]);
    const levels: (string | undefined)[] = [];
    const acme = () =>
      createProvider({
        id: "acme",
        name: "Acme",
        models: [{ ...faux.getModel(), reasoning: true }],
        api: {
          stream: faux.stream,
          streamSimple(model, context, options) {
            levels.push(options?.reasoning);
            return faux.streamSimple(model, context, options);
          },
        },
        auth: {
          apiKey: {
            name: "Acme API key",
            async resolve({ credential }) {
              return credential?.key
                ? { auth: { apiKey: credential.key } }
                : undefined;
            },
          },
        },
      });
    const store = createMemoryStore();
    const models = createProviderRegistry({ store, builtins: [acme] });
    await models.putProvider({
      id: "acme",
      name: "Acme",
      kind: "builtin",
      builtin: "acme",
      models: [],
    });
    await models.setCredential("acme", key);
    const client = createClient(createRuntimeHost({ store, models }));
    const model = { providerId: "acme", modelId: faux.getModel().id };
    await run(client, model);
    await run(client, model, "xhigh");
    expect(levels).toEqual([undefined, "xhigh"]);
  });

  it("goes with a run that goes on after an interruption, or comes from the host's default", async () => {
    const own = recording(true);
    const store = createMemoryStore();
    const client = createClient(
      createRuntimeHost({
        model: own.model,
        streamFn: own.streamFn,
        store,
        thinkingLevel: "low",
      }),
    );
    for (const thinkingLevel of ["high", undefined] as const) {
      const id = await deadRun(client, store);
      await client.runs.resume({
        sessionId: id,
        ...(thinkingLevel ? { thinkingLevel } : {}),
      });
      await ended(client, id);
    }
    expect(own.levels).toEqual(["high", "low"]);
  });
});

/** A session whose run a host left as running. Reading it finds the run interrupted. */
async function deadRun(client: HarnessClient, store: Store) {
  const { id } = await client.sessions.create();
  await store.write(id, async (tx) => {
    const record = await tx.session();
    const run = { id: `dead-${id}`, status: "running" as const, startedAt: 1 };
    tx.putEntry(0, {
      runId: run.id,
      message: { role: "user", content: "Say hello", timestamp: 1 },
    });
    tx.putSession({ ...record, run, entryCount: 1 });
    tx.putRun(run);
  });
  return id;
}
