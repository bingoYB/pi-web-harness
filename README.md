# Pi Web Harness

[![CI](https://github.com/bingoYB/pi-web-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/bingoYB/pi-web-harness/actions/workflows/ci.yml)

**English** · [简体中文](./README.zh-CN.md)

An agent harness that runs entirely in the browser. It embeds
[pi-agent-core](https://github.com/earendil-works/pi) in a web application or a
browser extension, Chrome's Manifest V3 or Firefox's V2 and V3, so the agent
loop, tools, sessions and storage all live on the user's device and the model
is called straight from there.

There is no agent backend to build. Users point the agent at their own model
endpoint with their own key.

![Pi Toolbox, the web example: the JSON formatter reports an error on line 3, and the assistant docked on the right has read the tool, shown as a completed read_tool call, and answered in Markdown with the line and a caret in a code block.](./docs/images/toolbox-assistant.en.webp)

> **Status: v1.0 is built and not released.** The runtime, both adapters, the
> chat app and the examples work and are covered by tests in Chrome, and in
> Firefox except for the extension's own pages. The
> packages are not published to npm yet. What stays the same from 1.0 on is in
> [docs/versioning.md](./docs/versioning.md). See
> [what works today](#what-works-today).

## Why

Most agent stacks assume a server: it holds the provider key, runs the loop and
streams results to a thin client. That is the wrong shape for a product that
wants to stay local, such as an extension that works on the page in front of the
user, or a web tool that should not see its users' conversations.

Pi Web Harness takes the other route:

- **The agent runs where the user is.** The loop, tool execution and session
  history stay in the tab or in the extension's service worker.
- **The user owns the model connection.** They choose the endpoint, the model
  and the key. Requests go from the browser to that endpoint and nowhere else.
- **One SDK for two targets.** A web app and an extension share the same client
  API, the same protocol and the same React components. Only the adapter differs.

## How it works

```mermaid
flowchart LR
  UI["Your UI<br/>(the chat app, or your own)"] --> Client["@pi-web-harness/client"]
  Client -->|transport| Host["@pi-web-harness/runtime-host"]
  Host --> Agent["pi-agent-core"]
  Host --> Store[("IndexedDB")]
  Agent --> Tools["Your tools"]
  Agent -->|"pi-ai, user's key"| Model["Model endpoint"]
```

A **runtime host** owns the agent loop. A **client** talks to it through a small
versioned protocol. The **adapter** decides where the host lives and what
carries the protocol:

| Target    | Host lives in              | Transport                                        | Lifetime                                                                                      |
| --------- | -------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Web app   | The page, one host per tab | In-process, plus `BroadcastChannel` between tabs | Sessions survive reloads. A run ends with its tab. Other tabs can watch and cancel it.        |
| Extension | The MV3 service worker     | `chrome.runtime` port, with automatic reconnect  | A run continues while the panel is closed, for as long as the browser keeps the worker alive. |

Every run is owned by exactly one host through a Web Lock. If that tab or worker
disappears, the next host to look at the session marks the run `interrupted`
instead of leaving it running forever, and never replays a tool call on its own.

The full design is in [docs/architecture.md](./docs/architecture.md).

## What works today

| Area                                                                                   | Today                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent loop with streaming and tool calls                                               | Yes                                                                                                                                                                                                                                                                 |
| Web adapter with multi-tab coordination                                                | Yes                                                                                                                                                                                                                                                                 |
| Extension adapter with reconnecting clients                                            | Yes: Chrome's service worker, Firefox's event page in Manifest V2 and V3                                                                                                                                                                                            |
| Sessions persisted in IndexedDB                                                        | Yes, listed by last use, renamed and deleted                                                                                                                                                                                                                        |
| Idempotent `run.start`, cancellation, interrupted-run recovery                         | Yes                                                                                                                                                                                                                                                                 |
| Explicit long-term memory (`put`, `search`, `delete`)                                  | Yes                                                                                                                                                                                                                                                                 |
| Tasks: single-purpose model calls with typed input and checked output                  | Yes                                                                                                                                                                                                                                                                 |
| Direct model access: providers the user adds, with keys sealed at rest                 | Yes, for OpenAI-compatible and Anthropic-compatible endpoints. Checked against a local fixture, and with a real key against one OpenAI-compatible endpoint by `pnpm test:live`. Hosted APIs were not called directly, and no Anthropic-compatible endpoint was run. |
| Connection test that says why an endpoint cannot be used                               | Yes: CORS, CSP, extension permission, key, model, rate limit                                                                                                                                                                                                        |
| Chat app to embed: sessions, Markdown, tool calls, settings                            | Yes, as a React component, a function call or a custom element, in English and Simplified Chinese                                                                                                                                                                   |
| Style isolation, strict CSP, keyboard use, accessibility check                         | Yes, each with a browser test                                                                                                                                                                                                                                       |
| Structured messages (thinking, tool arguments, images, usage)                          | Yes: thinking, tool calls with arguments, tool results, usage, and images the user attaches.                                                                                                                                                                        |
| Incremental events, with resynchronization after a missed one                          | Yes                                                                                                                                                                                                                                                                 |
| Model history kept when a run fails or is cancelled                                    | Yes, up to the last finished message                                                                                                                                                                                                                                |
| Tools that ask first, tools a page or a content script provides, MCP servers over HTTP | Yes. A policy for every call, a prompt in the chat, a cap on what a result may add. Checked with a scripted model and a fixture MCP server. Approvals and tools a client provides were also run with a real model. No real MCP server was run.                      |
| Generative UI through A2UI, opt-in                                                     | Yes: forms and choices the model writes, checked in the host and drawn in the chat. Off unless both ends ask for it.                                                                                                                                                |
| Runs that outlive a tab, input during a run, going on after an interruption            | Yes: a host in a SharedWorker, a background kept awake while it works, and `run.resume`. Measured with the offline demo model.                                                                                                                                      |
| Long sessions and images                                                               | Yes: a session that outgrows the model's context window is summarized, and an input can carry images. Checked with a scripted model, and a summary and an image once with a real model.                                                                             |
| A tracing hook for the application, and no telemetry                                   | Yes: `onTrace` reports times, outcomes and token counts, and no content                                                                                                                                                                                             |
| A policy for what may change, an API reference, a threat model                         | Yes: [versioning](./docs/versioning.md), [docs/api](./docs/api), [threat model](./docs/threat-model.md)                                                                                                                                                             |
| Browsers                                                                               | Chrome and Firefox: [what was run](./docs/compatibility.md#browsers). Safari was not run.                                                                                                                                                                           |
| npm packages                                                                           | Not yet. The packages are checked as the archives that would be published, and the release workflow is written and has not been run                                                                                                                                 |

What comes next, and in what order, is in [docs/roadmap.md](./docs/roadmap.md).

## Try the examples

You need Node.js 22.19 or newer and pnpm 11.

```sh
pnpm install
pnpm dev:web
```

Open the URL that Vite prints. It is Pi 工具箱 (Pi Toolbox), a small tool site:
a JSON formatter, Base64 and URL encoding, a regex tester, a Markdown preview, a
text diff, a timestamp converter and a color converter, all in the page, with
the whole chat docked beside them as an assistant. Press a question under a
tool, such as "这段 JSON 哪里有错？": the assistant reads the tool without asking
and answers in Markdown. Press "填入示例": it asks before it replaces the input,
in words that say which input and with what, and the page offers to undo the
change. Until you add a provider an offline demo model answers, so no key is
needed. To use a real model, open the settings with the gear in the assistant's
header, add a provider, test it and pick its model next to the send button. The
page must be a secure context, which `localhost` is. The site switches between
Chinese and English, and between light and dark.

Before it changes a tool, the assistant asks in the site's words. A
replacement of text you typed is marked, and is asked about every time:

![The assistant asks before it replaces the JSON input: a question titled Allow “Replace the input”? names the tool and the input, says how many characters are replaced by how many and how the new text starts, and offers Allow and Don't allow.](./docs/images/toolbox-approval.en.webp)

Providers are a page of the chat. The connection test lists the endpoint's
models, the user can say what each model can do, and the key is never shown
again:

<img src="./docs/images/toolbox-settings.en.webp" width="420" alt="The chat's settings with a provider named Example at https://api.example.com/v1: OpenAI compatible, key saved, two models found by the connection test, and what the first of them can do: read images, think before answering, and the longest reply.">

The site and the chat follow the system's theme, or the one you pick:

![The site in the dark theme: the color converter with the shades of a blue, and the assistant's answer about its contrast in Markdown.](./docs/images/toolbox-dark.en.webp)

These pictures come from `pnpm screenshots`, which drives the built example
with the offline demo model. The script answers for the example provider
itself, so nothing leaves the machine.

Six integration pages, listed at `/#/examples`, each show one way to embed the
chat: `/react.html` with a floating window in a React application,
`/embed.html` with a function call, `/element.html` with a custom element,
`/tools.html` asking before every tool call, `/a2ui.html` answering with a
form, and `/shared.html` with the host in a SharedWorker.

For the extension:

```sh
pnpm build:extension
```

Load `examples/extension/dist` as an unpacked extension in Chrome or Edge 116 or
newer. In Firefox 128 or newer, load
`examples/extension/dist-firefox-mv2/manifest.json`, or the `-mv3` one, in
`about:debugging` as a temporary add-on; the panel is in the sidebar there. Open an ordinary web page, click the extension icon to grant access to
that tab, and send a message from the side panel. The panel asks before the
page is read. Providers are added in the
panel's settings or on the extension's options page. Either asks for access to
the host you enter.

Each example has its own notes: [examples/web](./examples/web) and
[examples/extension](./examples/extension).

## Usage

### In a web app

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

const harness = createWebHarness({
  ...createDemoModel(), // Swap for a real model, see "Connecting a model".
  tools: [readDocument],
  databaseName: "my-app-agent",
});
const { client } = harness;

const { id: sessionId } = await client.sessions.create();
// Called with the session after every change: a new message, more text, a tool call.
const unsubscribe = client.sessions.subscribe(sessionId, ({ session }) => {
  render(session.messages, session.run);
});

const { id: runId } = await client.runs.start({ sessionId, input: "Hello" });

// client.runs.cancel(runId) stops generation.
// client.sessions.list(), rename() and delete() manage what is stored.
// unsubscribe() when the view goes away.
// await harness.dispose() when the app shuts down.
```

### In an extension

Start the host at the top level of the background script, Chrome's service
worker or Firefox's event page, so the browser can wake it:

```ts
// background.ts
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

startExtensionHost({ ...model, tools: [readActiveTab] });
```

Connect from any extension page. The client has the same `sessions`, `runs`,
`tasks`, `providers`, `models` and `memory` API as on the web:

```ts
// side-panel.ts
import { connectExtensionClient } from "@pi-web-harness/adapter-webextension/client";

const client = connectExtensionClient();
```

The host only accepts connections from the extension's own pages. A content
script is refused, unless you turn `contentTools` on, and then it can provide
tools and do nothing else: see [Tools](#tools). To draw the chat inside a web
page, turn `contentClients` on and connect the content script with
`connectContentClient`: it may do what a page does, except change providers
and keys. Read the
[threat model](./docs/threat-model.md#the-chat-inside-a-web-page) first. Code
in the worker itself uses the `client` that `startExtensionHost` returns.

### The chat app

One component is the whole window: sessions, transcript, composer and settings.
It renders into a shadow root, so its styles and your page's stay apart.

```tsx
import { Chat } from "@pi-web-harness/ui-react";

// Fills the element it is in, or floats over the page behind a button.
<Chat client={client} layout="floating" locale="en" theme="auto" />;
```

An application that is not written in React mounts the same chat with one
call, or as an element. `@pi-web-harness/chat` carries its own React.

```ts
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), { client });
chat.send("Summarize this page");
```

```html
<pi-web-chat layout="floating"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  document.querySelector("pi-web-chat").client = client;
</script>
```

Make it yours without forking it:

```tsx
<Chat
  client={client}
  // Hide what your users must not change.
  features={{ sessions: true, settings: false, modelPicker: false }}
  // Any label, by key. Pass all of them to add a language.
  labels={{ "composer.placeholder": "Ask about this document" }}
  // Your own card for one of your tools.
  renderers={{ tools: { read_document: DocumentCard } }}
  // Images in replies load from these origins only.
  media={{ allowedOrigins: ["https://cdn.example.com"] }}
/>;
```

```css
/* Design tokens cross the shadow boundary as custom properties. The `tokens`
   option sets the same ones from code. */
.assistant {
  --pi-color-accent: #7048e8;
  --pi-radius: 12px;
}
```

Or build your own UI on the hooks: `useSessions`, `useChat`, `useSession`,
`useProviders` and `useModels`. The full list of options, design tokens and
parts is in [packages/ui-react](./packages/ui-react).

### Generated interface

With [A2UI](https://a2ui.org) the model can answer with a form or a set of
buttons instead of asking in text, and what the user does there is the input of
the next run. It is off unless you turn it on at both ends, and until then none
of its code is in your bundle.

![The generated-interface page of the web example, whose text is in Chinese: the offline demo model answered with a feedback form, drawn in the chat between two lines of text.](./docs/images/a2ui.zh-CN.webp)

```ts
// Where the host is created.
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const { client } = createWebHarness({
  // ...
  responseFormats: [createA2uiFormat()],
});
```

```tsx
// Where the chat is drawn.
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";

const a2ui = createA2uiRenderer();

<Chat client={client} a2ui={a2ui} />;
```

The host checks every block the model writes before a client sees it, and
tells the model when one is not valid. A surface cannot load media from an
origin you did not allow, cannot open a link without the user confirming the
address, and reaches the model only through the button the user presses. With
`mountChat`, take the renderer from `@pi-web-harness/chat/a2ui`. Details and limits are
in [packages/a2ui](./packages/a2ui).

### Tools

A tool is a pi-agent-core `AgentTool` that the host registers. It runs in the
host's context, so a web tool can reach your app state and an extension tool can
call `chrome.*` APIs.

```ts
import type { HostTool } from "@pi-web-harness/runtime-host";

const readDocument: HostTool = {
  name: "read_document",
  label: "Read document",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute(_callId, _args, signal) {
    signal?.throwIfAborted();
    return {
      content: [{ type: "text", text: editor.getText() }],
      details: null,
    };
  },
};
```

**Asking first.** Give a tool `policy: "ask"` and the run waits for the user
before each call. The chat shows the tool and its arguments, with three
answers: allow, allow in this chat, don't allow. A no reaches the model as a
tool error, and the run goes on. `toolPolicy` on the host decides call by call,
before the tool's own policy:

```ts
createWebHarness({
  tools: [readDocument, { ...sendMail, policy: "ask" }],
  toolPolicy: ({ tool, args, provided }) =>
    tool === "delete_everything" ? "deny" : undefined,
});
```

**What the question says.** A tool's name is for the model. The prompt says in
your words what the call does, to what, and with which consequence. The host
writes it, so it can look up what the model's arguments point at. The tool's
`label` is the title when nothing else is said. The arguments stay on the
prompt, one click away:

```ts
const deleteBookmark: HostTool = {
  name: "delete_bookmark",
  label: "Delete bookmark",
  description: "Move a bookmark to the trash.",
  parameters: { type: "object", properties: { id: { type: "string" } } },
  policy: "ask",
  // Runs in the host, only for a call that asks. It may be async.
  approval: async ({ args }) => {
    const { id } = args as { id: string };
    return {
      target: (await bookmarks.get(id))?.title ?? id,
      description: "It moves to the trash, where it can be restored.",
      destructive: true, // the yes looks like it
      remember: false, // no "allow in this chat" for this tool
    };
  },
  async execute(_callId, { id }) {
    await trash(id);
    return {
      content: [{ type: "text", text: "Moved to the trash." }],
      details: null,
    };
  },
};

createWebHarness({
  tools: [deleteBookmark],
  // For every tool, including those of MCP servers and those a page provides.
  approvalPrompt: ({ tool }) =>
    tool === "highlight_text" ? { title: "Highlight a passage" } : undefined,
  // Answer no for the user after two minutes. Default: wait until the run ends.
  approvalTimeoutMs: 120_000,
});
```

Everything in the prompt is shown as text, because a description may quote
what the model wrote. To draw the question in your own design, pass
`renderers.approval` to the chat. It gets the approval, `armed`, and `decide`,
which does nothing for the first 400 ms, so that a click on its way cannot
answer:

```tsx
<Chat client={client} renderers={{ approval: MyApprovalCard }} />;
```

**The chat a tool works in.** A host tool's `execute` gets a fifth argument:
the session, the run, and `data`, a small store of your own JSON for that
session. It is kept with the session, deleted with it, and never sent to a
client. The transcript names the call by the tool's `label`. With
`shareDetails: true`, the `details` a tool returns reach clients next to the
text the model read, for a card of your own to draw:

```ts
const searchBookmarks: HostTool = {
  name: "search_bookmarks",
  label: "Search bookmarks",
  description: "Search the user's bookmarks.",
  parameters: { type: "object", properties: { query: { type: "string" } } },
  shareDetails: true,
  async execute(_callId, { query }, signal, _update, chat) {
    const seen = (chat?.data.get("seen") ?? []) as string[];
    const found = await bookmarks.search(query, { exclude: seen, signal });
    chat?.data.set("seen", [...seen, ...found.map((one) => one.id)]);
    return {
      content: [{ type: "text", text: describe(found) }],
      details: { ids: found.map((one) => one.id) }, // untrusted, like the text
    };
  },
};
```

Details are capped at 16 384 characters of JSON, and the chat does not draw
them. The [architecture](./docs/architecture.md#97-a-tools-session-and-the-applications-data)
says where the data lives and who may change it.

**Tools that run where the page is.** A client can lend the host its tools for
as long as it is connected. The host asks the user before it runs one, unless
your policy says otherwise:

```ts
const stop = client.tools.provide([
  {
    name: "highlight_text",
    description: "Highlight a passage of the document on the page.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    execute: (args) => highlight(args), // check `args`: the model wrote them
  },
]);
```

In an extension the page can only be read from a content script. Turn
`contentTools` on in the background and provide tools from the script. It is
connected when a run starts, for the tab in front, and its connection can do
nothing but provide tools:

```ts
// background.ts: `inject` puts the script into the tab on demand, which works with `activeTab`
startExtensionHost({ ...model, contentTools: { inject: "content.js" } });

// content.ts
import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";
import {
  readPageText,
  readSelection,
} from "@pi-web-harness/extension-tools/content";

provideContentTools([readPageText(), readSelection()]);
```

**MCP servers.** Servers that are reachable over HTTP become tools through
`toolSources`. Each of their tools asks first unless you say otherwise:

```ts
import { createMcpTools } from "@pi-web-harness/mcp";

const mcp = createMcpTools({
  servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
});
createWebHarness({ toolSources: [mcp] /* ... */ });
```

In a page the server must allow the page's origin. In an extension the manifest
must grant its host. What a tool returns is cut at `toolResultLimit`
characters, 40 000 unless you set it, so one long page cannot fill the context.
A tool result is page or server content: the model may be misled by it, which
is the reason to ask before a tool that changes anything.

Pass `beforeToolCall` to the host to inspect or block a call before any of
this.

### Long runs and long sessions

A run in a page belongs to its tab. To let it go on while any tab of your
application is open, run the host in a SharedWorker. The page then holds only a
client:

```ts
// agent-worker.ts
import { startSharedWorkerHost } from "@pi-web-harness/adapter-web/shared-worker";

startSharedWorkerHost({ databaseName: "my-app-agent", models });
```

```ts
// in the page
import { connectSharedWorker } from "@pi-web-harness/adapter-web/shared-worker-client";

const client = connectSharedWorker(
  new SharedWorker(new URL("./agent-worker.ts", import.meta.url), {
    type: "module",
  }),
);
```

In an extension the background is kept awake while a run is going, and only
then, so a run survives a closed side panel.

A user can send more while the agent works, and the run takes it. A run that
was interrupted can be continued. A tool call that was running at that moment
may or may not have taken effect, so the user decides about each one first:

```ts
await client.runs.start({ sessionId, input: "Also check the footnotes" }); // joins the run
await client.runs.resume({ sessionId, decisions: { [toolCallId]: "fail" } });
```

A session that no longer fits the model's context window is summarized for the
model, and the transcript keeps every message and shows where. An input can
carry images, for a model that reads them: one whose profile says
`input: ["text", "image"]`, or whose endpoint's model list says it reads
images. The user can mark one in the settings.

```ts
await client.runs.start({
  sessionId,
  input: "What does this chart show?",
  images: [{ mediaType: "image/png", data: base64 }],
});
```

The chat app does all of this by itself: the composer stays open during a run,
takes images, and offers to continue an interrupted run.

### Tasks

Not every model call is a conversation. A task is a single-purpose call with a
prompt you wrote: describe a bookmark, propose categories, translate a
selection. You define it at the host and call it by name from anywhere. It never
touches a session.

```ts
import { defineTask } from "@pi-web-harness/runtime-host";

interface Bookmark {
  title: string;
  summary: string;
  tags: string[];
}

export const analyzeBookmark = defineTask<
  { url: string; text: string },
  Bookmark
>({
  name: "analyzeBookmark",
  // JSON Schema. The result is checked against it before you get it.
  outputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      summary: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["title", "summary", "tags"],
    additionalProperties: false,
  },
  // Runs in the host on every call, so all of it can depend on the input.
  prepare: ({ url, text }) => ({
    systemPrompt: "You describe web pages for a bookmark manager.",
    prompt: `url: ${url}\n\n${text}`,
    temperature: 0.2,
    // One model request. `true` lets the model call `tools` until it answers.
    loop: false,
  }),
});
```

Register it where the host is created, then call it through the client:

```ts
const harness = createWebHarness({ ...model, tasks: [analyzeBookmark] });
// In an extension: startExtensionHost({ ...model, tasks: [analyzeBookmark] });

const { output, usage } = await client.tasks.run(analyzeBookmark, {
  url,
  text,
});
output.tags; // string[]

// By name, when the page should not bundle the definition:
await client.tasks.run<{ url: string; text: string }, Bookmark>(
  "analyzeBookmark",
  { url, text },
);

// As a plain function. Aborting the signal cancels the call.
const analyze = client.tasks.bind(analyzeBookmark);
await analyze({ url, text }, { signal });
```

Without `outputSchema` the output is the reply text. Set `outputMode: "text"`
for a model that cannot call tools, on the definition or for one invocation.
`parse` reads a reply that is not JSON, and `retries` asks the model again,
telling it what was wrong, when its result is refused. A failure rejects with a `HarnessError`
whose `code` says what went wrong, such as `INVALID_TASK_OUTPUT` or
`TASK_CANCELLED`. The details are in the
[architecture](./docs/architecture.md#11-tasks).

### Connecting a model

A host gets its model in one of two ways.

**Directly, with providers the user adds.** This is the setup the project is
built for. Give the host a provider registry instead of a model:

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

const { client } = createWebHarness({
  databaseName: "my-app-agent",
  models: createProviderRegistry({
    // The kinds of endpoint a user may add. Only these reach your bundle.
    kinds: [openAICompatible, anthropicCompatible],
  }),
});
```

The registry keeps its profiles, the sealed keys and the default model in the
host's database, next to the sessions, unless you give it a `store` of its
own. Without one, it rejects every call with `INVALID_OPTIONS` until it is
given to a host.

There are four kinds: OpenAI's Chat Completions API, which most gateways and
local servers speak, Anthropic's Messages API, OpenAI's Responses API, and the
Responses API of an Azure OpenAI resource.
[`@pi-web-harness/model-pi-ai`](./packages/model-pi-ai) has what each takes.

Everything else is client code, so it works the same from a page and from an
extension page. The chat app has a settings page for it, which offers the kinds
the registry was given (`providerKinds` offers fewer), and
`<ProviderSettings client={client} />` is the same form on its own. Or call the
client yourself:

```ts
await client.providers.put({
  id: "ollama",
  name: "Ollama",
  kind: "openai-compatible",
  baseUrl: "http://localhost:11434/v1",
  models: [{ id: "qwen3:8b", contextWindow: 32_768 }],
});
// Write-only: a key can be replaced or cleared, never read back.
await client.providers.setCredential("ollama", apiKey);

const test = await client.providers.test("ollama");
if (!test.ok) showWhy(test.reason, test.detail); // "blocked_by_cors", "unauthorized", ...

const models = await client.models.list(); // entered by hand, plus what the endpoint lists
await client.models.setDefault({ providerId: "ollama", modelId: "qwen3:8b" });

// A run uses the default model, or the one it names:
await client.runs.start({
  sessionId,
  input: "Hello",
  model: { providerId: "ollama", modelId: "qwen3:8b" },
});
```

Any OpenAI-compatible endpoint works the same way: OpenAI, a gateway, or a local
server such as Ollama or LM Studio. A task runs on the default model, or on the
`model` its `prepare` returns.

**Reasoning.** A model is asked to reason only when a level is named, one of
pi's levels from `off` to `max`. Nothing changes until then. The host's
`thinkingLevel` is the default for runs, a run can name its own, and a task
names its own in what `prepare` returns. A model is asked only if its profile,
or the endpoint's model list, says `reasoning: true`; the user can mark one in
the settings. What the model thought shows in the transcript as a thinking
part.

```ts
createWebHarness({ ...options, thinkingLevel: "medium" });
await client.runs.start({ sessionId, input: "Plan it", thinkingLevel: "high" });
await client.providers.put({
  ...profile,
  models: [{ id: "qwen3:8b", reasoning: true }],
});
```

What each kind of endpoint is sent for a level is in the
[architecture](./docs/architecture.md#85-reasoning).

**Each run's instructions, temperature and length.** `systemPrompt` may be a
function, called when a run starts with its session and that session's data.
`temperature` is sent with every request of a run. `maxTurns` ends a run that
has asked the model that many times and would ask again, as failed with
`TURN_LIMIT`. The next message starts a new run.

```ts
createWebHarness({
  ...options,
  systemPrompt: async ({ data }) =>
    instructionsFor(await language(), data.get("pinned")),
  temperature: 0.2,
  maxTurns: 10,
});
```

Two things decide whether a direct call succeeds, and the connection test tells
them apart from a wrong key:

- **In a web app, the endpoint must allow browser origins (CORS).** Some hosted
  APIs do, some do not, and local servers usually need an allow-list setting.
  [docs/compatibility.md](./docs/compatibility.md) records what was checked.
- **In an extension, the service worker needs host permission for the
  endpoint.** With it, requests are not subject to CORS. Declare
  `optional_host_permissions` in the manifest and ask when the user saves a
  provider:

```tsx
// side panel or options page
import { requestEndpointPermission } from "@pi-web-harness/adapter-webextension/client";

<Chat client={client} requestAccess={requestEndpointPermission} />;
```

```ts
// background.ts
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

startExtensionHost({
  databaseName: "my-extension-agent",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

The host reads the extension's permissions itself, so a connection test says
when one is missing.

**With one fixed model.** Pass `model` and `streamFn` instead of `models`.
`createPiModel` produces both from a [pi-ai](https://github.com/earendil-works/pi)
`Models` collection that you configure yourself. Use this when you would rather
keep provider keys on a server: give the provider a `resolve` function that
fetches a short-lived token from your backend.
[examples/web/src/gateway-model.ts](./examples/web/src/gateway-model.ts) shows
it, and `?model=<id>` switches the web example to it.

> **Keys in the browser.** Stored keys are encrypted at rest, which keeps them
> out of storage inspectors and exports. It does not protect them from script
> running in the same page, which can ask the harness to use them, nor from
> someone who can read the browser profile. Direct access is appropriate when
> the key belongs to the person using the app. Do not ship your own provider key
> to other people's browsers. See [SECURITY.md](./SECURITY.md).

### Memory

Long-term memory is explicit. The application decides what to store and what to
give the model:

```ts
await client.memory.put({
  scope: "user",
  id: "tone",
  text: "Prefers short answers",
  tags: ["style"],
});
const entries = await client.memory.search("user", "short", ["style"]);
```

### Tracing

The harness reports to nobody. To measure what the agent does, give the host
`onTrace` and send the events where you like:

```ts
createWebHarness({
  // ...
  onTrace(event) {
    if (event.type === "model.request")
      console.debug(
        event.model?.modelId,
        event.endedAt - event.startedAt,
        event.usage,
      );
  },
});
```

There is an event when a run, a model request, a tool call, a summary or a task
ends. It carries names, ids, times and token counts, and never what was said.
The list is in [packages/runtime-host](./packages/runtime-host#tracing).

## Packages

| Package                                                                   | Role                                                                                                 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`@pi-web-harness/protocol`](./packages/protocol)                         | Types, commands, events and runtime validation shared by both sides                                  |
| [`@pi-web-harness/client`](./packages/client)                             | Framework-free SDK over any transport                                                                |
| [`@pi-web-harness/runtime-host`](./packages/runtime-host)                 | The agent runtime: admission, ownership, persistence, events, tasks                                  |
| [`@pi-web-harness/persistence`](./packages/persistence)                   | IndexedDB and in-memory stores, schema migrations, the credential vault                              |
| [`@pi-web-harness/model-pi-ai`](./packages/model-pi-ai)                   | The provider registry and connection test, fixed pi-ai bindings, the offline demo model              |
| [`@pi-web-harness/adapter-web`](./packages/adapter-web)                   | Web app assembly with multi-tab coordination, or with the host in a SharedWorker                     |
| [`@pi-web-harness/adapter-webextension`](./packages/adapter-webextension) | MV3 service worker host, page client, and a content-script entry for tools and for in-page interface |
| [`@pi-web-harness/ui-react`](./packages/ui-react)                         | The chat app as a React component, its parts, and the hooks under them                               |
| [`@pi-web-harness/chat`](./packages/chat)                                 | The chat app for any page: `mountChat()` and `<pi-web-chat>`, with React inside                      |
| [`@pi-web-harness/a2ui`](./packages/a2ui)                                 | Opt-in generated interface through A2UI: a response format for the host and a renderer for the chat  |
| [`@pi-web-harness/mcp`](./packages/mcp)                                   | MCP servers over HTTP as tools for the host                                                          |
| [`@pi-web-harness/extension-tools`](./packages/extension-tools)           | Ready-made tools for extensions: read the page, read the selection, capture and switch tabs          |

## Repository layout

```text
packages/    The SDK. One directory per published package.
examples/    Runnable reference apps: web and extension.
e2e/         Browser smoke tests that drive the built examples.
scripts/     Checks on the built output: sizes and a single React.
test/        Fixtures shared by the unit tests.
docs/        Architecture, roadmap and endpoint compatibility.
```

## Development

```sh
pnpm check                    # lint, typecheck, unit tests, build, bundle check, API check
pnpm check:packages           # pack every package and use the archives outside the workspace
pnpm docs:api                 # write docs/api again after a change to the public API
pnpm test:browser             # smoke test in a real browser, after pnpm build
pnpm test:browser --web-only  # skip the extension case
pnpm test:firefox             # the same web checks and the extension in Firefox, after pnpm build
pnpm format                   # apply formatting and safe lint fixes
```

The browser test looks for an installed Chromium, Chrome or Edge. Set
`CHROMIUM_PATH` to choose one. The Firefox test drives an installed Firefox,
`FIREFOX_PATH` to choose one. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the
conventions.

## Requirements

- A secure context (HTTPS or `localhost`) with Web Locks, IndexedDB and
  `BroadcastChannel` for the web adapter.
- Chrome or Edge 116 or newer for the extension example, which uses the side
  panel API there, or Firefox 128 or newer, where it uses the sidebar.
- Everything the code needs from a browser, and which browsers it was run in,
  is in [docs/compatibility.md](./docs/compatibility.md#browsers).

## Documentation

- Guides: [a React application](./docs/guides/react.md),
  [plain TypeScript](./docs/guides/plain-typescript.md),
  [a browser extension](./docs/guides/extension.md)
- [API reference](./docs/api): every export of every package, generated from
  the build
- [Architecture](./docs/architecture.md): how the pieces fit and why
- [Versions and compatibility](./docs/versioning.md): what stays the same from
  one release to the next
- [Threat model](./docs/threat-model.md): what is protected, from whom, and
  what is not
- [Compatibility](./docs/compatibility.md): which model endpoints and which
  browsers were checked, and when
- [Roadmap](./docs/roadmap.md): the technical plan from v0.1 to v1.0, and where
  it stands
- [Releasing](./RELEASING.md): how a version is published
- [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Changelog](./CHANGELOG.md)

## Acknowledgements

Built on [pi](https://github.com/earendil-works/pi): `pi-agent-core` for the
agent loop and `pi-ai` for model access.

## License

[MIT](./LICENSE)
