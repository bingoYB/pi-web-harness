import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { ProviderProfile } from "@pi-web-harness/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { azureOpenAI } from "./azure-openai.js";
import { createProviderRegistry } from "./index.js";
import { openAIResponses } from "./openai-responses.js";

const key = "sk-fixture-4be1d07a9c55";
const signal = new AbortController().signal;

interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  // biome-ignore lint/suspicious/noExplicitAny: request bodies are read loosely in assertions
  body?: any;
}

/** Server-sent events in the Responses format: one message with one text, then usage. */
function response(text: string) {
  const event = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const message = {
    type: "message",
    id: "msg_fixture",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return new Response(
    event("response.created", {
      response: { id: "resp_fixture", status: "in_progress", output: [] },
    }) +
      event("response.output_item.added", {
        output_index: 0,
        item: { ...message, status: "in_progress", content: [] },
      }) +
      event("response.output_text.delta", {
        output_index: 0,
        content_index: 0,
        item_id: message.id,
        delta: text,
      }) +
      event("response.output_item.done", { output_index: 0, item: message }) +
      event("response.completed", {
        response: {
          id: "resp_fixture",
          status: "completed",
          output: [message],
          usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
        },
      }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** An endpoint of the Responses API as a `fetch` function, which keeps what it was sent. */
function endpoint(listing: object = { data: [{ id: "listed" }] }) {
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    sent.push({
      method,
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (method === "GET") return Response.json(listing);
    return response("Hello");
  };
  return { sent, fetch };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("OpenAI's Responses API", () => {
  const profile: ProviderProfile = {
    id: "openai",
    name: "OpenAI",
    kind: "openai-responses",
    baseUrl: "https://llm.test/v1",
    models: [{ id: "thinker", reasoning: true }],
  };

  async function setup() {
    const { sent, fetch } = endpoint();
    const registry = createProviderRegistry({
      store: createMemoryStore(),
      kinds: [openAIResponses],
      fetch,
    });
    await registry.putProvider(profile);
    await registry.setCredential("openai", key);
    return { sent, registry };
  }

  it("lists models and completes through /responses, storing nothing with the provider", async () => {
    const { sent, registry } = await setup();
    expect(await registry.testProvider("openai", undefined, signal)).toEqual({
      ok: true,
      latencyMs: expect.any(Number),
    });
    expect(
      (await registry.listModels("openai", false, signal)).map((m) => m.id),
    ).toEqual(["thinker", "listed"]);
    expect(
      await registry.testProvider("openai", "thinker", signal),
    ).toMatchObject({ ok: true });
    expect(sent.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "https://llm.test/v1/models"],
      ["POST", "https://llm.test/v1/responses"],
    ]);
    for (const request of sent)
      expect(request.headers.authorization).toBe(`Bearer ${key}`);
    expect(sent[1].body).toMatchObject({
      model: "thinker",
      stream: true,
      store: false,
      max_output_tokens: 16,
    });
  });

  it("asks a reasoning model for an effort only when a run names a level", async () => {
    const { sent, registry } = await setup();
    const { model, streamFn } = await registry.resolve(
      { providerId: "openai", modelId: "thinker" },
      signal,
    );
    const ask = async (reasoning?: "low") => {
      const stream = streamFn(
        model,
        normalizeContext({
          messages: [{ role: "user", content: "Hi", timestamp: 1 }],
        }),
        { reasoning },
      );
      for await (const _ of stream);
      return sent.at(-1)?.body;
    };
    // Without a level, no field: `effort: "none"` is refused by older models such as o3.
    const plain = await ask();
    expect(plain).not.toHaveProperty("reasoning");
    expect(plain).not.toHaveProperty("include");
    expect(await ask("low")).toMatchObject({
      reasoning: { effort: "low" },
      // The reasoning comes back sealed, so that the next step of the run can carry it.
      include: ["reasoning.encrypted_content"],
    });
  });
});

describe("Azure OpenAI", () => {
  const profile: ProviderProfile = {
    id: "azure",
    name: "Azure",
    kind: "azure-openai",
    baseUrl: "https://lab.openai.azure.com",
    models: [{ id: "my-deployment" }],
  };

  async function setup() {
    // Azure lists the models a resource could deploy. None of them is a deployment.
    const { sent, fetch } = endpoint({ data: [{ id: "gpt-4o" }] });
    const registry = createProviderRegistry({
      store: createMemoryStore(),
      kinds: [azureOpenAI],
      fetch,
    });
    await registry.putProvider(profile);
    await registry.setCredential("azure", key);
    return { sent, registry };
  }

  it("checks the address and key with the listing, and keeps only the deployments entered", async () => {
    const { sent, registry } = await setup();
    expect(await registry.testProvider("azure", undefined, signal)).toEqual({
      ok: true,
      latencyMs: expect.any(Number),
    });
    expect(sent).toMatchObject([
      {
        method: "GET",
        url: "https://lab.openai.azure.com/openai/v1/models",
        headers: { "api-key": key },
      },
    ]);
    expect(sent[0].headers).not.toHaveProperty("authorization");
    expect(
      (await registry.listModels("azure", false, signal)).map((m) => m.id),
    ).toEqual(["my-deployment"]);
  });

  it("sends a deployment's requests to the resource's /openai/v1/responses", async () => {
    // pi-ai reads these ahead of the model's own address. The profile decides.
    vi.stubEnv("AZURE_OPENAI_BASE_URL", "https://elsewhere.openai.azure.com");
    vi.stubEnv("AZURE_OPENAI_API_VERSION", "2024-10-21");
    vi.stubEnv("AZURE_OPENAI_DEPLOYMENT_NAME_MAP", "my-deployment=other");
    const { sent, registry } = await setup();
    expect(
      await registry.testProvider("azure", "my-deployment", signal),
    ).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).origin + new URL(request.url).pathname).toBe(
      "https://lab.openai.azure.com/openai/v1/responses",
    );
    expect(new URL(request.url).searchParams.get("api-version")).toBe("v1");
    expect(request.headers["api-key"]).toBe(key);
    expect(request.body).toMatchObject({
      model: "my-deployment",
      stream: true,
      store: false,
    });
  });

  it("refuses the key as a header of the profile, which every client can read", async () => {
    const { registry } = await setup();
    await expect(
      registry.putProvider({ ...profile, headers: { "Api-Key": key } }),
    ).rejects.toMatchObject({ code: "INVALID_PROVIDER" });
  });
});
