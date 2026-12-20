import { createClient } from "@pi-web-harness/client";
import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type {
  Command,
  ProviderProfile,
  Session,
} from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createOpenAIEndpoint } from "../../../test/fixtures/openai-endpoint.js";
import {
  createRuntimeHost,
  defineTask,
  type HostTool,
  type ProviderRegistry,
} from "./index.js";

const key = "sk-fixture-51b7e02c94aa";
const profile: ProviderProfile = {
  id: "lab",
  name: "Lab gateway",
  kind: "openai-compatible",
  baseUrl: "https://llm.test/v1",
  models: [{ id: "small" }],
};
const small = { providerId: "lab", modelId: "small" };
const readDocument: HostTool = {
  name: "read_document",
  label: "Read",
  description: "Read the document",
  parameters: { type: "object", properties: {} },
  async execute() {
    return { content: [{ type: "text", text: "Lab notes" }], details: null };
  },
};
const echo = defineTask<{ model?: typeof small }>({
  name: "echo",
  prepare: ({ model }) => ({ prompt: "Say hello", model }),
});

function setup(fallback = true) {
  const endpoint = createOpenAIEndpoint({ key });
  const store = createMemoryStore();
  // The registry is checked against the host's interface here, where both are
  // in reach. It keeps its data in the host's store.
  const models: ProviderRegistry = createProviderRegistry({
    kinds: [openAICompatible],
    fetch: endpoint.fetch,
    ...(fallback ? { fallback: createDemoModel() } : {}),
  });
  const host = createRuntimeHost({
    store,
    models,
    tools: [readDocument],
    tasks: [echo],
  });
  return { endpoint, store, host, client: createClient(host) };
}

async function finished(client: ReturnType<typeof createClient>, id: string) {
  return new Promise<Session>((resolve, reject) => {
    const off = client.sessions.subscribe(
      id,
      ({ session }) => {
        if (session.run && session.run.status !== "running") {
          off();
          resolve(session);
        }
      },
      reject,
    );
  });
}

