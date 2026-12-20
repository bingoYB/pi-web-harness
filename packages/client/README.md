# @pi-web-harness/client

The SDK that application code calls. It wraps any `ClientTransport` in a typed
API, validates what the host returns, and keeps a session's state up to date
from the events the host sends.

It is framework-free and contains no agent runtime, so it is safe to bundle into
a UI.

```ts
import { createClient } from "@pi-web-harness/client";

const client = createClient(transport);

const session = await client.sessions.create();
const off = client.sessions.subscribe(session.id, ({ session, event }) => {
  console.log(event.kind, session.messages, session.run);
});
const run = await client.runs.start({ sessionId: session.id, input: "Hello" });
await client.runs.cancel(run.id);
off();
```

## Input, images and going on

```ts
// While a run is going, more input joins it. The id is that of the run.
await client.runs.start({ sessionId, input: "Also check the footnotes" });
await client.runs.start({ sessionId, input: "…", whenBusy: "follow-up" }); // once it would end
await client.runs.start({ sessionId, input: "…", whenBusy: "reject" }); // SESSION_BUSY instead

// Ask a model that reasons to do so in this run. Omit it for the host's default.
await client.runs.start({ sessionId, input: "…", thinkingLevel: "medium" });

// Images go with an input, as base64. The model has to read images.
await client.runs.start({
  sessionId,
  input: "What does this chart show?",
  images: [{ mediaType: "image/png", data, name: "chart.png" }],
});
// A message names its images. The content is read when it is drawn.
const { mediaType, data } = await client.attachments.get(
  sessionId,
  attachmentId,
);

// After an interrupted run. A tool call with the status "unknown" needs a decision.
await client.runs.resume({ sessionId, decisions: { [toolCallId]: "fail" } });
```

Joining a run works at the host that owns it. With one host per tab, as
`createWebHarness` has, another tab still gets `SESSION_BUSY`.

## Approvals and tools

A run that waits for the user before a tool call says so in `session.run`:

```ts
for (const approval of session.run?.approvals ?? []) {
  // approval.tool, approval.args: model output, show them as text.
  // title, target, description: the host's words, which may quote the model.
  // remember: false means the host will not allow the tool for the session.
  await client.approvals.resolve(approval.id, "allow", { remember: "session" });
}
```

A client can lend the host tools that run where the client is, for as long as
it is connected:

```ts
const stop = client.tools.provide([
  {
    name: "read_selection",
    description: "Read the text the user has selected.",
    parameters: { type: "object", properties: {} },
    execute: (args, { signal }) => getSelection()?.toString() ?? "",
  },
]);
await stop.ready; // rejects if the host refused them, for example for the name of one of its own tools
stop();
```

`execute` returns the text the model reads, and throws to report a failure.
Its `args` are what the model wrote: check them before acting on them. The host
asks the user before it runs a provided tool, unless its policy says otherwise.
Two clients may provide a tool of the same name, as two tabs of one application
do. A run uses the tool of the client that started it.

## Following a session

The host reports each change as a small event: a message added, text appended,
a tool call changing state. `sessions.subscribe` applies them for you. The
listener gets the session after every change, starting with the whole session,
together with the event that caused the change.

- A message is a list of `parts`: `text`, `thinking`, `tool-call` and
  `tool-result`. A tool call's `args` are model output. Show them as text.
- Messages that did not change are the same objects from one call to the next,
  so a list keyed by `message.id` re-renders only what changed.
- When an event is missed, the client loads the session again and carries on,
  and reports it with a `snapshot` event. The session it reports is always a
  state the host had. A host never sends a `snapshot`: the client makes it.
- `event.kind === "session.deleted"` says that the session is gone.

`applyEvent(session, event)` is the reducer behind it, for code that keeps its
own state.

`client.subscribe(listener)` delivers every event of the host as it arrives:
changes to any session, the progress of tasks, and `providers.changed`, which
says that providers, keys or the default model are no longer what you last
read. A list of sessions and a settings page are built on it.

```ts
const off = client.subscribe((event) => {
  if (event.kind === "providers.changed") reloadModelPicker();
});
```

```ts
const { sessions, nextCursor } = await client.sessions.list({ limit: 20 });
const older = await client.sessions.list({ limit: 20, cursor: nextCursor });
await client.sessions.rename(session.id, "Trip notes");
await client.sessions.delete(session.id); // SESSION_BUSY while a run is active
```

`sessions.list` returns summaries without messages, the session used last
first.

You rarely call `createClient` yourself. `@pi-web-harness/adapter-web` and
`@pi-web-harness/adapter-webextension` return a ready client. Its type is
`HarnessClient`, for code of your own that takes a client.

A transport that can lose its host and reach it again, such as the extension's,
says so through `onReconnect`. The client then restores itself: it loads each
session it follows again and reports it as a `snapshot` event, to that
session's listeners and to those of `client.subscribe`, and announces the tools
it provides again. It sends no other command again, so a request in flight at
the loss rejects with `DISCONNECTED`. `connectWire` from `@pi-web-harness/protocol` is
such a transport for a channel of your own.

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

// Show the reply while it is written, and the tools while they run.
await client.tasks.run(analyzeBookmark, input, {
  onProgress(step) {
    if (step.type === "text") append(step.text);
    else showTool(step.tool);
  },
});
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

`client.hello()` returns the protocol versions and capabilities of the host,
and on a host with a provider registry the kinds of provider a user may add.
`client.storage.usage()` reports what the browser says about the origin's
storage, and `client.storage.persist()` asks the browser to keep the data. Call
the second from a user action: some browsers show a prompt.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
