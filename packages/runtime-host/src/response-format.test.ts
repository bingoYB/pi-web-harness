import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createMemoryStore, type Store } from "@pi-web-harness/persistence";
import type {
  HarnessEvent,
  Message,
  Part,
  Session,
  StructuredInput,
} from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  type HostTool,
  type ResponseFormat,
} from "./index.js";

const INSTRUCTIONS = "Wrap interface in <ui> tags.";
const CAPABILITIES = { supportedCatalogIds: ["test"] };

/**
 * A response format small enough to read: a block is JSON between `<ui>` and
 * `</ui>`, and a block that is not a JSON array is refused.
 */
function testFormat(): ResponseFormat & { begun: unknown[] } {
  const begun: unknown[] = [];
  return {
    id: "a2ui",
    info: { version: "test", catalogIds: ["test"] },
    begun,
    begin(capabilities) {
      begun.push(capabilities);
      if (!capabilities) return undefined;
      let buffer = "";
      let refused: string[] = [];
      const read = (final: boolean): Part[] => {
        const parts: Part[] = [];
        for (;;) {
          const open = buffer.indexOf("<ui>");
          if (open < 0) {
            // Text that may be the start of a tag waits for more.
            const keep = final ? 0 : Math.min(buffer.length, 3);
            const text = buffer.slice(0, buffer.length - keep);
            buffer = buffer.slice(buffer.length - keep);
            if (text) parts.push({ type: "text", text });
            return parts;
          }
          const close = buffer.indexOf("</ui>", open);
          if (close < 0 && !final) {
            if (open > 0)
              parts.push({ type: "text", text: buffer.slice(0, open) });
            buffer = buffer.slice(open);
            return parts;
          }
          if (open > 0)
            parts.push({ type: "text", text: buffer.slice(0, open) });
          const body = buffer.slice(open + 4, close < 0 ? undefined : close);
          buffer = close < 0 ? "" : buffer.slice(close + 5);
          try {
            const messages = JSON.parse(body);
            if (!Array.isArray(messages)) throw new Error("Not a list");
            parts.push({ type: "a2ui", messages });
          } catch (error) {
            refused.push(`Refused: ${(error as Error).message}`);
          }
        }
      };
      return {
        systemPrompt: INSTRUCTIONS,
        feed(text) {
          buffer += text;
          return read(false);
        },
        close: () => read(true),
        rejected() {
          const said = refused.join("\n");
          refused = [];
          return said || undefined;
        },
      };
    },
    describeInput(input: StructuredInput) {
      const action = (input.message as { action?: { name?: unknown } }).action;
      if (typeof action?.name !== "string") throw new Error("Not an action");
      return {
        model: `The user pressed ${action.name}.`,
        shown: `Pressed ${action.name}`,
      };
    },
  };
}

const tool: HostTool = {
  name: "read_document",
  label: "Read",
  description: "Read document",
  parameters: { type: "object", properties: {} },
  async execute() {
    return { content: [{ type: "text", text: "Document" }], details: null };
  },
};

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: { formats?: ResponseFormat[]; store?: Store } = {},
) {
  const model = createScriptedModel(replies);
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store: options.store ?? createMemoryStore(),
    systemPrompt: "Be brief.",
    tools: [tool],
    responseFormats: options.formats,
  });
  const events: HarnessEvent[] = [];
  host.subscribe((event) => events.push(event));
  return { model, host, client: createClient(host), events };
}

async function settled(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}

const shape = (messages: Message[]) =>
  messages.map((m) => [m.role, ...m.parts.map((p) => p.type)]);
type Request = ReturnType<typeof createScriptedModel>["requests"][number];
/** The system prompt of a request, however the request carries it. */
const system = (request: Request) =>
  JSON.stringify([
    request.systemPrompt,
    request.messages.filter((m) => (m.role as string) === "system"),
  ]);
const undated = (request: Request) =>
  JSON.stringify(request, (key, value) =>
    key === "timestamp" ? undefined : value,
  );
const conversation = (request: Request) =>
  request.messages.filter((m) => (m.role as string) !== "system");
const SURFACE = [{ version: "1.0", createSurface: { surfaceId: "main" } }];
const OTHER = [{ version: "1.0", deleteSurface: { surfaceId: "main" } }];
const block = (messages: unknown) => `<ui>${JSON.stringify(messages)}</ui>`;

