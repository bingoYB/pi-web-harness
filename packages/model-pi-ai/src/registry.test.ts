import { createProvider } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { ModelInfo, ProviderProfile } from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import {
  anthropicListing,
  gatewayListing,
} from "../../../test/fixtures/model-listings.js";
import { createOpenAIEndpoint } from "../../../test/fixtures/openai-endpoint.js";
import { anthropicCompatible } from "./anthropic-compatible.js";
import {
  createDemoModel,
  createProviderRegistry,
  type ProviderRegistryOptions,
} from "./index.js";
import { openAICompatible } from "./openai-compatible.js";

const key = "sk-fixture-9c41f0aa27d3";
const signal = new AbortController().signal;
const profile: ProviderProfile = {
  id: "lab",
  name: "Lab gateway",
  kind: "openai-compatible",
  baseUrl: "https://llm.test/v1",
  models: [{ id: "small", name: "Small", maxTokens: 512 }],
};

function setup(
  options: Partial<Parameters<typeof createProviderRegistry>[0]> = {},
) {
  const endpoint = createOpenAIEndpoint({
    key,
    models: [
      { id: "small" },
      {
        id: "large",
        name: "Large",
        context_length: 200_000,
        top_provider: { max_completion_tokens: 8192 },
      },
    ],
  });
  const store = createMemoryStore();
  const registry = createProviderRegistry({
    store,
    kinds: [openAICompatible],
    fetch: endpoint.fetch,
    ...options,
  });
  return { endpoint, store, registry };
}

