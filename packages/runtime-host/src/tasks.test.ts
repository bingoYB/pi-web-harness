import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type TaskProgress } from "@pi-web-harness/client";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createRuntimeHost,
  defineTask,
  type HostTool,
  type RuntimeOptions,
  type TaskDefinition,
} from "./index.js";

interface Bookmark {
  title: string;
  tags: string[];
}

const bookmarkSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["title", "tags"],
  additionalProperties: false,
};

/** A host whose model replies with `steps`, one per request, and records what it was asked. */
function setup(
  tasks: TaskDefinition[],
  steps: FauxResponseStep[],
  options: Partial<RuntimeOptions> & { tokensPerSecond?: number } = {},
) {
  const { tokensPerSecond, ...hostOptions } = options;
  const faux = createFauxCore({
    api: "task-test",
    provider: "task-test",
    tokensPerSecond,
  });
  const requests: {
    systemPrompt: string;
    tools: string[];
    temperature?: number;
    maxTokens?: number;
    user: unknown;
    /** The role of the last message the model was given. */
    last: string;
  }[] = [];
  faux.setResponses(
    steps.map(
      (step): FauxResponseStep =>
        (context, streamOptions, state, model) => {
          let user: unknown;
          for (const m of context.messages)
            if (m.role === "user") user = m.content;
          requests.push({
            systemPrompt: getCurrentSystemPrompt(context.messages),
            tools: getCurrentTools(context.messages).map((tool) => tool.name),
            temperature: streamOptions?.temperature,
            maxTokens: streamOptions?.maxTokens,
            user,
            last: context.messages.at(-1)?.role ?? "",
          });
          return typeof step === "function"
            ? step(context, streamOptions, state, model)
            : step;
        },
    ),
  );
  const host = createRuntimeHost({
    model: faux.getModel(),
    streamFn: faux.streamSimple,
    tasks,
    ...hostOptions,
  });
  return { host, client: createClient(host), requests };
}

const submit = (value: Record<string, unknown>) =>
  fauxAssistantMessage(fauxToolCall("submit_result", value as never), {
    stopReason: "toolUse",
  });

function lookupTool(log: string[]): HostTool {
  return {
    name: "lookup",
    label: "Lookup",
    description: "Look a word up",
    parameters: {
      type: "object",
      properties: { word: { type: "string" } },
      required: ["word"],
    },
    async execute(_id, params: { word: string }) {
      log.push(params.word);
      return {
        content: [{ type: "text", text: `${params.word}: a definition` }],
        details: null,
      };
    },
  };
}

