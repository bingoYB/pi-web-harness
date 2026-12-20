// Runs the harness against a real model: the one named by environment
// variables. Everything else in the repository uses a demo model or a mock
// endpoint, so this is the only check that a real provider's streams, tool
// calls, errors and limits are understood. Run `pnpm build:packages` first.
//
//   AI_ENDPOINT=https://api.example.com/v1 AI_MODEL=some-model AI_KEY=... \
//     pnpm test:live
//
//   AI_ENDPOINT  The base URL, the one that ends before `/chat/completions`
//                (OpenAI-compatible), `/responses` (OpenAI Responses) or
//                `/v1/messages` (Anthropic-compatible). For Azure OpenAI, the
//                resource's endpoint.
//   AI_MODEL     The model id the endpoint knows. For Azure, a deployment name.
//   AI_KEY       The API key. Leave it unset for an endpoint that needs none.
//   AI_KIND      `openai-compatible` (default), `anthropic-compatible`,
//                `openai-responses` or `azure-openai`.
//   AI_IMAGES    `0` to skip the image checks for a model that reads only text.
//   AI_REASONING `0` to skip the reasoning checks for a model that does not
//                reason. Otherwise the model is also added as one that does.
//
// The model is added three times. The main profile says what it reads and
// that it does not reason, so most checks do not depend on the endpoint's
// model list. A second says it reasons. A third sets only an output cap, so
// what the model reads and whether it reasons come from the endpoint's list.
// The checks on the third skip where the list says nothing.
//
// Without AI_ENDPOINT and AI_MODEL it prints that it skipped and exits 0. It
// is not part of `pnpm check` or CI: it needs a key and it costs tokens, about
// 37 small model requests. It runs in Node, against the built packages, with
// IndexedDB from fake-indexeddb, the way the unit tests run the host.
//
// `--browser` also opens the web example's tools page in Chrome, from the
// Vite dev server, with a temporary profile: one chat run and one page tool
// call that is allowed. It shows whether the endpoint answers a browser, that
// is, whether it allows CORS. Set CHROMIUM_PATH to choose the browser.
//
// The key reaches the harness only through `credential.set`, in the browser
// too. As a guard, everything this process prints has the key's value
// replaced with `***`. Nothing takes a screenshot.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = process.env;
const config = {
  endpoint: env.AI_ENDPOINT?.trim() ?? "",
  model: env.AI_MODEL?.trim() ?? "",
  key: env.AI_KEY ?? "",
  kind: env.AI_KIND?.trim() || "openai-compatible",
  images: env.AI_IMAGES !== "0",
  reasoning: env.AI_REASONING !== "0",
  browser: process.argv.includes("--browser"),
};

const missing = ["AI_ENDPOINT", "AI_MODEL"].filter(
  (name) => !env[name]?.trim(),
);
if (missing.length) {
  console.log(
    `live-model: skipped. Set ${missing.join(" and ")} (and AI_KEY if the endpoint needs one) to run it.`,
  );
  process.exit(0);
}

// --- Keep the key out of everything printed --------------------------------

const secrets = [config.key, config.key.trim()].filter((s) => s.length >= 4);
const mask = (text) => {
  let out = String(text);
  for (const secret of secrets) out = out.split(secret).join("***");
  return out;
};
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) =>
    write(
      typeof chunk === "string" || Buffer.isBuffer(chunk)
        ? mask(chunk.toString())
        : chunk,
      ...rest,
    );
}

const KINDS = {
  "openai-compatible": ["openai-compatible", "openAICompatible"],
  "anthropic-compatible": ["anthropic-compatible", "anthropicCompatible"],
  "openai-responses": ["openai-responses", "openAIResponses"],
  "azure-openai": ["azure-openai", "azureOpenAI"],
};
if (!Object.hasOwn(KINDS, config.kind)) {
  console.error(
    `live-model: AI_KIND must be one of ${Object.keys(KINDS).join(", ")}, not "${config.kind}".`,
  );
  process.exit(1);
}

// --- Load the built packages ------------------------------------------------

// A workspace package's own manifest points at its TypeScript sources. Node
// is sent to `dist`, through the exports a release publishes.
function builtEntry(specifier) {
  const [, name, ...rest] = specifier.split("/");
  const dir = join(root, "packages", name);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = rest.length ? `./${rest.join("/")}` : ".";
  const target = manifest.publishConfig?.exports?.[subpath];
  const file = typeof target === "string" ? target : target?.import;
  if (!file) throw new Error(`${specifier} is not an export of ${name}`);
  return join(dir, file);
}
for (const name of ["runtime-host", "model-pi-ai", "persistence", "client"]) {
  if (!existsSync(builtEntry(`@pi-web-harness/${name}`))) {
    console.error("live-model: run `pnpm build:packages` first.");
    process.exit(1);
  }
}
registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("@pi-web-harness/"))
      return next(specifier, context);
    return {
      url: pathToFileURL(builtEntry(specifier)).href,
      shortCircuit: true,
    };
  },
});

await import("fake-indexeddb/auto");
const { createRuntimeHost, defineTask } = await import(
  "@pi-web-harness/runtime-host"
);
const { createProviderRegistry } = await import("@pi-web-harness/model-pi-ai");
const [kindEntry, kindExport] = KINDS[config.kind];
const endpointKind = (await import(`@pi-web-harness/model-pi-ai/${kindEntry}`))[
  kindExport
];
const { createIndexedDBStore } = await import("@pi-web-harness/persistence");
const { createClient } = await import("@pi-web-harness/client");

// --- Count what reaches the provider ---------------------------------------

/** Model requests and the tokens the provider reported for them. */
const meter = { requests: 0, input: 0, output: 0, total: 0, unreported: 0 };
const reading = new Set();
/** The output cap the last model request asked for, as the provider reads it. */
let lastCap;
/**
 * The reasoning fields of the last model request, by name. These are the
 * names pi-ai 1.8.0 writes for a level: `reasoning_effort` and `reasoning` for
 * OpenAI-compatible endpoints, `reasoning` for the Responses API, `thinking`
 * for Anthropic-compatible ones, and the rest for the hosts that pi
 * recognizes by their address.
 */
let lastReasoning = {};
const REASONING_FIELDS = [
  "reasoning_effort",
  "reasoning",
  "thinking",
  "enable_thinking",
  "thinking_budget",
];