describe("providers through the protocol", () => {
  it("adds a provider, tests it, and completes a run that uses a tool on the chosen model", async () => {
    const { client, endpoint } = setup();
    expect(await client.providers.list()).toEqual([]);
    expect(await client.models.list()).toEqual([]);
    expect(await client.models.getDefault()).toBeNull();

    expect(await client.providers.put(profile)).toMatchObject({
      id: "lab",
      credential: { configured: false },
    });
    expect(await client.providers.test("lab")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    await client.providers.setCredential("lab", key);
    expect(await client.providers.test("lab")).toMatchObject({ ok: true });
    expect(await client.providers.test("lab", "small")).toMatchObject({
      ok: true,
    });
    expect((await client.models.list()).map((m) => m.id)).toEqual([
      "small",
      "large",
    ]);
    expect(
      (await client.models.list({ providerId: "lab", refresh: true })).length,
    ).toBe(2);

    const session = await client.sessions.create();
    endpoint.requests.length = 0;
    await client.runs.start({
      sessionId: session.id,
      input: "Read it",
      model: small,
    });
    const done = await finished(client, session.id);
    expect(done.run).toMatchObject({
      status: "completed",
      tools: [{ name: "read_document", status: "completed" }],
    });
    expect(done.model).toEqual(small);
    const answer = done.messages.at(-1)?.parts[0];
    expect(answer).toMatchObject({ type: "text" });
    expect(JSON.stringify(answer)).toContain("Lab notes");
    // The usage the endpoint reported, summed over the run's two requests.
    expect(done.run?.usage).toMatchObject({ input: 14, output: 6 });
    expect(done.run?.model).toEqual(small);
    // Two requests to the user's endpoint, with the user's key: the tool call, then the answer.
    expect(endpoint.requests).toHaveLength(2);
    for (const request of endpoint.requests)
      expect(request).toMatchObject({
        url: "https://llm.test/v1/chat/completions",
        headers: { authorization: `Bearer ${key}` },
        body: { model: "small" },
      });

    // Without a model the run uses the host's default: the fallback until the user chooses one.
    endpoint.requests.length = 0;
    await client.runs.start({ sessionId: session.id, input: "Again" });
    const local = await finished(client, session.id);
    expect(local.run?.status).toBe("completed");
    expect(local.model).toBeUndefined();
    expect(endpoint.requests).toHaveLength(0);

    await client.models.setDefault({ providerId: "lab", modelId: "large" });
    expect(await client.models.getDefault()).toEqual({
      providerId: "lab",
      modelId: "large",
    });
    await client.runs.start({ sessionId: session.id, input: "Once more" });
    expect((await finished(client, session.id)).model).toEqual({
      providerId: "lab",
      modelId: "large",
    });
    expect(endpoint.requests.at(-1)?.body.model).toBe("large");
  });

  it("returns the stored key through no command and no event", async () => {
    const { client, host, store } = setup();
    const events: unknown[] = [];
    host.subscribe((event) => events.push(event));
    await client.providers.put(profile);
    await client.providers.setCredential("lab", key);
    const session = await client.sessions.create();
    await client.runs.start({
      sessionId: session.id,
      input: "Hi",
      model: small,
    });
    await finished(client, session.id);

    // Every command that reads, plus the answers of the ones that write.
    const commands: Command[] = [
      { v: 2, type: "provider.list" },
      { v: 2, type: "provider.put", provider: profile },
      { v: 2, type: "provider.test", providerId: "lab" },
      { v: 2, type: "provider.test", providerId: "lab", modelId: "small" },
      { v: 2, type: "credential.set", providerId: "lab", apiKey: key },
      { v: 2, type: "model.list" },
      { v: 2, type: "model.list", providerId: "lab", refresh: true },
      { v: 2, type: "model.setDefault", model: small },
      { v: 2, type: "model.default" },
      { v: 2, type: "session.list" },
      { v: 2, type: "session.get", sessionId: session.id },
      { v: 2, type: "task.list" },
      { v: 2, type: "task.run", id: "t1", name: "echo", input: {} },
      { v: 2, type: "memory.search", scope: "s", query: "", tags: [] },
    ];
    const answers = [];
    for (const command of commands) answers.push(await host.request(command));
    expect(JSON.stringify(answers)).toContain("Lab gateway");
    expect(JSON.stringify(answers)).not.toContain(key);
    expect(JSON.stringify(events)).not.toContain(key);
    // The only place the key exists is the sealed record.
    expect(JSON.stringify(await store.providers.entries())).not.toContain(key);
    expect(JSON.stringify(await store.list())).not.toContain(key);
  });

  it("gives a registry without a store of its own the host's", async () => {
    // `setup` hands the store to the host alone.
    const { client, store } = setup();
    await client.providers.put(profile);
    await client.providers.setCredential("lab", key);
    await client.models.setDefault(small);
    expect(await store.providers.get("lab")).toMatchObject({ id: "lab" });
    expect(await store.settings.get("model.default")).toEqual(small);
    const sealed = (await store.credentials.get("lab")) as {
      type: string;
      data: ArrayBuffer;
    };
    expect(sealed.type).toBe("api_key");
    expect(new TextDecoder().decode(sealed.data)).not.toContain(key);
  });

  it("reports the kinds of provider its registry lets a user add", async () => {
    const { client } = setup();
    expect(await client.hello()).toMatchObject({
      capabilities: expect.arrayContaining(["providers"]),
      providerKinds: ["openai-compatible"],
    });
    const hello = { v: 2, type: "hello" } as const;
    // A fixed model, and a resolver that is no registry, offer nothing to add.
    const fixed = createRuntimeHost(createDemoModel());
    expect(await fixed.request(hello)).not.toHaveProperty("providerKinds");
    const resolver = createRuntimeHost({
      models: { resolve: async () => createDemoModel() },
    });
    expect(await resolver.request(hello)).not.toHaveProperty("providerKinds");
    // A registry that does not list its kinds leaves the client to its default.
    const { providerKinds: _, ...silent } = createProviderRegistry();
    const quiet = createRuntimeHost({ models: silent });
    expect(await quiet.request(hello)).not.toHaveProperty("providerKinds");
  });

  it("refuses a registry that another host with another store already has", () => {
    const models = createProviderRegistry({ kinds: [openAICompatible] });
    const store = createMemoryStore();
    createRuntimeHost({ store, models });
    // A second host on the same store shares the same data.
    expect(() => createRuntimeHost({ store, models })).not.toThrow();
    expect(() =>
      createRuntimeHost({ store: createMemoryStore(), models }),
    ).toThrow(expect.objectContaining({ code: "INVALID_OPTIONS" }));
    // A registry with a store of its own may serve hosts with other stores.
    const own = createProviderRegistry({ store: createMemoryStore() });
    createRuntimeHost({ models: own });
    expect(() => createRuntimeHost({ models: own })).not.toThrow();
  });

  it("hands its reach check to the registry's connection test", async () => {
    const endpoint = createOpenAIEndpoint({ key });
    endpoint.mode = "offline";
    const asked: string[] = [];
    const canReach = (url: string) => {
      asked.push(url);
      return false;
    };
    const client = createClient(
      createRuntimeHost({
        canReach,
        models: createProviderRegistry({
          kinds: [openAICompatible],
          fetch: endpoint.fetch,
        }),
      }),
    );
    await client.providers.put(profile);
    expect(await client.providers.test("lab")).toMatchObject({
      ok: false,
      reason: "permission_required",
      detail: expect.stringContaining("https://llm.test"),
    });
    expect(await client.providers.test("lab", "small")).toMatchObject({
      ok: false,
      reason: "permission_required",
    });
    expect(asked).toEqual([
      "https://llm.test/v1/models",
      "https://llm.test/v1/chat/completions",
    ]);

    // A registry that was given its own check keeps it.
    asked.length = 0;
    const own = createClient(
      createRuntimeHost({
        canReach,
        models: createProviderRegistry({
          kinds: [openAICompatible],
          fetch: endpoint.fetch,
          canReach: () => true,
        }),
      }),
    );
    await own.providers.put(profile);
    expect(await own.providers.test("lab")).toMatchObject({
      ok: false,
      reason: "unreachable",
    });
    expect(asked).toEqual([]);
  });

  it("tells every client when providers, keys or the default model change", async () => {
    const { client, host } = setup();
    const notices: string[] = [];
    // The raw stream is what a settings page in another tab listens to.
    const off = client.subscribe((event) => {
      if (!("sessionId" in event) && !("taskId" in event))
        notices.push(event.kind);
    });
    const changes = async (work: () => Promise<unknown>) => {
      notices.length = 0;
      await work();
      return notices.length;
    };
    expect(await changes(() => client.providers.put(profile))).toBe(1);
    expect(
      await changes(() => client.providers.setCredential("lab", key)),
    ).toBe(1);
    // A test may learn the endpoint's models, which changes what a picker offers.
    expect(await changes(() => client.providers.test("lab"))).toBe(1);
    expect(await changes(() => client.models.setDefault(small))).toBe(1);
    expect(await changes(() => client.providers.clearCredential("lab"))).toBe(
      1,
    );
    expect(await changes(() => client.providers.delete("lab"))).toBe(1);
    expect(notices).toEqual(["providers.changed"]);
    // Reading changes nothing.
    expect(
      await changes(async () => {
        await client.providers.list();
        await client.models.list();
        await client.models.getDefault();
        await host.request({ v: 2, type: "hello" });
      }),
    ).toBe(0);
    // A change that was refused is not announced.
    expect(
      await changes(() =>
        client.providers.setCredential("missing", key).catch(() => undefined),
      ),
    ).toBe(0);
    off();
  });

  it("rejects a run on an unknown model before recording anything", async () => {
    const { client } = setup(false);
    const session = await client.sessions.create();
    // No provider, no default and no fallback: there is nothing to run on.
    await expect(
      client.runs.start({ sessionId: session.id, input: "Hi" }),
    ).rejects.toMatchObject({ code: "MODEL_REQUIRED" });
    await client.providers.put(profile);
    await expect(
      client.runs.start({
        sessionId: session.id,
        input: "Hi",
        model: { providerId: "lab", modelId: "ghost" },
      }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    await expect(
      client.runs.start({
        sessionId: session.id,
        input: "Hi",
        model: { providerId: "ghost", modelId: "small" },
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    expect(await client.sessions.get(session.id)).toMatchObject({
      sequence: 0,
      messages: [],
      run: null,
    });

    // A retried request keeps its run even when its model has since been removed.
    await client.providers.setCredential("lab", key);
    const request = {
      sessionId: session.id,
      input: "Hi",
      requestId: "r1",
      model: small,
    };
    const { id } = await client.runs.start(request);
    await finished(client, session.id);
    await client.providers.delete("lab");
    expect(await client.runs.start(request)).toEqual({ id });
    expect(await client.providers.list()).toEqual([]);
  });

  it("reports a failed provider as a failed run, with the provider's reason", async () => {
    const { client } = setup();
    await client.providers.put(profile);
    await client.providers.setCredential("lab", "sk-wrong-key-00000");
    const session = await client.sessions.create();
    await client.runs.start({
      sessionId: session.id,
      input: "Hi",
      model: small,
    });
    const failed = await finished(client, session.id);
    expect(failed.run).toMatchObject({
      status: "failed",
      error: {
        code: "PROVIDER_ERROR",
        message: expect.stringContaining("401"),
      },
    });
    // The fixture echoes the key it was sent, as a careless gateway might. It stops at the host.
    expect(failed.run?.error?.message).toContain(
      "Incorrect API key provided: [key]",
    );
    await expect(
      client.tasks.run(echo, { model: small }),
    ).rejects.toMatchObject({
      code: "TASK_FAILED",
      message: expect.stringContaining("Incorrect API key provided: [key]"),
    });
    expect(JSON.stringify(await client.sessions.get(session.id))).not.toContain(
      "sk-wrong-key-00000",
    );
  });

  it("runs a task on the default model or on the model it names", async () => {
    const { client, endpoint } = setup(false);
    await expect(client.tasks.run(echo, {})).rejects.toMatchObject({
      code: "MODEL_REQUIRED",
    });
    await client.providers.put(profile);
    await client.providers.setCredential("lab", key);
    expect((await client.tasks.run(echo, { model: small })).output).toBe(
      "Hello",
    );
    expect(endpoint.requests.at(-1)?.body.model).toBe("small");
    await expect(
      client.tasks.run(echo, {
        model: { providerId: "lab", modelId: "ghost" },
      }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    await client.providers.test("lab");
    await client.models.setDefault({ providerId: "lab", modelId: "large" });
    expect((await client.tasks.run(echo, {})).output).toBe("Hello");
    expect(endpoint.requests.at(-1)?.body.model).toBe("large");
  });
});

describe("hosts without a provider registry", () => {
  it("answers the model questions and refuses provider management", async () => {
    const client = createClient(createRuntimeHost(createDemoModel()));
    expect(await client.models.list()).toEqual([]);
    expect(await client.models.getDefault()).toBeNull();
    const unavailable = { code: "PROVIDERS_UNAVAILABLE" };
    await expect(client.providers.list()).rejects.toMatchObject(unavailable);
    await expect(client.providers.put(profile)).rejects.toMatchObject(
      unavailable,
    );
    await expect(
      client.providers.setCredential("lab", key),
    ).rejects.toMatchObject(unavailable);
    await expect(client.models.setDefault(small)).rejects.toMatchObject(
      unavailable,
    );
    const session = await client.sessions.create();
    await expect(
      client.runs.start({ sessionId: session.id, input: "Hi", model: small }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
  });

  it("needs exactly one source of models", () => {
    expect(() => createRuntimeHost({})).toThrow(/needs `models`/);
    expect(() => createRuntimeHost({ model: createDemoModel().model })).toThrow(
      /needs `models`/,
    );
    expect(() =>
      createRuntimeHost({
        ...createDemoModel(),
        models: createProviderRegistry(),
      }),
    ).toThrow(/not both/);
  });

  it("refuses malformed provider commands", async () => {
    const { host } = setup();
    const invalid = (command: object) =>
      expect(host.request(command as Command)).rejects.toMatchObject({
        code: "INVALID_COMMAND",
      });
    await invalid({
      v: 2,
      type: "provider.put",
      provider: { ...profile, id: "Bad Id" },
    });
    await invalid({
      v: 2,
      type: "provider.put",
      provider: { ...profile, kind: "Other kind" },
    });
    // A well-formed kind passes the check, and the registry refuses one it does not have.
    await expect(
      host.request({
        v: 2,
        type: "provider.put",
        provider: { ...profile, kind: "other" },
      } as unknown as Command),
    ).rejects.toMatchObject({ code: "INVALID_PROVIDER" });
    await invalid({
      v: 2,
      type: "provider.put",
      provider: { ...profile, headers: { "x-n": 1 } },
    });
    await invalid({
      v: 2,
      type: "provider.put",
      provider: { ...profile, models: [{ id: "m", maxTokens: 0 }] },
    });
    await invalid({
      v: 2,
      type: "credential.set",
      providerId: "lab",
      apiKey: "",
    });
    await invalid({
      v: 2,
      type: "model.setDefault",
      model: { providerId: "lab" },
    });
    await invalid({ v: 2, type: "model.setDefault" });
    await invalid({
      v: 2,
      type: "run.start",
      sessionId: "s",
      requestId: "r",
      input: "Hi",
      model: "small",
    });
  });
});
