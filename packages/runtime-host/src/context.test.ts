import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { Session } from "@pi-web-harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import { chooseCut, limitsOf, textTokens, tokensOf } from "./context.js";
import { createRuntimeHost, type RuntimeOptions } from "./index.js";

const user = (text: string): AgentMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 1,
});
const result = (text: string): AgentMessage => ({
  role: "toolResult",
  toolCallId: "c",
  toolName: "read",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 1,
});
const calling = (): AgentMessage =>
  fauxAssistantMessage(fauxToolCall("read", {}), { stopReason: "toolUse" });

describe("the estimate", () => {
  it("counts a CJK character as a token and four other characters as one", () => {
    expect(textTokens("abcdefgh")).toBe(2);
    expect(textTokens("你好世界")).toBe(4);
    expect(textTokens("你好 world!")).toBe(2 + 2);
    // An image costs the same whatever its size.
    const image = (data: string): AgentMessage => ({
      role: "user",
      content: [{ type: "image", data, mimeType: "image/png" }],
      timestamp: 1,
    });
    expect(tokensOf(image("x".repeat(40_000)))).toBe(tokensOf(image("x")));
  });

  it("takes its limits from the model unless the host gives them", () => {
    expect(limitsOf({ contextWindow: 100_000, maxTokens: 8000 }, {})).toEqual({
      budget: 92_000,
      keep: 20_000,
    });
    // A model that claims an answer as long as its window still leaves room to read.
    expect(
      limitsOf({ contextWindow: 8000, maxTokens: 8000 }, undefined),
    ).toEqual({ budget: 6000, keep: 3000 });
    expect(
      limitsOf(
        { contextWindow: 100_000, maxTokens: 8000 },
        { contextWindow: 1000, reserveTokens: 200, keepRecentTokens: 100 },
      ),
    ).toEqual({ budget: 800, keep: 100 });
    expect(limitsOf({ contextWindow: 100_000 }, false)).toBeUndefined();
    expect(limitsOf({}, undefined)).toBeUndefined();
  });

  it("cuts where a tool result keeps its call, and never drops the last message", () => {
    const long = "x".repeat(400);
    const messages = [
      user(long),
      calling(),
      result(long),
      calling(),
      result(long),
    ];
    // The last result alone is more than may stay. It stays, with its call.
    expect(chooseCut(messages, 0, 10)).toBe(3);
    // Room for the last two messages and no more.
    expect(chooseCut(messages, 0, 130)).toBe(3);
    // Everything fits in what stays, so there is nothing to summarize.
    expect(chooseCut(messages, 0, 10_000)).toBeUndefined();
    // What was cut before is not cut again.
    expect(chooseCut(messages, 3, 10)).toBeUndefined();
    expect(chooseCut([user(long), user(long), user("Hi")], 0, 10)).toBe(2);
  });
});

/** A window of 600 tokens, of which 500 may be sent and 150 at the end stay as they are. */
const small = { contextWindow: 600, reserveTokens: 100, keepRecentTokens: 150 };

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> = {},
) {
  const model = createScriptedModel(replies);
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store: createMemoryStore(),
    compaction: small,
    ...options,
  });
  return { model, host, client: createClient(host) };
}
async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}
const roles = (request: { messages: { role: string }[] }) =>
  request.messages.map((message) => message.role);
const sent = (request: { messages: unknown[] }) =>
  JSON.stringify(request.messages);
const marks = (session: Session) =>
  session.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "compaction" ? [part] : [])),
  );
/** About 200 tokens that say nothing. */
const filler = " lorem".repeat(130);