/** Find the usage in a response body: an SSE stream or one JSON document. */
function usageOf(body) {
  const documents = body.includes("data:")
    ? body
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
    : [body];
  let input = 0;
  let output = 0;
  let found = false;
  for (const document of documents) {
    let parsed;
    try {
      parsed = JSON.parse(document);
    } catch {
      continue;
    }
    // Chat Completions and Messages put it at the top or on the message, Responses on the response.
    const usage =
      parsed?.usage ?? parsed?.message?.usage ?? parsed?.response?.usage;
    if (!usage) continue;
    found = true;
    // OpenAI reports once, at the end. Anthropic reports input first and output last.
    if (usage.prompt_tokens !== undefined) {
      input = usage.prompt_tokens;
      output = usage.completion_tokens ?? 0;
    } else {
      input = Math.max(input, usage.input_tokens ?? 0);
      output = Math.max(output, usage.output_tokens ?? 0);
    }
  }
  return found ? { input, output } : undefined;
}

/** The registry's `fetch`: every request to the provider goes through it. */
async function metered(input, init) {
  const method =
    init?.method ?? (input instanceof Request ? input.method : "GET");
  const counted = method.toUpperCase() === "POST";
  if (counted) {
    meter.requests++;
    try {
      const body = JSON.parse(String(init?.body));
      lastCap =
        body.max_completion_tokens ?? body.max_tokens ?? body.max_output_tokens;
      lastReasoning = Object.fromEntries(
        REASONING_FIELDS.filter((name) => body[name] !== undefined).map(
          (name) => [name, body[name]],
        ),
      );
    } catch {
      lastCap = undefined;
      lastReasoning = {};
    }
  }
  const response = await fetch(input, init);
  if (counted && response.ok) {
    const read = response
      .clone()
      .text()
      .then((body) => {
        const usage = usageOf(body);
        if (!usage) {
          meter.unreported++;
          return;
        }
        meter.input += usage.input;
        meter.output += usage.output;
        meter.total += usage.input + usage.output;
      })
      .catch(() => {
        // A cancelled stream ends without usage.
        meter.unreported++;
      })
      .finally(() => reading.delete(read));
    reading.add(read);
  }
  return response;
}

// --- The host under test ----------------------------------------------------

const PROVIDER = "live";
const WRONG_KEY_PROVIDER = "live-wrong-key";
/** The same endpoint and key, with the model marked as one that reasons. */
const REASONING_PROVIDER = "live-reasoning";
/** The same endpoint and key, with only a cap set: the rest is what the endpoint lists. */
const LISTED_PROVIDER = "live-listed";
/** Made up. It has nothing to do with the real key. */
const WRONG_KEY = "pi-web-live-test-made-up-key-0000";
const UNKNOWN_MODEL = "pi-web-live-test-no-such-model";
/**
 * Caps every reply of a run, so that nothing here can grow expensive. Some
 * gateways ignore a cap: the truncation check says so when one does.
 */
const RUN_MAX_TOKENS = 1024;
const model = { providerId: PROVIDER, modelId: config.model };

const traces = [];
const notes = new Map([["n-42", "Groceries for Saturday"]]);
let deleted = 0;
let looked = 0;
let waited = () => {};

const deleteNote = {
  name: "delete_note",
  label: "Delete note",
  description: "Delete one of the user's notes, by its id.",
  parameters: {
    type: "object",
    properties: { id: { type: "string", description: "The id, such as n-7" } },
    required: ["id"],
    additionalProperties: false,
  },
  policy: "ask",
  approval: (call) => ({
    title: "Delete note",
    target: notes.get(call.args?.id) ?? `No note has the id ${call.args?.id}`,
    description: "The note is removed for good.",
    destructive: true,
  }),
  async execute(_id, params) {
    deleted++;
    return {
      content: [{ type: "text", text: `Deleted note ${params.id}.` }],
      details: null,
    };
  },
};

const lookupOrder = {
  name: "lookup_order",
  label: "Look up order",
  description: "Look up where one of the user's orders is, by its number.",
  parameters: {
    type: "object",
    properties: { number: { type: "string", description: "The order number" } },
    required: ["number"],
    additionalProperties: false,
  },
  policy: "ask",
  approval: {
    title: "Look up order",
    description: "Reads the order from the shop's records.",
  },
  async execute(_id, params) {
    looked++;
    return {
      content: [
        {
          type: "text",
          text: `Order ${params.number}: shipped on 14 December by Albatross Express, tracking code AX-7781.`,
        },
      ],
      details: null,
    };
  },
};

const waitAMoment = {
  name: "wait_a_moment",
  label: "Wait",
  description: "Waits for three seconds. Call it when the user asks you to.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    waited();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return {
      content: [{ type: "text", text: "Done waiting." }],
      details: null,
    };
  },
};

const contactSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The person's full name" },
    email: { type: "string", description: "The email address" },
  },
  required: ["name", "email"],
  additionalProperties: false,
};
const contactPrompt = (text) => ({
  prompt: `Find the person and their email address in this text:\n\n${text}`,
  maxTokens: 300,
});
const extractContact = defineTask({
  name: "extract_contact",
  outputSchema: contactSchema,
  prepare: contactPrompt,
});
const extractContactText = defineTask({
  name: "extract_contact_text",
  outputSchema: contactSchema,
  outputMode: "text",
  prepare: contactPrompt,
});
/** What is wrong with a reply that should be three tags, or undefined. */
const wrongTags = (reply) => {
  const tags = reply
    .trim()
    .split(/\s*,\s*/)
    .filter(Boolean);
  if (tags.length !== 3) return `Give exactly three tags, not ${tags.length}.`;
  const bad = tags.find((tag) => !/^#[a-z0-9-]+$/.test(tag));
  if (bad)
    return `"${bad}" is not a tag. Each tag starts with # and has only lower-case letters, digits and hyphens, like #web.`;
  return undefined;
};
// The small-model style: one plain-text field per request, a cap on the
// reply, and a check of the reply: by the caller, who asks once more with the
// reason, or by the task, which the host retries.
const bookmarkField = defineTask({
  name: "bookmark_field",
  prepare: ({ ask, maxTokens, rejected, model, thinkingLevel, check }) => ({
    systemPrompt:
      "You fill in one field of a bookmark. Reply with the value only: no quotes, no label, no explanation.",
    prompt: [
      "Bookmark: https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API",
      "Page text: IndexedDB is a low-level API for client-side storage of significant amounts of structured data, including files and blobs. It uses indexes to enable high-performance searches of this data.",
      ask,
      ...(rejected
        ? [`Your previous reply was rejected: ${rejected} Reply again.`]
        : []),
    ].join("\n\n"),
    maxTokens,
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(check
      ? {
          retries: 1,
          parse(reply) {
            const wrong = wrongTags(reply);
            if (wrong) throw new Error(wrong);
            return reply.trim();
          },
        }
      : {}),
  }),
});

/** Keeps its providers and the sealed key in the store of the host it is given to. */
function registry() {
  return createProviderRegistry({
    kinds: [endpointKind],
    fetch: metered,
    probeTimeoutMs: 45_000,
  });
}

function host(database, options = {}) {
  const store = createIndexedDBStore(database);
  const created = createRuntimeHost({
    store,
    models: registry(),
    tools: [deleteNote, lookupOrder, waitAMoment],
    tasks: [extractContact, extractContactText, bookmarkField],
    onTrace: (event) => traces.push(event),
    ...options,
  });
  return { host: created, client: createClient(created) };
}

/** Add the provider and its key, the way a settings page does. */
async function configure(client, extraModels = []) {
  await client.providers.put({
    id: PROVIDER,
    name: "Live endpoint",
    kind: config.kind,
    baseUrl: config.endpoint,
    models: [
      {
        id: config.model,
        maxTokens: RUN_MAX_TOKENS,
        // Said here, these win over what the endpoint's list says.
        input: config.images ? ["text", "image"] : ["text"],
        reasoning: false,
      },
      ...extraModels,
    ],
  });
  if (config.key) await client.providers.setCredential(PROVIDER, config.key);
}

// --- Helpers ----------------------------------------------------------------

const textOf = (message) =>
  (message?.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
const lastAssistant = (session) =>
  session.messages.filter((message) => message.role === "assistant").at(-1);
const short = (text, limit = 80) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

/** Follow one session: its latest state, its events, and waits on both. */
function watch(client, sessionId) {
  let latest;
  const events = [];
  const waiters = new Set();
  const off = client.sessions.subscribe(
    sessionId,
    ({ session, event }) => {
      latest = session;
      events.push(event);
      for (const waiter of [...waiters])
        if (waiter.test(session)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(session);
        }
    },
    (error) => {
      for (const waiter of waiters) waiter.reject(error);
    },
  );
  return {
    events,
    off,
    get session() {
      return latest;
    },
    until(test, what, ms = 120_000) {
      if (latest && test(latest)) return Promise.resolve(latest);
      return new Promise((resolve, reject) => {
        const waiter = { test, resolve, reject };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`Timed out waiting for ${what}`));
        }, ms);
        waiters.add(waiter);
      });
    },
    ended(runId) {
      return this.until(
        (s) => s.run?.id === runId && s.run.status !== "running",
        "the run to end",
      );
    },
    approval() {
      return this.until(
        (s) => (s.run?.approvals?.length ?? 0) > 0,
        "an approval prompt",
      ).then((s) => s.run.approvals[0]);
    },
  };
}

class Skip extends Error {}
const skip = (reason) => {
  throw new Skip(reason);
};

const results = [];
function print(status, name, detail) {
  results.push({ status, name, detail });
  console.log(`${status.padEnd(4)}  ${name}${detail ? ` — ${detail}` : ""}`);
}
/** Run one scenario. It returns a note for a pass, or throws. */
async function scenario(name, run) {
  const before = meter.requests;
  const cost = () => {
    const made = meter.requests - before;
    return made ? ` (${made} request${made === 1 ? "" : "s"})` : "";
  };
  try {
    const note = await run();
    print("PASS", name, `${note ?? ""}${cost()}`.trim());
  } catch (error) {
    if (error instanceof Skip) print("SKIP", name, error.message);
    else
      print(
        "FAIL",
        name,
        `${error instanceof Error ? error.message : String(error)}${cost()}`,
      );
  }
}

/**
 * A PNG of one color. Where left and right are told apart, some models
 * answer differently each time for the same request: one color is a question
 * they answer reliably, and enough to show that the image arrived.
 */
function solidPng([red, green, blue], size = 128) {
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([red, green, blue], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Text a fair number of tokens long, for the compaction check. */
const filler = (words) =>
  Array.from(
    { length: words },
    (_, i) =>
      [
        "harbor",
        "lantern",
        "meadow",
        "copper",
        "violet",
        "granite",
        "orchard",
        "thistle",
      ][i % 8],
  ).join(" ");

// --- Scenarios --------------------------------------------------------------

const run = `${Date.now()}`;
const main = host(`pi-web-live-${run}`);
const { client } = main;

console.log(
  `live-model: ${config.kind}, model ${config.model}, key ${config.key ? "set" : "not set"}`,
);
await configure(main.client, [{ id: UNKNOWN_MODEL }]);

await scenario("connection test without a model id", async () => {
  const result = await client.providers.test(PROVIDER);
  assert.ok(result.ok, `not ok: ${result.reason}: ${result.detail}`);
  return `${result.latencyMs} ms, the endpoint listed its models`;
});

await scenario("connection test with the model id", async () => {
  const result = await client.providers.test(PROVIDER, config.model);
  assert.ok(result.ok, `not ok: ${result.reason}: ${result.detail}`);
  return `${result.latencyMs} ms`;
});

await scenario("model.list", async () => {
  const list = await client.models.list({
    providerId: PROVIDER,
    refresh: true,
  });
  const found = list.find((one) => one.id === config.model);
  assert.ok(found, `${config.model} is not in a list of ${list.length}`);
  await client.models.setDefault(model);
  assert.deepEqual(await client.models.getDefault(), model);
  return `${list.length} models; ${config.model}: window ${found.contextWindow}, max output ${found.maxTokens}, input ${found.input.join("+")}`;
});

/** Messages that had thinking streamed into them, in any session. */
const thinking = new Set();
const countThinking = (client) =>
  client.subscribe((event) => {
    if (event.kind === "message.delta" && event.type === "thinking")
      thinking.add(event.messageId);
  });
countThinking(client);

await scenario("streamed chat run", async () => {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input:
      "In three short sentences, explain what IndexedDB is to a web developer.",
  });
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(
    session.run.status,
    "completed",
    JSON.stringify(session.run.error),
  );
  const answer = lastAssistant(session);
  const deltas = watching.events.filter(
    (event) =>
      event.kind === "message.delta" &&
      event.type === "text" &&
      event.messageId === answer.id,
  );
  assert.ok(deltas.length >= 2, `${deltas.length} text deltas`);
  // The host sends at most one delta per 35 ms and the whole message when it
  // is complete, so the last few characters may arrive only in that update.
  // The Responses API ends its stream right after the last text, so there they
  // usually do.
  const streamed = deltas.map((event) => event.text).join("");
  assert.ok(
    textOf(answer).startsWith(streamed),
    "the deltas are not the start of the stored text",
  );
  const completed = watching.events.findLast(
    (event) =>
      event.kind === "message.updated" && event.message.id === answer.id,
  );
  assert.equal(
    completed && textOf(completed.message),
    textOf(answer),
    "no update carried the whole answer",
  );
  assert.ok(session.run.usage?.totalTokens > 0, "the run has no usage");
  assert.ok(answer.usage?.totalTokens > 0, "the message has no usage");
  assert.deepEqual(session.run.model, model);
  // Another host on the same database reads what this one stored.
  const reader = host(`pi-web-live-${run}`);
  const stored = await reader.client.sessions.get(id);
  await reader.host.dispose();
  assert.equal(textOf(lastAssistant(stored)), textOf(answer));
  const rest = textOf(answer).length - streamed.length;
  return `${deltas.length} deltas, ${textOf(answer).length} chars${rest ? ` (the last ${rest} with the completed message)` : ""}, ${session.run.usage.totalTokens} tokens`;
});