describe("provider registry", () => {
  it("stores profiles apart from keys and never hands a key back", async () => {
    const { registry, store } = setup();
    expect(await registry.listProviders()).toEqual([]);
    expect(
      await registry.putProvider({
        ...profile,
        name: "  Lab gateway ",
        baseUrl: "https://llm.test/v1/",
        headers: { "x-team": "docs" },
        models: [...profile.models, { id: "small", name: "Small again" }],
      }),
    ).toEqual({
      ...profile,
      headers: { "x-team": "docs" },
      // The last entry for an id wins.
      models: [{ id: "small", name: "Small again" }],
      credential: { configured: false },
    });
    await registry.setCredential("lab", `  ${key}\n`);
    const listed = await registry.listProviders();
    expect(listed[0].credential).toEqual({ configured: true, type: "api_key" });
    // Neither what the registry answers nor what it stores contains the key.
    const visible = JSON.stringify([
      listed,
      await registry.listModels(undefined, false, signal),
      await registry.getDefaultModel(),
      await store.providers.entries(),
    ]);
    expect(visible).not.toContain(key);
    const sealed = (await store.credentials.get("lab")) as {
      data: ArrayBuffer;
    };
    expect(new TextDecoder().decode(sealed.data)).not.toContain(key);

    await registry.clearCredential("lab");
    expect((await registry.listProviders())[0].credential.configured).toBe(
      false,
    );
    await expect(registry.setCredential("nope", key)).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
    });
  });

  it("refuses profiles it could not use or that would expose a secret", async () => {
    const { registry } = setup();
    const refused = (change: Partial<ProviderProfile>, message: RegExp) =>
      expect(
        registry.putProvider({ ...profile, ...change }),
      ).rejects.toMatchObject({ code: "INVALID_PROVIDER", message });
    await refused({ baseUrl: undefined }, /not a valid URL/);
    await refused({ baseUrl: "ftp://llm.test" }, /https:\/\/ or http:\/\//);
    await refused({ baseUrl: `https://user:${key}@llm.test/v1` }, /credential/);
    await refused({ baseUrl: "https://llm.test/v1?key=1" }, /query/);
    await refused({ headers: { Authorization: `Bearer ${key}` } }, /secret/);
    await refused({ headers: { "X-Api-Key": key } }, /secret/);
    // A kind or a built-in provider that this host was not given.
    await refused({ kind: "anthropic-compatible" }, /does not support/);
    await refused({ kind: "builtin", builtin: "lab" }, /does not offer/);
    await refused({ kind: "builtin", builtin: "openai" }, /must be its/);
    expect(await registry.listProviders()).toEqual([]);
  });

  it("lists what the user entered merged with what the endpoint serves", async () => {
    const { registry, endpoint } = setup();
    await registry.putProvider(profile);
    await registry.setCredential("lab", key);
    // Before the endpoint was asked, only the hand-entered model is known.
    expect(await registry.listModels("lab", false, signal)).toEqual([
      {
        providerId: "lab",
        id: "small",
        name: "Small",
        contextWindow: 128_000,
        maxTokens: 512,
        input: ["text"],
        reasoning: false,
        isDefault: false,
      },
    ]);
    expect(endpoint.requests).toHaveLength(0);

    const refreshed = await registry.listModels("lab", true, signal);
    expect(endpoint.requests).toMatchObject([
      {
        method: "GET",
        url: "https://llm.test/v1/models",
        headers: { authorization: `Bearer ${key}` },
      },
    ]);
    // The user's fields win for "small". "large" keeps the limits the endpoint stated.
    expect(
      refreshed.map((m) => [m.id, m.name, m.contextWindow, m.maxTokens]),
    ).toEqual([
      ["small", "Small", 128_000, 512],
      ["large", "Large", 200_000, 8192],
    ]);
    // The list is kept, so a new registry on the same store knows it without asking again.
    endpoint.requests.length = 0;
    expect(await registry.listModels(undefined, false, signal)).toEqual(
      refreshed,
    );
    expect(endpoint.requests).toHaveLength(0);

    // A different address invalidates what the old one listed.
    await registry.putProvider({
      ...profile,
      baseUrl: "https://other.test/v1",
    });
    expect(
      (await registry.listModels("lab", false, signal)).map((m) => m.id),
    ).toEqual(["small"]);

    endpoint.mode = "offline";
    await expect(
      registry.listModels("lab", true, signal),
    ).rejects.toMatchObject({ code: "MODEL_LIST_FAILED" });
    // Listing every provider still answers when one of them cannot be refreshed.
    expect(await registry.listModels(undefined, true, signal)).toHaveLength(1);
  });

  it("takes what a model reads and whether it reasons from the listing, under what the user entered", async () => {
    const endpoint = createOpenAIEndpoint({ key, models: gatewayListing.data });
    const registry = createProviderRegistry({
      store: createMemoryStore(),
      kinds: [openAICompatible],
      fetch: endpoint.fetch,
    });
    await registry.putProvider({
      ...profile,
      // The user says "mixed" reads only text and caps its replies. The listing says it reads images.
      models: [{ id: "mixed", input: ["text"], maxTokens: 1024 }],
    });
    await registry.setCredential("lab", key);
    const listed = await registry.listModels("lab", true, signal);
    const pick = ({
      id,
      contextWindow,
      maxTokens,
      input,
      reasoning,
    }: ModelInfo) => ({
      id,
      contextWindow,
      maxTokens,
      input,
      reasoning,
    });
    expect(listed.map(pick)).toEqual([
      {
        id: "mixed",
        contextWindow: 200_000,
        maxTokens: 1024,
        input: ["text"],
        reasoning: true,
      },
      {
        id: "seer",
        contextWindow: 400_000,
        maxTokens: 65_536,
        input: ["text", "image"],
        reasoning: true,
      },
      {
        id: "litellm-style",
        contextWindow: 128_000,
        maxTokens: 16_384,
        input: ["text", "image"],
        reasoning: false,
      },
      // Nothing stated: the defaults.
      {
        id: "plain",
        contextWindow: 8_192,
        maxTokens: 4_096,
        input: ["text"],
        reasoning: false,
      },
    ]);
    // A run reads the bound model, which is what the host checks an image against.
    const { model } = await registry.resolve(
      { providerId: "lab", modelId: "seer" },
      signal,
    );
    expect(model).toMatchObject({ input: ["text", "image"], reasoning: true });
  });

  it("resolves a named model, the default model, or the fallback", async () => {
    const fallback = createDemoModel();
    const { registry } = setup({ fallback });
    // Nothing configured: the fallback runs, and it has no reference.
    expect(await registry.resolve(undefined, signal)).toBe(fallback);
    await registry.putProvider(profile);
    const bound = await registry.resolve(
      { providerId: "lab", modelId: "small" },
      signal,
    );
    expect(bound.ref).toEqual({ providerId: "lab", modelId: "small" });
    expect(bound.model).toMatchObject({
      id: "small",
      provider: "lab",
      api: "openai-completions",
      baseUrl: "https://llm.test/v1",
      maxTokens: 512,
    });
    await expect(
      registry.resolve({ providerId: "lab", modelId: "ghost" }, signal),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    await expect(
      registry.resolve({ providerId: "ghost", modelId: "small" }, signal),
    ).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });

    await expect(
      registry.setDefaultModel({ providerId: "lab", modelId: "ghost" }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    await registry.setDefaultModel({ providerId: "lab", modelId: "small" });
    expect((await registry.resolve(undefined, signal)).ref).toEqual(bound.ref);
    expect(
      (await registry.listModels(undefined, false, signal))[0].isDefault,
    ).toBe(true);
    // Deleting the provider removes its key and the default that pointed at it.
    await registry.setCredential("lab", key);
    await registry.deleteProvider("lab");
    expect(await registry.getDefaultModel()).toBeNull();
    expect(await registry.resolve(undefined, signal)).toBe(fallback);
    await registry.putProvider(profile);
    expect((await registry.listProviders())[0].credential.configured).toBe(
      false,
    );

    const strict = setup().registry;
    await expect(strict.resolve(undefined, signal)).rejects.toMatchObject({
      code: "MODEL_REQUIRED",
    });
    const aborted = new AbortController();
    aborted.abort();
    await expect(strict.resolve(undefined, aborted.signal)).rejects.toThrow();
  });

  it("sees providers that another host wrote to the same store", async () => {
    const { registry, store, endpoint } = setup();
    const other = createProviderRegistry({
      store,
      kinds: [openAICompatible],
      fetch: endpoint.fetch,
    });
    await other.putProvider(profile);
    expect(
      (await registry.resolve({ providerId: "lab", modelId: "small" }, signal))
        .model.maxTokens,
    ).toBe(512);
    await other.putProvider({
      ...profile,
      models: [{ id: "small", maxTokens: 64 }],
    });
    expect(
      (await registry.resolve({ providerId: "lab", modelId: "small" }, signal))
        .model.maxTokens,
    ).toBe(64);
  });

  it("lists the kinds a user may add, in the order it was given them", () => {
    expect(createProviderRegistry().providerKinds).toEqual([]);
    expect(
      createProviderRegistry({ kinds: [anthropicCompatible, openAICompatible] })
        .providerKinds,
    ).toEqual(["anthropic-compatible", "openai-compatible"]);
    const faux = createFauxCore({ api: "builtin-test", provider: "acme" });
    const acme = () =>
      createProvider({
        id: "acme",
        name: "Acme",
        models: [faux.getModel()],
        api: { stream: faux.stream, streamSimple: faux.streamSimple },
        auth: {
          apiKey: { name: "Acme API key", resolve: async () => undefined },
        },
      });
    expect(
      createProviderRegistry({ kinds: [openAICompatible], builtins: [acme] })
        .providerKinds,
    ).toEqual(["openai-compatible", "builtin"]);
    expect(createProviderRegistry({ builtins: [acme] }).providerKinds).toEqual([
      "builtin",
    ]);
  });
});