describe("a session longer than the context window", () => {
  it("keeps working: the first part is summarized, the transcript keeps it and shows where", async () => {
    const { model, host, client } = setup([
      fauxAssistantMessage(`Apples are red.${filler}`),
      fauxAssistantMessage("SUMMARY: the user asked about apples."),
      fauxAssistantMessage("Pears are green."),
      fauxAssistantMessage("Plums are blue."),
    ]);
    const { id } = await client.sessions.create();
    await client.runs.start({
      sessionId: id,
      input: `Tell me about apples.${filler}`,
    });
    expect(marks(await ended(client, id))).toEqual([]);
    expect(model.requests).toHaveLength(1);

    await client.runs.start({
      sessionId: id,
      input: `And pears?${filler}`,
    });
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    // One more request than answers: the one that wrote the summary.
    expect(model.requests).toHaveLength(3);
    const asked = sent(model.requests[1]);
    expect(asked).toContain("<conversation>");
    expect(asked).toContain("User: Tell me about apples.");
    expect(asked).toContain("Assistant: Apples are red.");
    // The new input is not part of what is summarized.
    expect(asked).not.toContain("And pears?");
    // The model reads the summary in place of the first exchange.
    expect(roles(model.requests[2])).toEqual(["user", "user"]);
    const read = sent(model.requests[2]);
    expect(read).toContain("SUMMARY: the user asked about apples.");
    expect(read).toContain("And pears?");
    expect(read).not.toContain("Tell me about apples.");

    // The transcript lost nothing, and says where the model's reading now starts.
    expect(marks(session)).toEqual([
      {
        type: "compaction",
        summary: "SUMMARY: the user asked about apples.",
        tokens: expect.any(Number),
      },
    ]);
    expect(marks(session)[0].tokens).toBeGreaterThan(500);
    expect(
      session.messages.map((message) =>
        message.parts.map((part) => part.type).join(),
      ),
    ).toEqual(["text", "text", "text", "compaction", "text"]);
    expect(JSON.stringify(session.messages[0])).toContain(
      "Tell me about apples.",
    );
    // The summary's tokens are part of what the run cost.
    expect(session.run?.usage?.totalTokens).toBeGreaterThan(
      session.messages.at(-1)?.usage?.totalTokens ?? 0,
    );

    // The next run starts from the summary. Nothing is summarized twice.
    await client.runs.start({ sessionId: id, input: "And plums?" });
    await ended(client, id);
    expect(model.requests).toHaveLength(4);
    expect(roles(model.requests[3])).toEqual([
      "user",
      "user",
      "assistant",
      "user",
    ]);
    const later = sent(model.requests[3]);
    expect(later).toContain("SUMMARY: the user asked about apples.");
    expect(later).toContain("Pears are green.");
    expect(later).not.toContain("Tell me about apples.");
    expect(marks(await client.sessions.get(id))).toHaveLength(1);
    await host.dispose();
  });

  it("summarizes in the middle of a run, and a tool result keeps its call", async () => {
    const call = () =>
      fauxAssistantMessage(fauxToolCall("read", {}), { stopReason: "toolUse" });
    const { model, host, client } = setup(
      [
        call(),
        call(),
        fauxAssistantMessage("SUMMARY: one page was read."),
        fauxAssistantMessage("Both pages are read."),
        fauxAssistantMessage("Yes."),
      ],
      {
        tools: [
          {
            name: "read",
            label: "Read",
            description: "Read a page",
            parameters: { type: "object", properties: {} },
            async execute() {
              return {
                content: [{ type: "text", text: `A page.${filler}${filler}` }],
                details: null,
              };
            },
          },
        ],
      },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Read two pages" });
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(marks(session)).toHaveLength(1);
    expect(sent(model.requests[2])).toContain("Result of read: A page.");
    // The instructions and the tools stay in front. After the summary come the
    // second call and its result, together.
    expect(roles(model.requests[3])).toEqual([
      "system",
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(sent(model.requests[3])).toContain("SUMMARY: one page was read.");
    // The mark stands where the summary was made: before the answer that needed it.
    expect(session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "assistant",
    ]);
    expect(session.messages[5].parts[0].type).toBe("compaction");

    // The stored place is right: the next run reads from the second call on.
    await client.runs.start({ sessionId: id, input: "Done?" });
    await ended(client, id);
    expect(roles(model.requests[4])).toEqual([
      "system",
      "user",
      "assistant",
      "toolResult",
      "assistant",
      "user",
    ]);
    await host.dispose();
  });

  it("goes on without a summary when none can be made, and says so to the model", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { model, host, client } = setup([
      fauxAssistantMessage(`Apples are red.${filler}`),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "The provider is down",
      }),
      fauxAssistantMessage("Pears are green."),
    ]);
    const { id } = await client.sessions.create();
    await client.runs.start({
      sessionId: id,
      input: `Tell me about apples.${filler}`,
    });
    await ended(client, id);
    await client.runs.start({
      sessionId: id,
      input: `And pears?${filler}`,
    });
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(marks(session)).toMatchObject([{ summary: "" }]);
    expect(sent(model.requests[2])).toContain("no summary of it could be made");
    expect(sent(model.requests[2])).not.toContain("Tell me about apples.");
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
    await host.dispose();
  });

  it("keeps the summary it has when a later one cannot be made", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { model, host, client } = setup([
      fauxAssistantMessage(`Apples are red.${filler}`),
      fauxAssistantMessage("FIRST-SUMMARY: the user asked about apples."),
      fauxAssistantMessage(`Pears are green.${filler}`),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "The provider is down",
      }),
      fauxAssistantMessage("Plums are purple."),
    ]);
    const { id } = await client.sessions.create();
    for (const input of ["Tell me about apples.", "And pears?", "And plums?"]) {
      await client.runs.start({ sessionId: id, input: `${input}${filler}` });
      await ended(client, id);
    }
    const session = await client.sessions.get(id);
    expect(session.run?.status).toBe("completed");
    expect(model.requests).toHaveLength(5);
    // What the first summary says is still in front of the model. Only the
    // part after it went without one, and the model is told so.
    const last = sent(model.requests[4]);
    expect(last).toContain("FIRST-SUMMARY");
    expect(last).toContain("could not be summarized and is missing here");
    expect(last).not.toContain("Pears are green.");
    expect(marks(session)).toHaveLength(2);
    expect(marks(session)[1].summary).toContain("FIRST-SUMMARY");
    logged.mockRestore();
    await host.dispose();
  });

  it("asks for no summary once the run was told to stop", async () => {
    const { model, host, client } = setup(
      [
        // The answer alone takes the session over what may be sent.
        fauxAssistantMessage(
          [
            { type: "text", text: `Let me send it.${filler}${filler}` },
            fauxToolCall("send_mail", {}),
          ],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Never written."),
        fauxAssistantMessage("Never written either."),
      ],
      {
        tools: [
          {
            name: "send_mail",
            label: "Send",
            description: "Send a mail",
            parameters: { type: "object", properties: {} },
            policy: "ask",
            async execute() {
              return {
                content: [{ type: "text", text: "Sent." }],
                details: null,
              };
            },
          },
        ],
      },
    );
    const { id } = await client.sessions.create();
    const run = await client.runs.start({
      sessionId: id,
      input: `Send it.${filler}`,
    });
    await expect
      .poll(async () => (await client.sessions.get(id)).run?.approvals?.length)
      .toBe(1);
    await client.runs.cancel(run.id);
    const session = await ended(client, id);
    expect(session.run?.status).toBe("cancelled");
    for (const request of model.requests)
      expect(sent(request)).not.toContain("<conversation>");
    expect(marks(session)).toEqual([]);
    await host.dispose();
  });

  it("sends everything when the host turned it off", async () => {
    const { model, host, client } = setup(
      [
        fauxAssistantMessage(`Apples are red.${filler}`),
        fauxAssistantMessage("Pears are green."),
      ],
      { compaction: false },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({
      sessionId: id,
      input: `Tell me about apples.${filler}`,
    });
    await ended(client, id);
    await client.runs.start({
      sessionId: id,
      input: `And pears?${filler}`,
    });
    const session = await ended(client, id);
    expect(model.requests).toHaveLength(2);
    expect(sent(model.requests[1])).toContain("Tell me about apples.");
    expect(marks(session)).toEqual([]);
    await host.dispose();
  });
});