await scenario("host tool that asks: deny", async () => {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input:
      "Delete my note n-42 with the delete_note tool. If you cannot, say so in one sentence.",
  });
  const approval = await watching.approval();
  assert.equal(approval.tool, "delete_note");
  assert.equal(approval.title, "Delete note");
  assert.equal(approval.target, "Groceries for Saturday");
  assert.equal(approval.description, "The note is removed for good.");
  assert.equal(approval.destructive, true);
  await client.approvals.resolve(approval.id, "deny");
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(
    session.run.status,
    "completed",
    JSON.stringify(session.run.error),
  );
  assert.equal(deleted, 0, "the tool ran");
  const result = session.messages
    .flatMap((message) => message.parts)
    .find((part) => part.type === "tool-result");
  assert.ok(result?.isError, "no refused tool result");
  const answer = textOf(lastAssistant(session));
  assert.ok(answer.length > 0, "no answer after the refusal");
  return `prompt: "${approval.title}" on "${approval.target}"; answer: "${short(answer)}"`;
});

await scenario("host tool that asks: allow", async () => {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input:
      "Where is my order 5531? Use the lookup_order tool and tell me the tracking code.",
  });
  const approval = await watching.approval();
  assert.equal(approval.tool, "lookup_order");
  assert.equal(approval.title, "Look up order");
  await client.approvals.resolve(approval.id, "allow");
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(
    session.run.status,
    "completed",
    JSON.stringify(session.run.error),
  );
  assert.equal(looked, 1, `the tool ran ${looked} times`);
  const answer = textOf(lastAssistant(session));
  assert.ok(answer.includes("AX-7781"), `answer: "${short(answer)}"`);
  return `answer: "${short(answer)}"`;
});

await scenario("client-provided tool", async () => {
  let calls = 0;
  const stop = client.tools.provide([
    {
      name: "read_selection",
      description:
        "Returns the text the user has selected on the page they have open.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute() {
        calls++;
        return "Selected text: The meeting moved to Thursday at 15:30, in room Cobalt.";
      },
    },
  ]);
  await stop.ready;
  try {
    const { id } = await client.sessions.create();
    const watching = watch(client, id);
    const { id: runId } = await client.runs.start({
      sessionId: id,
      input:
        "Read my selection with the read_selection tool and tell me which room the meeting is in.",
    });
    // A tool that a client provides asks first, unless the host says otherwise.
    const approval = await watching.approval();
    assert.equal(approval.tool, "read_selection");
    await client.approvals.resolve(approval.id, "allow");
    const session = await watching.ended(runId);
    watching.off();
    assert.equal(
      session.run.status,
      "completed",
      JSON.stringify(session.run.error),
    );
    assert.equal(calls, 1, `the tool ran ${calls} times`);
    const answer = textOf(lastAssistant(session));
    assert.ok(/cobalt/i.test(answer), `answer: "${short(answer)}"`);
    return `answer: "${short(answer)}"`;
  } finally {
    stop();
  }
});

const contactText =
  "Thanks for the call. For the invoice, write to Dana Wu at dana.wu@example.org before Friday.";
const checkContact = (output) => {
  assert.match(output.name, /dana/i);
  assert.equal(output.email.toLowerCase(), "dana.wu@example.org");
};

await scenario('task with outputSchema, "tool" mode', async () => {
  const result = await client.tasks.run(extractContact, contactText);
  checkContact(result.output);
  return `${JSON.stringify(result.output)}, ${result.requests} request(s), ${result.usage.totalTokens} tokens`;
});

await scenario('task with outputSchema, "text" mode', async () => {
  const result = await client.tasks.run(extractContactText, contactText);
  checkContact(result.output);
  return `${JSON.stringify(result.output)}, ${result.usage.totalTokens} tokens`;
});

await scenario("plain-text task with a small maxTokens", async () => {
  const result = await client.tasks.run(bookmarkField, {
    ask: "Write a title for this bookmark, at most eight words.",
    maxTokens: 40,
  });
  const title = String(result.output).trim();
  assert.ok(title.length > 0, "empty reply");
  assert.equal(result.truncated, false, "cut at the cap");
  assert.ok(title.split(/\s+/).length <= 12, `too long: "${title}"`);
  return `"${title}", ${result.usage.output} output tokens`;
});

await scenario("plain-text task cut at maxTokens is truncated", async () => {
  const result = await client.tasks.run(bookmarkField, {
    ask: "Write a description of this page of at least 150 words.",
    maxTokens: 16,
  });
  if (!result.truncated && lastCap === 16 && result.usage.output > 16)
    skip(
      `the request asked for at most 16 tokens, and the endpoint ignored it: ${result.usage.output} output tokens, stop reason not "length"`,
    );
  assert.equal(lastCap, 16, `the request asked for at most ${lastCap} tokens`);
  assert.equal(
    result.truncated,
    true,
    `not truncated after ${result.usage.output} output tokens`,
  );
  return `${result.usage.output} output tokens, "${short(result.output, 50)}"`;
});