describe("the store of the host", () => {
  const endpoint = () =>
    createOpenAIEndpoint({ key, models: [{ id: "small" }] });
  const hostless = (options: Partial<ProviderRegistryOptions> = {}) =>
    createProviderRegistry({
      kinds: [openAICompatible],
      fetch: endpoint().fetch,
      ...options,
    });

  it("keeps profiles and the sealed key in the store of the host it is given to", async () => {
    const registry = hostless();
    const store = createMemoryStore();
    registry.attach({ store });
    await registry.putProvider(profile);
    await registry.setCredential("lab", key);
    await registry.setDefaultModel({ providerId: "lab", modelId: "small" });
    expect(await store.providers.get("lab")).toMatchObject({ id: "lab" });
    expect(await store.settings.get("model.default")).toEqual({
      providerId: "lab",
      modelId: "small",
    });
    const sealed = (await store.credentials.get("lab")) as {
      type: string;
      data: ArrayBuffer;
    };
    expect(sealed.type).toBe("api_key");
    expect(new TextDecoder().decode(sealed.data)).not.toContain(key);
    // What the registry answers carries no key, whichever store holds it.
    expect(JSON.stringify(await registry.listProviders())).not.toContain(key);
    expect((await registry.resolve(undefined, signal)).ref?.providerId).toBe(
      "lab",
    );
  });

  it("refuses every method until it has a store", async () => {
    const registry = hostless({ fallback: createDemoModel() });
    const missing = {
      code: "INVALID_OPTIONS",
      message: expect.stringMatching(/`store`.*host/),
    };
    await expect(registry.listProviders()).rejects.toMatchObject(missing);
    await expect(registry.putProvider(profile)).rejects.toMatchObject(missing);
    await expect(registry.setCredential("lab", key)).rejects.toMatchObject(
      missing,
    );
    await expect(registry.clearCredential("lab")).rejects.toMatchObject(
      missing,
    );
    await expect(registry.deleteProvider("lab")).rejects.toMatchObject(missing);
    await expect(
      registry.testProvider("lab", undefined, signal),
    ).rejects.toMatchObject(missing);
    await expect(
      registry.listModels(undefined, false, signal),
    ).rejects.toMatchObject(missing);
    await expect(registry.getDefaultModel()).rejects.toMatchObject(missing);
    await expect(registry.setDefaultModel(null)).rejects.toMatchObject(missing);
    // Not even the fallback: the default model the user chose is in the store.
    await expect(registry.resolve(undefined, signal)).rejects.toMatchObject(
      missing,
    );
    // Once a host gives it one, the same registry works.
    registry.attach({ store: createMemoryStore() });
    expect(await registry.listProviders()).toEqual([]);
  });

  it("refuses a second host with another store, which would split its data", async () => {
    const registry = hostless();
    const store = createMemoryStore();
    registry.attach({ store });
    // The same store again is the same data.
    registry.attach({ store });
    expect(() => registry.attach({ store: createMemoryStore() })).toThrow(
      expect.objectContaining({
        code: "INVALID_OPTIONS",
        message: expect.stringContaining("another store"),
      }),
    );
    await registry.putProvider(profile);
    expect(await store.providers.get("lab")).toBeDefined();
  });

  it("keeps a store of its own, whatever store its hosts have", async () => {
    const own = createMemoryStore();
    const registry = hostless({ store: own });
    const first = createMemoryStore();
    registry.attach({ store: first });
    registry.attach({ store: createMemoryStore() });
    await registry.putProvider(profile);
    await registry.setCredential("lab", key);
    expect(await own.providers.get("lab")).toBeDefined();
    expect(await own.credentials.get("lab")).toBeDefined();
    expect(await first.providers.entries()).toEqual([]);
    expect(await first.credentials.entries()).toEqual([]);
  });

  it("asks the host whether an endpoint is reachable, unless it was told itself", async () => {
    const offline = createOpenAIEndpoint({ key });
    offline.mode = "offline";
    const hosted: string[] = [];
    const environment = {
      store: createMemoryStore(),
      canReach: (url: string) => {
        hosted.push(url);
        return false;
      },
    };
    const registry = hostless({ fetch: offline.fetch });
    registry.attach(environment);
    await registry.putProvider(profile);
    expect(await registry.testProvider("lab", undefined, signal)).toMatchObject(
      { ok: false, reason: "permission_required" },
    );
    expect(hosted).toEqual(["https://llm.test/v1/models"]);

    // The registry's own answer wins over the host's.
    hosted.length = 0;
    const told = hostless({ fetch: offline.fetch, canReach: () => true });
    told.attach(environment);
    expect(await told.testProvider("lab", undefined, signal)).toMatchObject({
      ok: false,
      reason: "unreachable",
    });
    expect(hosted).toEqual([]);
  });
});