describe("tasks", () => {
  it("makes one model request with the prepared prompt and returns its text", async () => {
    const translate = defineTask<{ text: string; to: string }>({
      name: "translate",
      description: "Translate text",
      prepare: ({ text, to }) => ({
        systemPrompt: `Translate into ${to}.`,
        prompt: text,
        temperature: 0.1,
        maxTokens: 64,
      }),
    });
    const { host, client, requests } = setup(
      [translate],
      [fauxAssistantMessage("Hello")],
    );

    const result = await client.tasks.run(translate, {
      text: "你好",
      to: "English",
    });

    expect(result).toMatchObject({
      name: "translate",
      output: "Hello",
      text: "Hello",
      requests: 1,
      truncated: false,
      tools: [],
    });
    expect(result.usage.output).toBeGreaterThan(0);
    expect(result.usage.totalTokens).toBeGreaterThan(0);
    expect(requests).toEqual([
      {
        systemPrompt: "Translate into English.",
        tools: [],
        temperature: 0.1,
        maxTokens: 64,
        user: "你好",
        last: "user",
      },
    ]);
    // A task is not a conversation: it leaves no session behind.
    expect(await client.sessions.list()).toEqual({ sessions: [] });
    expect(await client.tasks.list()).toEqual([
      { name: "translate", description: "Translate text" },
    ]);
    await host.dispose();
  });

  it("returns a checked value through the result tool in one request", async () => {
    const analyze = defineTask<{ url: string }, Bookmark>({
      name: "analyzeBookmark",
      outputSchema: bookmarkSchema,
      prepare: ({ url }) => ({ systemPrompt: "Describe.", prompt: url }),
    });
    const { host, client, requests } = setup(
      [analyze],
      // A lone string where the schema wants an array is the kind of slip models make.
      [submit({ title: "Example", tags: "reference" })],
    );

    const run = client.tasks.bind(analyze);
    const result = await run({ url: "https://example.org" });

    expect(result.output).toEqual({ title: "Example", tags: ["reference"] });
    expectTypeOf(result.output).toEqualTypeOf<Bookmark>();
    expectTypeOf(client.tasks.run<{ url: string }, Bookmark>)
      .returns.resolves.toHaveProperty("output")
      .toEqualTypeOf<Bookmark>();
    // Never called: these lines only have to fail to compile.
    void (() => {
      // @ts-expect-error a definition with a typed input needs one
      void client.tasks.run(analyze);
      // @ts-expect-error the input must match the definition
      void client.tasks.run(analyze, { url: 1 });
    });
    expect(result.requests).toBe(1);
    // The result tool is plumbing, not a tool the task used.
    expect(result.tools).toEqual([]);
    expect(requests[0].tools).toEqual(["submit_result"]);
    expect(requests[0].systemPrompt).toContain("Describe.");
    expect(requests[0].systemPrompt).toContain("submit_result");
    await host.dispose();
  });

  it("checks a recursive schema, and names what is wrong with a refused result", async () => {
    const categorySchema = {
      type: "object",
      properties: {
        categories: { type: "array", items: { $ref: "#/$defs/category" } },
      },
      required: ["categories"],
      additionalProperties: false,
      $defs: {
        category: {
          type: "object",
          properties: {
            name: { type: "string" },
            children: {
              anyOf: [
                { type: "array", items: { $ref: "#/$defs/category" } },
                { type: "null" },
              ],
            },
          },
          required: ["name", "children"],
          additionalProperties: false,
        },
      },
    };
    const generate = defineTask<string, { categories: unknown[] }>({
      name: "generateCategories",
      outputSchema: categorySchema,
      prepare: (prompt) => ({ prompt }),
    });
    const tree = {
      categories: [
        { name: "Dev", children: [{ name: "Web", children: null }] },
      ],
    };
    const { host, client } = setup(
      [generate],
      [
        submit(tree),
        submit({ categories: [{ name: "Dev", children: [{ name: 3 }] }] }),
      ],
    );

    expect((await client.tasks.run(generate, "x")).output).toEqual(tree);
    await expect(client.tasks.run(generate, "x")).rejects.toMatchObject({
      code: "INVALID_TASK_OUTPUT",
      message: expect.stringContaining("categories.0.children.0.name"),
    });
    await host.dispose();
  });

  it("accepts JSON in the reply text, and asks for it that way in text mode", async () => {
    const fenced = '```json\n{"title":"Example","tags":["a"]}\n```';
    const viaTool = defineTask<string, Bookmark>({
      name: "viaTool",
      outputSchema: bookmarkSchema,
      prepare: (prompt) => ({ prompt }),
    });
    const viaText = defineTask<string, Bookmark>({
      name: "viaText",
      outputSchema: bookmarkSchema,
      outputMode: "text",
      prepare: (prompt) => ({ prompt }),
    });
    const { host, client, requests } = setup(
      [viaTool, viaText],
      [
        fauxAssistantMessage(fenced),
        fauxAssistantMessage(`Here it is: ${fenced.slice(8, -4)} Done.`),
      ],
    );

    const expected = { title: "Example", tags: ["a"] };
    expect((await client.tasks.run(viaTool, "x")).output).toEqual(expected);
    const text = await client.tasks.run(viaText, "x");
    expect(text.output).toEqual(expected);
    expect(text.text).toContain("Here it is");
    expect(requests[1].tools).toEqual([]);
    expect(requests[1].systemPrompt).toContain('"required":["title","tags"]');
    await host.dispose();
  });

  it("rejects a result that does not match the schema", async () => {
    const task = (name: string, outputMode: "tool" | "text") =>
      defineTask<string, Bookmark>({
        name,
        outputSchema: bookmarkSchema,
        outputMode,
        prepare: (prompt) => ({ prompt }),
      });
    const { host, client, requests } = setup(
      [task("tool", "tool"), task("text", "text"), task("prose", "text")],
      [
        submit({ title: 7 }),
        fauxAssistantMessage('{"title":"Only a title"}'),
        fauxAssistantMessage("I cannot help with that."),
      ],
    );

    for (const name of ["tool", "text", "prose"])
      await expect(client.tasks.run(name, "x")).rejects.toMatchObject({
        code: "INVALID_TASK_OUTPUT",
      });
    // A single-request task never asks the model a second time, even to repair a result.
    expect(requests).toHaveLength(3);
    await host.dispose();
  });

  it("asks again when told to, saying what was wrong with the result", async () => {
    const task = (name: string, outputMode: "tool" | "text") =>
      defineTask<string, Bookmark>({
        name,
        outputSchema: bookmarkSchema,
        outputMode,
        prepare: (prompt) => ({ prompt, retries: 1 }),
      });
    const valid = { title: "Example", tags: ["a"] };
    const { host, client, requests } = setup(
      [task("tool", "tool"), task("text", "text")],
      [
        submit({ title: 7 }),
        submit(valid),
        fauxAssistantMessage('{"title":"Only a title"}'),
        fauxAssistantMessage(JSON.stringify(valid)),
      ],
    );

    // Through the result tool, its refusal is what the model reads.
    const viaTool = await client.tasks.run<string, Bookmark>("tool", "x");
    expect(viaTool.output).toEqual(valid);
    expect(viaTool.requests).toBe(2);
    expect(requests[1].last).toBe("toolResult");
    // In text, the model is told in a message of its own.
    const viaText = await client.tasks.run<string, Bookmark>("text", "x");
    expect(viaText.output).toEqual(valid);
    expect(viaText.requests).toBe(2);
    expect(requests[3].last).toBe("user");
    expect(requests[3].user).toMatch(
      /^That reply cannot be used: .*tags.*\. Reply again with one JSON value and nothing else\.$/,
    );
    // Usage counts every request.
    expect(viaText.usage.totalTokens).toBeGreaterThan(0);
    await host.dispose();
  });

  it("reads a reply with the task's own parser, and stops when the retries are used", async () => {
    const tags = defineTask<string, string[]>({
      name: "tags",
      prepare: (prompt) => ({
        prompt,
        retries: 1,
        parse(reply) {
          const lines = reply.split("\n").filter(Boolean);
          if (lines.length < 2) throw new Error("expected one tag per line");
          return lines;
        },
        retryPrompt: (reason) =>
          `上次输出的格式无效：${reason}。请改正这个问题。`,
      }),
    });
    const { host, client, requests } = setup(
      [tags],
      [
        fauxAssistantMessage("indexeddb, storage"),
        fauxAssistantMessage("indexeddb\nstorage"),
        fauxAssistantMessage("one"),
        fauxAssistantMessage("two"),
      ],
    );

    const result = await client.tasks.run(tags, "x");
    expect(result.output).toEqual(["indexeddb", "storage"]);
    expect(result.text).toBe("indexeddb\nstorage");
    expect(requests[1].user).toBe(
      "上次输出的格式无效：expected one tag per line。请改正这个问题。",
    );
    await expect(client.tasks.run(tags, "x")).rejects.toMatchObject({
      code: "INVALID_TASK_OUTPUT",
      message: expect.stringContaining(
        "expected one tag per line. Model reply: two",
      ),
    });
    // One retry, so two requests for the second invocation and no third.
    expect(requests).toHaveLength(4);
    await host.dispose();
  });

  it("takes the output mode of the invocation over the definition's", async () => {
    const extract = defineTask<{ small: boolean }, Bookmark>({
      name: "extract",
      outputSchema: bookmarkSchema,
      prepare: ({ small }) => ({
        prompt: "x",
        ...(small ? { outputMode: "text" as const } : {}),
      }),
    });
    const { host, client, requests } = setup(
      [extract],
      [
        submit({ title: "A", tags: [] }),
        fauxAssistantMessage('{"title":"B","tags":[]}'),
      ],
    );

    expect((await client.tasks.run(extract, { small: false })).output).toEqual({
      title: "A",
      tags: [],
    });
    expect((await client.tasks.run(extract, { small: true })).output).toEqual({
      title: "B",
      tags: [],
    });
    expect(requests[0].tools).toEqual(["submit_result"]);
    expect(requests[1].tools).toEqual([]);
    expect(requests[1].systemPrompt).toContain(
      "It must match this JSON Schema",
    );
    await host.dispose();
  });

  it("loops over tool calls until the model submits, under the host's tool policy", async () => {
    const looked: string[] = [];
    const define = defineTask<string, Bookmark>({
      name: "define",
      outputSchema: bookmarkSchema,
      prepare: (word) => ({
        prompt: word,
        loop: true,
        tools: [lookupTool(looked)],
      }),
    });
    const seen: string[] = [];
    const { host, client, requests } = setup(
      [define],
      [
        fauxAssistantMessage(
          [
            fauxToolCall("lookup", { word: "harness" }),
            fauxToolCall("lookup", { word: "blocked" }),
          ],
          { stopReason: "toolUse" },
        ),
        // The first submission is refused, so the model gets to correct it.
        submit({ title: "Harness" }),
        submit({ title: "Harness", tags: ["noun"] }),
      ],
      {
        beforeToolCall: async ({ toolCall, args }) => {
          seen.push(toolCall.name);
          return (args as { word?: string }).word === "blocked"
            ? { block: true, reason: "Not allowed" }
            : undefined;
        },
      },
    );

    const result = await client.tasks.run(define, "harness");

    expect(result.output).toEqual({ title: "Harness", tags: ["noun"] });
    expect(result.requests).toBe(3);
    expect(looked).toEqual(["harness"]);
    expect(result.tools.map(({ name, status }) => [name, status])).toEqual([
      ["lookup", "completed"],
      ["lookup", "failed"],
    ]);
    // The policy is asked about the task's tools and never about the result tool.
    expect(seen).toEqual(["lookup", "lookup"]);
    expect(requests[0].tools).toEqual(["lookup", "submit_result"]);
    await host.dispose();
  });

  it("stops at the turn limit without another model request", async () => {
    const looked: string[] = [];
    const again = fauxAssistantMessage(fauxToolCall("lookup", { word: "w" }), {
      stopReason: "toolUse",
    });
    const endless = defineTask<string>({
      name: "endless",
      prepare: (prompt) => ({
        prompt,
        loop: true,
        maxTurns: 2,
        tools: [lookupTool(looked)],
      }),
    });
    const { host, client, requests } = setup([endless], [again, again, again]);

    await expect(client.tasks.run(endless, "x")).rejects.toMatchObject({
      code: "TASK_TURN_LIMIT",
    });
    expect(requests).toHaveLength(2);
    expect(looked).toHaveLength(2);
    await host.dispose();
  });

  it("refuses unknown tasks, invalid input and invalid definitions before calling the model", async () => {
    let prepared = 0;
    const strict = defineTask<{ text: string }>({
      name: "strict",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      prepare: ({ text }) => {
        prepared++;
        return { prompt: text };
      },
    });
    const toolsWithoutLoop = defineTask<string>({
      name: "toolsWithoutLoop",
      prepare: (prompt) => ({ prompt, tools: [lookupTool([])] }),
    });
    const arrayViaTool = defineTask<string, string[]>({
      name: "arrayViaTool",
      outputSchema: { type: "array", items: { type: "string" } },
      prepare: (prompt) => ({ prompt }),
    });
    const noPrompt = defineTask<string>({
      name: "noPrompt",
      prepare: () => ({ systemPrompt: "Only this." }) as never,
    });
    const throwing = defineTask<string>({
      name: "throwing",
      prepare: () => {
        throw new Error("no page is open");
      },
    });
    const badRetries = defineTask<string>({
      name: "badRetries",
      prepare: (prompt) => ({ prompt, retries: -1 }),
    });
    const badMode = defineTask<string>({
      name: "badMode",
      outputSchema: bookmarkSchema,
      prepare: (prompt) => ({ prompt, outputMode: "json" as never }),
    });
    const { host, client, requests } = setup(
      [
        strict,
        toolsWithoutLoop,
        arrayViaTool,
        noPrompt,
        throwing,
        badRetries,
        badMode,
      ],
      [],
    );

    await expect(client.tasks.run("missing")).rejects.toMatchObject({
      code: "TASK_NOT_FOUND",
    });
    await expect(
      client.tasks.run("strict", { text: 42 }),
    ).rejects.toMatchObject({ code: "INVALID_TASK_INPUT" });
    expect(prepared).toBe(0);
    for (const name of [
      "toolsWithoutLoop",
      "arrayViaTool",
      "noPrompt",
      "badRetries",
      "badMode",
    ])
      await expect(client.tasks.run(name, "x")).rejects.toMatchObject({
        code: "INVALID_TASK",
      });
    await expect(client.tasks.run("throwing", "x")).rejects.toMatchObject({
      code: "TASK_FAILED",
      message: expect.stringContaining("no page is open"),
    });
    expect(requests).toEqual([]);
    expect(() =>
      createRuntimeHost({ ...optionsOf(), tasks: [strict, strict] }),
    ).toThrow(/registered twice/);
    await host.dispose();
  });

  it("reports provider failures, truncated replies and image prompts", async () => {
    const echo = defineTask<string>({
      name: "echo",
      prepare: (prompt) => ({ prompt }),
    });
    const describeImage = defineTask<{ data: string }>({
      name: "describeImage",
      prepare: ({ data }) => ({
        prompt: [
          { type: "text", text: "Describe this image." },
          { type: "image", data, mimeType: "image/png" },
        ],
      }),
    });
    const { host, client, requests } = setup(
      [echo, describeImage],
      [
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "401 invalid api key",
        }),
        fauxAssistantMessage("Cut off mid", { stopReason: "length" }),
        fauxAssistantMessage("A cat."),
      ],
    );

    await expect(client.tasks.run(echo, "x")).rejects.toMatchObject({
      code: "TASK_FAILED",
      message: "401 invalid api key",
    });
    expect(await client.tasks.run(echo, "x")).toMatchObject({
      output: "Cut off mid",
      truncated: true,
    });
    expect(
      (await client.tasks.run(describeImage, { data: "AAAA" })).output,
    ).toBe("A cat.");
    expect(requests[2].user).toEqual([
      { type: "text", text: "Describe this image." },
      { type: "image", data: "AAAA", mimeType: "image/png" },
    ]);
    await host.dispose();
  });

  it("reports progress to the caller that asks for it, and sends nothing otherwise", async () => {
    const explain = defineTask<string>({
      name: "explain",
      prepare: (word) => ({
        prompt: word,
        loop: true,
        tools: [lookupTool([])],
      }),
    });
    const answer = `A harness is ${"a set of straps, ".repeat(12)}and more.`;
    const steps = [
      fauxAssistantMessage(fauxToolCall("lookup", { word: "harness" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(answer),
    ];
    const { host, client } = setup([explain], [...steps, ...steps], {
      tokensPerSecond: 300,
    });
    const published: (string | undefined)[] = [];
    host.subscribe((event) =>
      published.push("taskId" in event ? event.taskId : undefined),
    );

    // Nobody asked, so the host sends nothing while the task runs.
    const quiet = await client.tasks.run(explain, "harness");
    expect(quiet.output).toBe(answer);
    expect(published).toEqual([]);

    const progress: TaskProgress[] = [];
    const result = await client.tasks.run(explain, "harness", {
      onProgress: (step) => progress.push(step),
    });
    // The reply arrives in pieces that add up to the result.
    const pieces = progress.flatMap((p) => (p.type === "text" ? [p.text] : []));
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(result.text);
    expect(
      progress.flatMap((p) =>
        p.type === "tool" ? [[p.tool.name, p.tool.status]] : [],
      ),
    ).toEqual([
      ["lookup", "running"],
      ["lookup", "completed"],
    ]);
    // Every event names its invocation, which is how a caller tells its own from another's.
    expect(new Set(published)).toEqual(new Set([result.id]));
    // Progress is not kept: the result is the same with or without it.
    expect(result.output).toBe(quiet.output);
    await host.dispose();
  });

  it("cancels an invocation through its signal, and every invocation on dispose", async () => {
    const slow = defineTask<string>({
      name: "slow",
      prepare: (prompt) => ({ prompt }),
    });
    const long = fauxAssistantMessage("word ".repeat(2000));
    const { host, client, requests } = setup([slow], [long, long], {
      tokensPerSecond: 50,
    });

    const controller = new AbortController();
    const cancelled = client.tasks.run(slow, "x", {
      signal: controller.signal,
    });
    await expect.poll(() => requests.length).toBe(1);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ code: "TASK_CANCELLED" });

    const pending = client.tasks.run(slow, "x");
    await expect.poll(() => requests.length).toBe(2);
    const settled = expect(pending).rejects.toMatchObject({
      code: "TASK_CANCELLED",
    });
    await host.dispose();
    await settled;

    await expect(
      client.tasks.run(slow, "x", { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    expect(requests).toHaveLength(2);
  });
});

function optionsOf(): RuntimeOptions {
  const faux = createFauxCore({ api: "task-test", provider: "task-test" });
  return { model: faux.getModel(), streamFn: faux.streamSimple };
}