describe("response formats", () => {
  it("leaves the request and the answer as they are when the host has none or the client draws none", async () => {
    const reply = `Before ${block(SURFACE)} after`;
    const plain = setup([fauxAssistantMessage(reply)]);
    const format = testFormat();
    const unused = setup([fauxAssistantMessage(reply)], { formats: [format] });
    for (const { client } of [plain, unused]) {
      const { id } = await client.sessions.create();
      await client.runs.start({ sessionId: id, input: "Hello" });
      const session = await settled(client, id);
      // The block is text like any other: nothing reads it.
      expect(session.messages[1].parts).toEqual([
        { type: "text", text: reply },
      ]);
    }
    expect(system(plain.model.requests[0])).toContain("Be brief.");
    expect(system(plain.model.requests[0])).not.toContain(INSTRUCTIONS);
    // Apart from the time of the input, the two requests are the same.
    expect(undated(unused.model.requests[0])).toBe(
      undated(plain.model.requests[0]),
    );
    expect(format.begun).toEqual([undefined]);
    expect((await plain.client.hello()).a2ui).toBeUndefined();
    expect((await unused.client.hello()).a2ui).toEqual({
      version: "test",
      catalogIds: ["test"],
    });
    await plain.host.dispose();
    await unused.host.dispose();
  });

  it("splits an answer into text and generated interface, in order and around a tool call, and stores it so", async () => {
    const store = createMemoryStore();
    const first = setup(
      [
        fauxAssistantMessage(
          [
            fauxText(`Reading. ${block(SURFACE)}`),
            fauxToolCall("read_document", {}),
          ],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(`Here: ${block(SURFACE)} Done. ${block(OTHER)}`),
      ],
      { formats: [testFormat()], store },
    );
    const { id } = await first.client.sessions.create();
    await first.client.runs.start({
      sessionId: id,
      input: "Show me",
      a2ui: CAPABILITIES,
    });
    const session = await settled(first.client, id);
    expect(session.run?.status).toBe("completed");
    expect(shape(session.messages)).toEqual([
      ["user", "text"],
      ["assistant", "text", "a2ui", "tool-call"],
      ["tool", "tool-result"],
      ["assistant", "text", "a2ui", "text", "a2ui"],
    ]);
    expect(session.messages[3].parts).toEqual([
      { type: "text", text: "Here: " },
      { type: "a2ui", messages: SURFACE },
      { type: "text", text: " Done. " },
      { type: "a2ui", messages: OTHER },
    ]);
    expect(system(first.model.requests[0])).toContain(
      JSON.stringify(`Be brief.\n\n${INSTRUCTIONS}`).slice(1, -1),
    );
    // No client was ever sent the tags: text arrives without the block.
    const sent = JSON.stringify(first.events);
    expect(sent).not.toContain("<ui>");
    expect(sent).not.toContain("</ui>");
    // The model's own history keeps what it wrote.
    await first.host.dispose();

    const second = setup([fauxAssistantMessage("Plain")], { store });
    expect((await second.client.sessions.get(id)).messages).toEqual(
      session.messages,
    );
    await second.client.runs.start({ sessionId: id, input: "And now?" });
    await settled(second.client, id);
    expect(JSON.stringify(second.model.requests[0].messages)).toContain("<ui>");
    await second.host.dispose();
  });

  it("never shows a refused block, and sends the reason to the model so that it answers again", async () => {
    const store = createMemoryStore();
    const first = setup(
      [
        fauxAssistantMessage("Try <ui>{broken</ui> this"),
        fauxAssistantMessage(`Again ${block(SURFACE)}`),
      ],
      { formats: [testFormat()], store },
    );
    const { id } = await first.client.sessions.create();
    await first.client.runs.start({
      sessionId: id,
      input: "Show me",
      a2ui: CAPABILITIES,
    });
    const session = await settled(first.client, id);
    expect(session.run?.status).toBe("completed");
    // The correction is between the host and the model. The transcript has the two answers.
    expect(shape(session.messages)).toEqual([
      ["user", "text"],
      ["assistant", "text"],
      ["assistant", "text", "a2ui"],
    ]);
    expect(session.messages[1].parts).toEqual([
      { type: "text", text: "Try  this" },
    ]);
    expect(JSON.stringify(first.events)).not.toContain("broken");
    const second = conversation(first.model.requests[1]);
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(second[2])).toContain("Refused:");
    await first.host.dispose();

    // The correction is part of the model's history from then on.
    const later = setup([fauxAssistantMessage("Plain")], { store });
    await later.client.runs.start({ sessionId: id, input: "Next" });
    await settled(later.client, id);
    expect(conversation(later.model.requests[0]).map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    await later.host.dispose();
  });

  it("stops asking for a correction after two", async () => {
    const bad = () => fauxAssistantMessage("<ui>{broken</ui>");
    const { model, host, client } = setup([bad(), bad(), bad(), bad()], {
      formats: [testFormat()],
    });
    const { id } = await client.sessions.create();
    await client.runs.start({
      sessionId: id,
      input: "Show me",
      a2ui: CAPABILITIES,
    });
    const session = await settled(client, id);
    expect(session.run?.status).toBe("completed");
    expect(model.requests).toHaveLength(3);
    // An answer that was nothing but a refused block has nothing to show.
    expect(session.messages.flatMap((m) => m.parts)).toEqual([
      { type: "text", text: "Show me" },
    ]);
    await host.dispose();
  });

  it("takes an action as the input of a run, once however often it is sent", async () => {
    const { model, host, client } = setup(
      [fauxAssistantMessage("Saved"), fauxAssistantMessage("Unused")],
      { formats: [testFormat()] },
    );
    const { id } = await client.sessions.create();
    const input = {
      kind: "a2ui.action" as const,
      message: { version: "1.0", action: { name: "save" } },
    };
    const request = { sessionId: id, input, requestId: "press-1" };
    const [one, two] = await Promise.all([
      client.runs.start(request),
      client.runs.start(request),
    ]);
    expect(two.id).toBe(one.id);
    const session = await settled(client, id);
    expect((await client.runs.start(request)).id).toBe(one.id);
    expect(model.requests).toHaveLength(1);
    // The model is told what happened, the transcript shows what the user did.
    expect(JSON.stringify(model.requests[0].messages)).toContain(
      "The user pressed save.",
    );
    expect(session.messages[0].parts).toEqual([
      { type: "text", text: "Pressed save" },
    ]);
    expect(session.title).toBe("Pressed save");
    // The same request id with another action is a different request.
    await expect(
      client.runs.start({
        ...request,
        input: { ...input, message: { action: { name: "other" } } },
      }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    await expect(
      client.runs.start({
        sessionId: id,
        input: { kind: "a2ui.action", message: { nothing: true } },
      }),
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
      message: "Not an action",
    });
    await host.dispose();

    const none = setup([fauxAssistantMessage("Unused")]);
    const other = await none.client.sessions.create();
    await expect(
      none.client.runs.start({ sessionId: other.id, input }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(none.model.requests).toHaveLength(0);
    await none.host.dispose();
  });
});