describe("connection test", () => {
  it("passes against a working endpoint, with or without a model", async () => {
    const { registry, endpoint } = setup();
    await registry.putProvider({ ...profile, headers: { "x-team": "docs" } });
    await registry.setCredential("lab", key);

    // Without a model the endpoint lists its models, and the list is kept.
    expect(await registry.testProvider("lab", undefined, signal)).toEqual({
      ok: true,
      latencyMs: expect.any(Number),
    });
    expect(
      (await registry.listModels("lab", false, signal)).map((m) => m.id),
    ).toEqual(["small", "large"]);

    // With a model the test is a real completion of a few tokens, sent once.
    endpoint.requests.length = 0;
    expect(await registry.testProvider("lab", "small", signal)).toMatchObject({
      ok: true,
    });
    expect(endpoint.requests).toHaveLength(1);
    expect(endpoint.requests[0]).toMatchObject({
      method: "POST",
      url: "https://llm.test/v1/chat/completions",
      headers: { authorization: `Bearer ${key}`, "x-team": "docs" },
      body: { model: "small", stream: true },
    });
    const sent = endpoint.requests[0].body;
    expect(sent.max_completion_tokens ?? sent.max_tokens).toBe(16);
    await expect(
      registry.testProvider("lab", "ghost", signal),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    await expect(
      registry.testProvider("ghost", undefined, signal),
    ).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
  });

  it("says why an endpoint cannot be used", async () => {
    let permitted = true;
    const asked: string[] = [];
    const { registry, endpoint } = setup({
      canReach: (url) => {
        asked.push(url);
        return permitted;
      },
    });
    await registry.putProvider({
      ...profile,
      models: [...profile.models, { id: "retired" }],
    });
    // Every case is checked both ways: by listing models and by a completion.
    const both = async (expected: object) => {
      for (const model of [undefined, "small"]) {
        endpoint.requests.length = 0;
        expect(await registry.testProvider("lab", model, signal)).toMatchObject(
          { ok: false, ...expected },
        );
      }
    };

    // No key yet. The endpoint's message echoes what it was sent, never a stored key.
    await both({ reason: "unauthorized", status: 401 });
    await registry.setCredential("lab", "sk-wrong-key-00000");
    const rejected = await registry.testProvider("lab", "small", signal);
    expect(rejected).toMatchObject({ reason: "unauthorized", status: 401 });
    expect(JSON.stringify(rejected)).not.toContain("sk-wrong-key-00000");
    expect(JSON.stringify(rejected)).toContain("[key]");
    await registry.setCredential("lab", key);

    expect(await registry.testProvider("lab", "retired", signal)).toMatchObject(
      {
        ok: false,
        reason: "model_not_found",
        status: 404,
        detail: expect.stringContaining("retired"),
      },
    );

    endpoint.mode = "rate-limited";
    await both({ reason: "rate_limited", status: 429 });
    // A rate limit is reported at once, not retried.
    expect(endpoint.requests).toHaveLength(1);

    endpoint.mode = "not-an-api";
    await both({ reason: "bad_response", status: 200 });

    // The server is there but refuses this origin. Told apart by a request that needs no CORS approval.
    endpoint.mode = "cors";
    await both({
      reason: "blocked_by_cors",
      detail: expect.stringContaining("https://llm.test"),
    });
    expect(endpoint.requests.at(-1)).toMatchObject({ mode: "no-cors" });
    expect(endpoint.requests.at(-1)?.headers.authorization).toBeUndefined();

    endpoint.mode = "offline";
    await both({ reason: "unreachable" });

    // An extension without host permission is told so, whatever else is wrong.
    permitted = false;
    asked.length = 0;
    await both({
      reason: "permission_required",
      detail: expect.stringContaining("https://llm.test"),
    });
    expect(asked).toEqual([
      "https://llm.test/v1/models",
      "https://llm.test/v1/chat/completions",
    ]);
  });

  it("gives up on an endpoint that never answers", async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const { registry } = setup({ fetch: hanging, probeTimeoutMs: 30 });
    await registry.putProvider(profile);
    for (const model of [undefined, "small"])
      expect(await registry.testProvider("lab", model, signal)).toEqual({
        ok: false,
        reason: "unreachable",
        detail: "No answer from https://llm.test within 0.03 seconds",
      });
    // A host that shuts down ends the test instead of reporting on the endpoint.
    const closing = new AbortController();
    const slow = setup({ fetch: hanging }).registry;
    await slow.putProvider(profile);
    const pending = slow.testProvider("lab", undefined, closing.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    closing.abort();
    await expect(pending).rejects.toThrow();
    await expect(
      slow.testProvider("lab", undefined, closing.signal),
    ).rejects.toThrow();
  });
});

describe("other provider kinds", () => {
  it("speaks the Anthropic Messages API to an Anthropic-compatible endpoint", async () => {
    const requests: { url: string; headers: Record<string, string> }[] = [];
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const anthropic: typeof fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push({
        url,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      });
      if (url.includes("/v1/models"))
        return Response.json({
          ...anthropicListing,
          data: [
            { id: "claude-test", display_name: "Claude Test" },
            ...anthropicListing.data,
          ],
        });
      return new Response(
        event("message_start", {
          message: {
            id: "msg_fixture",
            type: "message",
            role: "assistant",
            model: "claude-test",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 4, output_tokens: 1 },
          },
        }) +
          event("content_block_start", {
            index: 0,
            content_block: { type: "text", text: "" },
          }) +
          event("content_block_delta", {
            index: 0,
            delta: { type: "text_delta", text: "Hello" },
          }) +
          event("content_block_stop", { index: 0 }) +
          event("message_delta", {
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 2 },
          }) +
          event("message_stop", {}),
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const registry = createProviderRegistry({
      store: createMemoryStore(),
      kinds: [anthropicCompatible],
      fetch: anthropic,
    });
    await registry.putProvider({
      id: "claude",
      name: "Claude",
      kind: "anthropic-compatible",
      baseUrl: "https://claude.test",
      models: [],
    });
    await registry.setCredential("claude", key);
    expect(
      await registry.testProvider("claude", undefined, signal),
    ).toMatchObject({ ok: true });
    // What Anthropic's listing states about a model is read, and the rest is the default.
    expect(await registry.listModels("claude", false, signal)).toMatchObject([
      { id: "claude-test", name: "Claude Test", input: ["text"] },
      {
        id: "claude-fixture-5",
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        input: ["text", "image"],
        reasoning: true,
      },
      {
        id: "claude-fixture-text",
        contextWindow: 200_000,
        maxTokens: 4_096,
        input: ["text"],
        reasoning: false,
      },
      {
        id: "claude-fixture-unknown",
        contextWindow: 128_000,
        maxTokens: 4_096,
        input: ["text"],
        reasoning: false,
      },
    ]);
    expect(
      await registry.testProvider("claude", "claude-test", signal),
    ).toMatchObject({ ok: true });
    expect(requests.map((r) => r.url)).toEqual([
      "https://claude.test/v1/models?limit=1000",
      expect.stringMatching(/^https:\/\/claude\.test\/v1\/messages(\?|$)/),
    ]);
    for (const sent of requests)
      expect(sent.headers).toMatchObject({
        "x-api-key": key,
        "anthropic-dangerous-direct-browser-access": "true",
      });
  });

  it("enables a built-in provider with its own catalog", async () => {
    const faux = createFauxCore({ api: "builtin-test", provider: "acme" });
    faux.setResponses([fauxAssistantMessage("Hello")]);
    const seen: (string | undefined)[] = [];
    const acme = () =>
      createProvider({
        id: "acme",
        name: "Acme",
        models: [faux.getModel()],
        api: {
          stream: faux.stream,
          streamSimple(model, context, options) {
            seen.push(options?.apiKey);
            return faux.streamSimple(model, context, options);
          },
        },
        auth: {
          apiKey: {
            name: "Acme API key",
            // Like pi-ai's own providers: configured only once a key is stored.
            async resolve({ credential }) {
              return credential?.key
                ? { auth: { apiKey: credential.key } }
                : undefined;
            },
          },
        },
      });
    const registry = createProviderRegistry({
      store: createMemoryStore(),
      builtins: [acme],
    });
    expect(
      await registry.putProvider({
        id: "acme",
        name: "Acme",
        kind: "builtin",
        builtin: "acme",
        // A built-in provider brings its own address and models, so these are dropped.
        baseUrl: "https://ignored.test",
        models: [{ id: "ignored" }],
      }),
    ).toEqual({
      id: "acme",
      name: "Acme",
      kind: "builtin",
      builtin: "acme",
      models: [],
      credential: { configured: false },
    });
    const [model] = await registry.listModels("acme", false, signal);
    expect(model.id).toBe(faux.getModel().id);
    // Without a key the provider is not configured, and the test says so.
    expect(
      await registry.testProvider("acme", undefined, signal),
    ).toMatchObject({
      ok: false,
      reason: "bad_response",
      detail: expect.stringContaining("not configured"),
    });
    await registry.setCredential("acme", key);
    expect(
      await registry.testProvider("acme", undefined, signal),
    ).toMatchObject({
      ok: true,
    });
    expect(seen).toEqual([key]);
  });
});