await scenario("caller-side retry with the validation reason", async () => {
  // The first request does not say what the check wants, so the first reply
  // fails it, the way a small model's reply often does.
  const valid = wrongTags;
  const ask = "Give three tags for this bookmark, separated by commas.";
  const first = await client.tasks.run(bookmarkField, { ask, maxTokens: 40 });
  const reason = valid(String(first.output));
  if (!reason)
    skip(`the first reply already passed the check: "${first.output}"`);
  const second = await client.tasks.run(bookmarkField, {
    ask,
    maxTokens: 40,
    rejected: reason,
  });
  const again = valid(String(second.output));
  assert.equal(again, undefined, `the retry failed too: ${again}`);
  return `"${short(first.output, 40)}" → "${second.output}"`;
});

await scenario("retry in the host with the task's own check", async () => {
  // The same request, with the check in the task: the host tells the model
  // what was wrong, in the same conversation, and checks the reply again.
  const result = await client.tasks.run(bookmarkField, {
    ask: "Give three tags for this bookmark, separated by commas.",
    maxTokens: 40,
    check: true,
  });
  assert.equal(wrongTags(String(result.output)), undefined);
  if (result.requests === 1)
    skip(`the first reply already passed the check: "${result.output}"`);
  assert.equal(result.requests, 2);
  return `"${result.output}" after ${result.requests} requests, ${result.usage.totalTokens} tokens`;
});

await scenario("cancel while the answer streams", async () => {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input:
      "Write a numbered list of 40 facts about the ocean, one short sentence each.",
  });
  const streaming = await watching.until(
    (s) => textOf(lastAssistant(s)).length >= 80,
    "some of the answer",
  );
  assert.equal(streaming.run.status, "running", "it ended before the cancel");
  await client.runs.cancel(runId);
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(session.run.status, "cancelled");
  assert.equal(session.run.error, undefined);
  const partial = textOf(lastAssistant(await client.sessions.get(id)));
  assert.ok(partial.length >= 80, `${partial.length} chars kept`);
  return `${partial.length} chars of the answer kept`;
});

await scenario("input during a run (steering)", async () => {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const started = new Promise((resolve) => {
    waited = resolve;
  });
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input:
      "Call the wait_a_moment tool once. After it, tell me one fun fact about octopuses.",
  });
  await Promise.race([
    started,
    watching
      .ended(runId)
      .then(() => assert.fail("the run ended without calling the tool")),
  ]);
  const steered = await client.runs.start({
    sessionId: id,
    input:
      "Change of plan: when the tool is done, reply with only the word BANANA.",
  });
  assert.equal(steered.id, runId, "the input started a run of its own");
  const session = await watching.ended(runId);
  watching.off();
  waited = () => {};
  assert.equal(
    session.run.status,
    "completed",
    JSON.stringify(session.run.error),
  );
  const users = session.messages.filter((message) => message.role === "user");
  assert.equal(users.length, 2, "the steering input is not in the transcript");
  const answer = textOf(lastAssistant(session));
  assert.ok(/banana/i.test(answer), `the model did not follow it: "${answer}"`);
  const requests = traces.filter(
    (event) => event.type === "model.request" && event.runId === runId,
  ).length;
  return `one run, ${requests} model requests, answer: "${short(answer)}"`;
});

await scenario("compaction with a small context window", async () => {
  // Window 1000, of which 200 are kept for the answer: 800 may be sent, by
  // the host's estimate of four characters a token. The first input (about
  // 560) fits. The second (about 300) does not fit with it, so the first
  // exchange is summarized. The third fits with the summary.
  const small = host(`pi-web-live-compaction-${run}`, {
    tools: [],
    compaction: {
      contextWindow: 1000,
      reserveTokens: 200,
      keepRecentTokens: 200,
    },
  });
  try {
    await configure(small.client);
    await small.client.models.setDefault(model);
    countThinking(small.client);
    const { id } = await small.client.sessions.create();
    const watching = watch(small.client, id);
    const say = async (input) => {
      const { id: runId } = await small.client.runs.start({
        sessionId: id,
        input,
      });
      const session = await watching.ended(runId);
      assert.equal(
        session.run.status,
        "completed",
        JSON.stringify(session.run.error),
      );
      return session;
    };
    await say(
      `Remember this: the code word is PELICAN. Reply with OK and nothing else.\n\n${filler(285)}`,
    );
    const second = await say(
      `More notes follow.\n\n${filler(150)}\n\nReply with OK and nothing else.`,
    );
    const marks = second.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "compaction");
    assert.equal(marks.length, 1, `${marks.length} compaction marks`);
    assert.ok(marks[0].summary.length > 0, "the summary is empty");
    const stored = await small.client.sessions.get(id);
    assert.ok(
      stored.messages.some((message) =>
        message.parts.some(
          (part) =>
            part.type === "compaction" && part.summary === marks[0].summary,
        ),
      ),
      "the summary is not stored",
    );
    const third = await say("What is the code word? Reply with the word only.");
    watching.off();
    const answer = textOf(lastAssistant(third));
    assert.ok(answer.length > 0, "no answer after the summary");
    const recalled = /pelican/i.test(answer)
      ? "it recalled the code word"
      : `it did not recall the code word: "${short(answer)}"`;
    return `estimate ${marks[0].tokens} tokens, summary "${short(marks[0].summary, 90)}"; ${recalled}`;
  } finally {
    await small.host.dispose();
  }
});

