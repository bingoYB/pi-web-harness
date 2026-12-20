import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { Session } from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import { createRuntimeHost, type RuntimeOptions } from "./index.js";

/** One transparent pixel. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const png = (name?: string) => ({
  mediaType: "image/png" as const,
  data: PIXEL,
  ...(name ? { name } : {}),
});

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> = {},
) {
  const model = createScriptedModel(replies);
  const store = createMemoryStore();
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store,
    ...options,
  });
  return { model, store, host, client: createClient(host) };
}
async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}
const sent = (request: { messages: unknown[] }) =>
  JSON.stringify(request.messages);
const images = (session: Session) =>
  session.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "image" ? [part] : [])),
  );

describe("images", () => {
  it("sends an image to the model, names it in the transcript and stores its content once", async () => {
    const { model, store, host, client } = setup([
      fauxAssistantMessage("A single pixel."),
      fauxAssistantMessage("Still a pixel."),
    ]);
    const { id } = await client.sessions.create();
    const first = {
      sessionId: id,
      input: "What is this?",
      images: [png("pixel.png")],
      requestId: "first",
    };
    const run = await client.runs.start(first);
    // The same request again is the same run. With another image it is another request.
    expect(await client.runs.start(first)).toEqual(run);
    await expect(
      client.runs.start({ ...first, images: [png(), png()] }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    // The model got the picture.
    expect(model.requests[0].messages.at(-1)).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "What is this?" },
        { type: "image", data: PIXEL, mimeType: "image/png" },
      ],
    });
    // The transcript names it, and holds none of its content.
    expect(session.messages[0].parts).toEqual([
      { type: "text", text: "What is this?" },
      {
        type: "image",
        attachmentId: expect.any(String),
        mediaType: "image/png",
        name: "pixel.png",
      },
    ]);
    expect(JSON.stringify(session)).not.toContain(PIXEL);
    const [{ attachmentId }] = images(session);
    expect(await client.attachments.get(id, attachmentId)).toEqual({
      id: attachmentId,
      mediaType: "image/png",
      name: "pixel.png",
      data: PIXEL,
    });
    await expect(client.attachments.get(id, "none")).rejects.toMatchObject({
      code: "ATTACHMENT_NOT_FOUND",
    });
    // The history names it too: the content is stored in one place.
    const entries = await store.read(id, (tx) => tx.entries());
    expect(JSON.stringify(entries)).not.toContain(PIXEL);
    expect(JSON.stringify(entries)).toContain(attachmentId);

    // A later run reads the image again, from the store.
    await client.runs.start({ sessionId: id, input: "Are you sure?" });
    await ended(client, id);
    expect(model.requests[1].messages[0]).toMatchObject({
      content: [{ type: "text" }, { type: "image", data: PIXEL }],
    });
    // It goes with its session.
    await client.sessions.delete(id);
    expect(
      await store.read(id, (tx) => tx.attachment(attachmentId)),
    ).toBeUndefined();
    await host.dispose();
  });

  it("refuses images the model cannot read, too many of them, and one that is too large", async () => {
    const blind = createScriptedModel([fauxAssistantMessage("Hello")]);
    const host = createRuntimeHost({
      model: { ...blind.model, input: ["text"] },
      streamFn: blind.streamFn,
      store: createMemoryStore(),
    });
    const client = createClient(host);
    const { id } = await client.sessions.create();
    await expect(
      client.runs.start({ sessionId: id, input: "Look", images: [png()] }),
    ).rejects.toMatchObject({ code: "MODEL_INPUT_UNSUPPORTED" });
    // Nothing of the refused input was recorded.
    expect(await client.sessions.get(id)).toMatchObject({
      run: null,
      messages: [],
    });
    await host.dispose();

    const limited = setup([], { imageLimits: { maxCount: 1, maxBytes: 50 } });
    const session = await limited.client.sessions.create();
    const start = (input: object) =>
      limited.client.runs.start({
        sessionId: session.id,
        input: "Look",
        ...input,
      });
    await expect(start({ images: [png()] })).rejects.toMatchObject({
      code: "ATTACHMENT_TOO_LARGE",
    });
    const tiny = { mediaType: "image/png" as const, data: "AAEC" };
    await expect(start({ images: [tiny, tiny] })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    // Only the kinds of image an <img> draws and that carry no script.
    await expect(
      start({ images: [{ mediaType: "image/svg+xml", data: "AAEC" }] }),
    ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    await expect(
      start({ images: [{ mediaType: "image/png", data: "not base64!" }] }),
    ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    expect((await limited.client.sessions.get(session.id)).messages).toEqual(
      [],
    );
    await limited.host.dispose();
  });

  it("takes an image with input that arrives during a run", async () => {
    const { model, store, host, client } = setup(
      [
        fauxAssistantMessage(fauxToolCall("wait", {}), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage("I see the pixel."),
        fauxAssistantMessage("Yes."),
      ],
      {
        tools: [
          {
            name: "wait",
            label: "Wait",
            description: "Wait",
            parameters: { type: "object", properties: {} },
            policy: "ask",
            async execute() {
              return {
                content: [{ type: "text", text: "Done." }],
                details: null,
              };
            },
          },
        ],
      },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Wait a moment" });
    await expect
      .poll(async () => (await client.sessions.get(id)).run?.approvals?.length)
      .toBe(1);
    const approval = (await client.sessions.get(id)).run?.approvals?.[0];
    await client.runs.start({
      sessionId: id,
      input: "Look at this meanwhile",
      images: [png()],
    });
    await client.approvals.resolve(approval?.id ?? "", "allow");
    const session = await ended(client, id);
    expect(sent(model.requests[1])).toContain(PIXEL);
    const [{ attachmentId }] = images(session);
    expect((await client.attachments.get(id, attachmentId)).data).toBe(PIXEL);
    // Stored by name here as well, and read back for the next run.
    expect(
      JSON.stringify(await store.read(id, (tx) => tx.entries())),
    ).not.toContain(PIXEL);
    await client.runs.start({ sessionId: id, input: "Was it a pixel?" });
    await ended(client, id);
    expect(sent(model.requests[2])).toContain(PIXEL);
    await host.dispose();
  });
});
