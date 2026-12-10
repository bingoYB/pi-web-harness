# @pi-web/client

The SDK that application code calls. It wraps any `ClientTransport` in a typed
API, validates what the host returns, and delivers session snapshots in order.

It is framework-free and contains no agent runtime, so it is safe to bundle into
a UI.

```ts
import { createClient } from "@pi-web/client";

const client = createClient(transport);

const session = await client.sessions.create();
const off = client.sessions.subscribe(session.id, ({ snapshot }) => {
  console.log(snapshot.messages, snapshot.run);
});
const run = await client.runs.start({ sessionId: session.id, input: "Hello" });
await client.runs.cancel(run.id);
off();
```

You rarely call `createClient` yourself. `@pi-web/adapter-web` and
`@pi-web/adapter-webextension` return a ready client.

Tasks are single-purpose model calls that the host defines. Call one by name,
or pass its definition to get typed input and output:

```ts
const { output } = await client.tasks.run(analyzeBookmark, { url, text });
const sameByName = await client.tasks.run("analyzeBookmark", { url, text });

const controller = new AbortController();
const analyze = client.tasks.bind(analyzeBookmark);
const pending = analyze({ url, text }, { signal: controller.signal });
controller.abort(); // `pending` rejects with code TASK_CANCELLED

await client.tasks.list(); // names, descriptions and schemas
```

On a host with a provider registry, the client also manages what the user
configured. A key can be written and cleared, never read:

```ts
await client.providers.put({
  id: "gateway",
  name: "Gateway",
  kind: "openai-compatible",
  baseUrl: "https://llm.example.com/v1",
  models: [],
});
await client.providers.setCredential("gateway", apiKey);

const test = await client.providers.test("gateway"); // lists the endpoint's models
if (!test.ok) console.log(test.reason, test.detail);

const models = await client.models.list();
await client.models.setDefault({
  providerId: "gateway",
  modelId: models[0].id,
});
await client.runs.start({
  sessionId: session.id,
  input: "Hello",
  model: { providerId: "gateway", modelId: models[0].id },
});
```

On a host that runs one fixed model, `models.list()` is empty and the
`providers` calls reject with `PROVIDERS_UNAVAILABLE`.

`runs.start` accepts a `requestId`. Reuse it when you retry a call whose outcome
you do not know, and the host returns the run that the first attempt created.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