await scenario("error: wrong key", async () => {
  await client.providers.put({
    id: WRONG_KEY_PROVIDER,
    name: "Live endpoint, wrong key",
    kind: config.kind,
    baseUrl: config.endpoint,
    models: [{ id: config.model, maxTokens: RUN_MAX_TOKENS }],
  });
  await client.providers.setCredential(WRONG_KEY_PROVIDER, WRONG_KEY);
  const noKey = (text, where) => {
    assert.ok(!text.includes(WRONG_KEY), `${where} contains the wrong key`);
    for (const secret of secrets)
      assert.ok(!text.includes(secret), `${where} contains the real key`);
  };
  const test = await client.providers.test(WRONG_KEY_PROVIDER, config.model);
  if (test.ok) {
    await client.providers.delete(WRONG_KEY_PROVIDER);
    skip("the endpoint accepted a made-up key, so it does not check keys");
  }
  noKey(JSON.stringify(test), "the test result");
  assert.equal(test.reason, "unauthorized", `reason ${test.reason}`);
  const wrong = { providerId: WRONG_KEY_PROVIDER, modelId: config.model };
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input: "Hello",
    model: wrong,
  });
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(session.run.status, "failed");
  assert.equal(session.run.error?.code, "PROVIDER_ERROR");
  noKey(JSON.stringify(session), "the session");
  const task = await client.tasks
    .run(bookmarkField, { ask: "A title.", maxTokens: 20, model: wrong })
    .then(
      () => assert.fail("the task did not fail"),
      (error) => error,
    );
  assert.equal(task.code, "TASK_FAILED");
  noKey(task.message, "the task error");
  await client.providers.delete(WRONG_KEY_PROVIDER);
  return `test: ${test.reason} (HTTP ${test.status}); run: ${session.run.error.code} "${short(session.run.error.message, 60)}"; task: ${task.code}`;
});

await scenario("error: wrong model id", async () => {
  // A model the user never added is refused before anything is sent.
  const { id } = await client.sessions.create();
  const unlisted = await client.runs
    .start({
      sessionId: id,
      input: "Hello",
      model: { providerId: PROVIDER, modelId: "pi-web-live-test-not-added" },
    })
    .then(
      () => undefined,
      (error) => error,
    );
  assert.equal(unlisted?.code, "MODEL_NOT_FOUND", `got ${unlisted?.code}`);
  // A model the user added and the endpoint does not have.
  const test = await client.providers.test(PROVIDER, UNKNOWN_MODEL);
  assert.equal(test.ok, false, "the endpoint accepted an unknown model");
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input: "Hello",
    model: { providerId: PROVIDER, modelId: UNKNOWN_MODEL },
  });
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(session.run.status, "failed");
  assert.equal(session.run.error?.code, "PROVIDER_ERROR");
  const shown = JSON.stringify([test, session]);
  for (const secret of secrets)
    assert.ok(!shown.includes(secret), "the error contains the key");
  assert.equal(
    test.reason,
    "model_not_found",
    `test reason ${test.reason} (HTTP ${test.status}): ${test.detail}`,
  );
  return `not added: ${unlisted.code}; test: ${test.reason} (HTTP ${test.status}); run: ${session.run.error.code} "${short(session.run.error.message, 60)}"`;
});

/**
 * A run with a green image, asked for its color. It skips when the endpoint
 * refuses the image, and returns the session and the answer.
 */
async function askColor(target) {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input: "What color fills this image? Answer with one word.",
    images: [
      {
        mediaType: "image/png",
        data: solidPng([30, 160, 60]).toString("base64"),
        name: "green.png",
      },
    ],
    ...(target ? { model: target } : {}),
  });
  const session = await watching.ended(runId);
  watching.off();
  if (session.run.status === "failed")
    skip(`the endpoint refused the image: ${session.run.error?.message}`);
  assert.equal(session.run.status, "completed");
  const answer = textOf(lastAssistant(session));
  assert.ok(/green/i.test(answer), `answer: "${short(answer)}"`);
  return { id, session, answer };
}

await scenario("image input", async () => {
  if (!config.images) skip("AI_IMAGES=0");
  const { id, session, answer } = await askColor();
  const image = session.messages[0].parts.find((part) => part.type === "image");
  assert.ok(image, "the transcript does not name the image");
  const stored = await client.attachments.get(id, image.attachmentId);
  assert.equal(stored.mediaType, "image/png");
  return `answer: "${short(answer)}"`;
});

// --- Reasoning --------------------------------------------------------------

const reasoningModel = {
  providerId: REASONING_PROVIDER,
  modelId: config.model,
};
/** Runs that asked for reasoning, and how many of them streamed what they thought. */
const reasoned = { asked: 0, streamed: 0 };
const fields = (sent) =>
  Object.entries(sent)
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
    .join(", ");

/** One run, and the reasoning fields of its last model request. */
async function reasonRun(input, options) {
  const { id } = await client.sessions.create();
  const watching = watch(client, id);
  const { id: runId } = await client.runs.start({
    sessionId: id,
    input,
    ...options,
  });
  const session = await watching.ended(runId);
  watching.off();
  assert.equal(
    session.run.status,
    "completed",
    JSON.stringify(session.run.error),
  );
  const answer = lastAssistant(session);
  return {
    sent: lastReasoning,
    answer: textOf(answer),
    thought: answer.parts.some((part) => part.type === "thinking"),
  };
}

if (config.reasoning) {
  await client.providers.put({
    id: REASONING_PROVIDER,
    name: "Live endpoint, reasoning",
    kind: config.kind,
    baseUrl: config.endpoint,
    models: [
      { id: config.model, maxTokens: RUN_MAX_TOKENS * 2, reasoning: true },
    ],
  });
  if (config.key)
    await client.providers.setCredential(REASONING_PROVIDER, config.key);
}

await scenario("thinking level on a run", async () => {
  if (!config.reasoning) skip("AI_REASONING=0");
  const question = "What is 17 × 23? Reply with the number only.";
  // No level: the request must be what it was before levels existed.
  const none = await reasonRun(question, { model: reasoningModel });
  assert.deepEqual(none.sent, {}, `sent without a level: ${fields(none.sent)}`);
  const low = await reasonRun(question, {
    model: reasoningModel,
    thinkingLevel: "low",
  });
  assert.ok(
    Object.keys(low.sent).length > 0,
    "the request with a level had no reasoning field",
  );
  assert.ok(/391/.test(low.answer), `answer: "${short(low.answer)}"`);
  reasoned.asked++;
  if (low.thought) reasoned.streamed++;
  return `no level: no field; "low": ${fields(low.sent)}; answer "${short(low.answer, 20)}"${low.thought ? ", thinking streamed" : ", no thinking streamed"}`;
});

await scenario("thinking level on a task", async () => {
  if (!config.reasoning) skip("AI_REASONING=0");
  // A task's result and events carry only the answer, so whether the model
  // thought cannot be seen here: only that it was asked to.
  const result = await client.tasks.run(bookmarkField, {
    ask: "A title of at most eight words.",
    maxTokens: RUN_MAX_TOKENS,
    model: reasoningModel,
    thinkingLevel: "low",
  });
  const sent = lastReasoning;
  assert.ok(
    Object.keys(sent).length > 0,
    "the task's request had no reasoning field",
  );
  assert.ok(String(result.output).trim().length > 0, "the task had no answer");
  return `${fields(sent)}; "${short(result.output, 50)}"`;
});

await scenario("thinking level on a model that does not reason", async () => {
  if (!config.reasoning) skip("AI_REASONING=0");
  // The main provider's profile says `reasoning: false`, whatever the
  // endpoint lists, so a level must not reach the endpoint, and asking for one
  // is no error.
  const run = await reasonRun("Say OK.", { model, thinkingLevel: "medium" });
  assert.deepEqual(run.sent, {}, `sent: ${fields(run.sent)}`);
  return `no reasoning field sent; answer "${short(run.answer, 20)}"`;
});

// --- What the endpoint's model list says ----------------------------------

const listedModel = { providerId: LISTED_PROVIDER, modelId: config.model };
/** The model as the registry sees it from the third profile and the list. */
let listed;

await scenario("a model as the endpoint's list describes it", async () => {
  await client.providers.put({
    id: LISTED_PROVIDER,
    name: "Live endpoint, as listed",
    kind: config.kind,
    baseUrl: config.endpoint,
    models: [{ id: config.model, maxTokens: RUN_MAX_TOKENS }],
  });
  if (config.key)
    await client.providers.setCredential(LISTED_PROVIDER, config.key);
  const list = await client.models.list({
    providerId: LISTED_PROVIDER,
    refresh: true,
  });
  listed = list.find((one) => one.id === config.model);
  assert.ok(listed, "the profile's model is missing from the list");
  assert.equal(listed.maxTokens, RUN_MAX_TOKENS, "the profile's cap wins");
  const images = list.filter((one) => one.input.includes("image")).length;
  const reasons = list.filter((one) => one.reasoning).length;
  return `the model: input ${listed.input.join("+")}, reasoning ${listed.reasoning}, window ${listed.contextWindow}; of ${list.length} models, ${images} read images and ${reasons} reason`;
});

await scenario(
  "image input to a model the list says reads images",
  async () => {
    if (!config.images) skip("AI_IMAGES=0");
    if (!listed?.input.includes("image"))
      skip("the endpoint's list does not say that the model reads images");
    const { answer } = await askColor(listedModel);
    return `nothing marked by hand; answer: "${short(answer)}"`;
  },
);

await scenario("thinking level on a model the list says reasons", async () => {
  if (!config.reasoning) skip("AI_REASONING=0");
  if (!listed?.reasoning)
    skip("the endpoint's list does not say that the model reasons");
  const run = await reasonRun("What is 12 × 12? Reply with the number only.", {
    model: listedModel,
    thinkingLevel: "low",
  });
  assert.ok(
    Object.keys(run.sent).length > 0,
    "the request with a level had no reasoning field",
  );
  assert.ok(/144/.test(run.answer), `answer: "${short(run.answer)}"`);
  reasoned.asked++;
  if (run.thought) reasoned.streamed++;
  return `nothing marked by hand; "low": ${fields(run.sent)}; answer "${short(run.answer, 20)}"`;
});

await scenario("thinking parts", async () => {
  if (!thinking.size)
    skip(
      reasoned.asked
        ? `no reply had a thinking part, though ${reasoned.asked} asked for reasoning: the endpoint streamed none`
        : "no run had a thinking part: none asked for reasoning, and the endpoint streamed none",
    );
  const asked = reasoned.asked
    ? `; ${reasoned.streamed} of the ${reasoned.asked} that asked for reasoning`
    : "";
  return `${thinking.size} replies had thinking streamed apart from their text${asked}`;
});

await scenario("onTrace events, without content", async () => {
  const types = new Set(traces.map((event) => event.type));
  for (const type of ["run", "model.request", "tool", "compaction", "task"])
    assert.ok(types.has(type), `no "${type}" event`);
  const allowed = {
    run: "sessionId runId status startedAt endedAt model usage error resumes",
    "model.request": "sessionId runId startedAt endedAt model usage stopReason",
    tool: "sessionId runId toolCallId tool startedAt endedAt status",
    compaction: "sessionId runId startedAt endedAt tokens summarized",
    task: "taskId task status startedAt endedAt usage error",
  };
  for (const event of traces) {
    const known = new Set(["type", ...allowed[event.type].split(" ")]);
    const extra = Object.keys(event).filter((key) => !known.has(key));
    assert.deepEqual(extra, [], `a ${event.type} event has ${extra}`);
  }
  // Words that were only ever said, never named.
  const said = JSON.stringify(traces);
  for (const word of [
    "PELICAN",
    "BANANA",
    "AX-7781",
    "Cobalt",
    "n-42",
    "Groceries",
    "dana.wu",
    "octopus",
    "IndexedDB",
  ])
    assert.ok(!said.includes(word), `a trace event contains "${word}"`);
  for (const secret of [...secrets, WRONG_KEY])
    assert.ok(!said.includes(secret), "a trace event contains a key");
  const summarized = traces.filter(
    (event) => event.type === "compaction" && event.summarized,
  ).length;
  return `${traces.length} events (${[...types].join(", ")}), ${summarized} summarized compaction(s)`;
});

// --- In a browser, on request ----------------------------------------------

function findChromium() {
  if (env.CHROMIUM_PATH) return env.CHROMIUM_PATH;
  return [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].find((path) => existsSync(path));
}

/** Send `text` in a new session of the page's chat, allow every tool call it asks about, and wait for the end. */
async function chatInPage(page, text) {
  const status = page.getByTestId("run-status");
  await page.getByTestId("chat-new").click();
  await page
    .locator('[data-testid="run-status"][data-status="idle"]')
    .waitFor({ state: "attached" });
  const before = (await status.getAttribute("data-run")) ?? "";
  await page.getByTestId("prompt").fill(text);
  await page.getByTestId("send").click();
  const allowed = [];
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    const run = await status.getAttribute("data-run");
    const state = await status.getAttribute("data-status");
    if (run && run !== before && !["idle", "running"].includes(state))
      return {
        status: state,
        allowed,
        reply:
          (await page
            .locator('[data-role="assistant"]')
            .last()
            .textContent()) ?? "",
      };
    const question = page.locator('[data-testid="approval"]');
    if (await question.count()) {
      const button = question.first().getByTestId("approval-allow");
      // The buttons work a moment after the question appears.
      await page.waitForFunction(
        (element) => !element.disabled,
        await button.elementHandle(),
      );
      allowed.push(await question.first().getAttribute("data-tool"));
      await button.click();
      await question.first().waitFor({ state: "detached" });
      continue;
    }
    await page.waitForTimeout(250);
  }
  throw new Error("Timed out waiting for the run to end");
}

async function inBrowser() {
  const names = [
    "browser: connection test in the page",
    "browser: chat run in the web example",
    "browser: page tool call, allowed",
  ];
  const executablePath = findChromium();
  if (!executablePath) {
    for (const name of names)
      print("SKIP", name, "no Chromium found: set CHROMIUM_PATH");
    return;
  }
  const { createServer } = await import("vite");
  const { chromium } = await import("playwright-core");
  const example = join(root, "examples/web");
  const cwd = process.cwd();
  // Vite finds the pages to scan for dependencies from the working directory.
  process.chdir(example);
  const server = await createServer({
    root: example,
    configFile: join(example, "vite.config.ts"),
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 5188, strictPort: false },
  });
  const profile = await mkdtemp(join(tmpdir(), "pi-web-live-"));
  let context;
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0].replace(/\/$/, "");
    context = await chromium.launchPersistentContext(profile, {
      executablePath,
      headless: true,
    });
    const page = await context.newPage();
    const origin = new URL(config.endpoint).origin;
    // What the page sends the provider is counted with the rest.
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().startsWith(origin))
        meter.requests++;
    });
    page.on("response", (response) => {
      const request = response.request();
      if (request.method() !== "POST" || !request.url().startsWith(origin))
        return;
      const read = response
        .text()
        .then((body) => {
          const usage = usageOf(body);
          if (!usage) throw new Error("no usage");
          meter.input += usage.input;
          meter.output += usage.output;
          meter.total += usage.input + usage.output;
        })
        .catch(() => {
          meter.unreported++;
        })
        .finally(() => reading.delete(read));
      reading.add(read);
    });
    await page.goto(`${base}/tools.html`);
    await page
      .locator('[data-testid="chat-launcher"], [data-testid="chat-window"]')
      .first()
      .waitFor({ state: "attached", timeout: 60_000 });

    let reachable = false;
    await scenario(names[0], async () => {
      // The page's own client is out of reach. A second harness of the same
      // page and database is not: what it stores, the page's host reads. The
      // key goes in through its `credential.set`, never through the form.
      const result = await page.evaluate(
        async ({ profile, key, model }) => {
          const { startHarness } = await import("/src/harness.ts");
          const { client } = await startHarness(() => "", {
            database: "tools",
          });
          await client.providers.put(profile);
          if (key) await client.providers.setCredential(profile.id, key);
          const listing = await client.providers.test(profile.id);
          const completion = await client.providers.test(profile.id, model);
          if (completion.ok)
            await client.models.setDefault({
              providerId: profile.id,
              modelId: model,
            });
          return { listing, completion };
        },
        {
          profile: {
            id: PROVIDER,
            name: "Live endpoint",
            kind: config.kind,
            baseUrl: config.endpoint,
            models: [{ id: config.model, maxTokens: RUN_MAX_TOKENS }],
          },
          key: config.key,
          model: config.model,
        },
      );
      const { listing, completion } = result;
      if (!completion.ok && completion.reason === "blocked_by_cors")
        skip(`the endpoint refuses browsers: ${completion.detail}`);
      assert.ok(
        completion.ok,
        `${completion.reason} (HTTP ${completion.status}): ${completion.detail}`,
      );
      reachable = true;
      return `listing: ${listing.ok ? "ok" : listing.reason}; completion: ok in ${completion.latencyMs} ms, so the endpoint allows CORS`;
    });

    const launcher = page.getByTestId("chat-launcher");
    if (
      (await launcher.count()) &&
      (await launcher.getAttribute("aria-expanded")) !== "true"
    )
      await launcher.click();
    await page.getByTestId("prompt").waitFor({ state: "attached" });

    await scenario(names[1], async () => {
      if (!reachable) skip("the page cannot reach the endpoint");
      const run = await chatInPage(
        page,
        "Reply with one short sentence: what is two plus two? Do not use any tools.",
      );
      assert.equal(run.status, "completed");
      assert.ok(/four|4/i.test(run.reply), `reply: "${short(run.reply)}"`);
      return `reply: "${short(run.reply)}"`;
    });

    await scenario(names[2], async () => {
      if (!reachable) skip("the page cannot reach the endpoint");
      const run = await chatInPage(
        page,
        "Use the highlight_text tool to highlight the exact words Web Locks in the document. Do not read the document first.",
      );
      assert.equal(run.status, "completed");
      assert.ok(
        run.allowed.includes("highlight_text"),
        `asked about: ${run.allowed.join(", ") || "nothing"}`,
      );
      const marked = await page.locator("#document mark").allTextContents();
      assert.deepEqual(marked, ["Web Locks"]);
      return `allowed ${run.allowed.join(", ")}; the page marked "${marked[0]}"`;
    });
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
    await server.close();
    process.chdir(cwd);
  }
}

if (config.browser) await inBrowser();

// --- Totals -----------------------------------------------------------------

await main.host.dispose();
await Promise.race([
  Promise.allSettled([...reading]),
  new Promise((resolve) => setTimeout(resolve, 5000)),
]);
const reported = { input: 0, output: 0, total: 0 };
for (const event of traces)
  if ((event.type === "run" || event.type === "task") && event.usage) {
    reported.input += event.usage.input;
    reported.output += event.usage.output;
    reported.total += event.usage.totalTokens;
  }
const count = (status) => results.filter((r) => r.status === status).length;
console.log(
  `\n${count("PASS")} passed, ${count("FAIL")} failed, ${count("SKIP")} skipped`,
);
console.log(
  `${meter.requests} model requests; tokens the provider reported: ${meter.input} in, ${meter.output} out, ${meter.total} total${meter.unreported ? ` (${meter.unreported} replies without usage)` : ""}`,
);
console.log(
  `Usage the harness recorded for runs and tasks: ${reported.input} in, ${reported.output} out, ${reported.total} total`,
);
process.exit(count("FAIL") ? 1 : 0);
