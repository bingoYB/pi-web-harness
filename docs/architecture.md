# Architecture

**English** · [简体中文](./architecture.zh-CN.md)

This document describes Pi Web Harness as it is now, with the v0.3 milestone
done: direct model access, structured messages, incremental events and storage
by entity. It covers what the parts are, how they talk, and which rules hold
them together. Where the code falls short of the
goal, the section says so and [roadmap.md](./roadmap.md) says what changes.
The one exception is the UI layer: section 12 also sets out its target design,
which is not built yet.

## Contents

1. [Goal and constraints](#1-goal-and-constraints)
2. [System overview](#2-system-overview)
3. [Packages](#3-packages)
4. [Topologies](#4-topologies)
5. [Protocol](#5-protocol)
6. [Run lifecycle](#6-run-lifecycle)
7. [Persistence](#7-persistence)
8. [Models](#8-models)
9. [Tools](#9-tools)
10. [Memory](#10-memory)
11. [Tasks](#11-tasks)
12. [UI](#12-ui)
13. [Security model](#13-security-model)
14. [Testing](#14-testing)
15. [Known limitations](#15-known-limitations)

## 1. Goal and constraints

**Goal.** Let a web application or a browser extension run an agent locally,
against a model endpoint the user configures, with no agent backend.

The browser decides most of the design. These are the constraints every part of
the system answers to:

| Constraint                                                                                              | Consequence                                                                                                 |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A tab can close at any moment. An MV3 service worker can be stopped at any moment.                      | No cleanup code is guaranteed to run. Ownership must be released by the browser, not by the harness.        |
| Several tabs of one origin share storage but not memory.                                                | Two hosts can see the same session. Exactly one may run it.                                                 |
| UI and host may sit in different contexts (page and service worker).                                    | They communicate through a serializable, versioned protocol, never through shared objects.                  |
| A connection between contexts can drop and come back.                                                   | A client must be able to rebuild its view from scratch, and must never replay a command it is unsure about. |
| There is no server-side secret store.                                                                   | Credentials are the user's, live on the user's device, and are handled by the host only.                    |
| Cross-origin requests from a page are subject to CORS. Extension contexts with host permission are not. | Reaching a model endpoint is a per-target concern.                                                          |

Three principles follow:

- **Local first.** State lives in IndexedDB on the device. Nothing requires a
  network except the model call itself.
- **One owner per run.** Concurrency is settled by a browser-managed lock, so a
  crashed owner cannot leave a run stuck.
- **The protocol is the boundary.** Everything a UI can do goes through
  `ClientTransport`. The same client works in-process, across tabs and across
  extension contexts.

## 2. System overview

```mermaid
flowchart TB
  subgraph App["Your web app or extension"]
    UI["UI: @pi-web-harness/ui-react or your own"]
    HostTools["Host tools"]
  end
  UI --> Client["@pi-web-harness/client"]
  Client -->|ClientTransport| Adapter["@pi-web-harness/adapter-web or @pi-web-harness/adapter-webextension"]
  Adapter --> Host["@pi-web-harness/runtime-host"]
  HostTools --> Host
  Host --> Agent["pi-agent-core Agent"]
  Host --> Store[("@pi-web-harness/persistence")]
  Host -->|"which model"| Binding["@pi-web-harness/model-pi-ai"]
  Agent -->|streamFn| Binding
  Binding -.->|"profiles, sealed keys"| Store
  Binding --> PiAI["pi-ai"]
  PiAI -->|HTTPS| Endpoint["Model endpoint"]
```

The system has two halves joined by one interface.

The **client half** is what application code calls: `sessions`, `runs`,
`tasks`, `providers`, `models` and `memory`. It holds no agent state. It
validates what it receives and orders events by sequence number.

The **host half** owns everything that matters: the agent loop, tool execution,
the model call, the user's keys and all writes to storage. There is one host per JavaScript
context that runs agents.

Between them is `ClientTransport`:

```ts
interface ClientTransport {
  request(command: Command): Promise<unknown>;
  subscribe(listener: (event: HarnessEvent) => void): () => void;
  onReconnect?(listener: () => void): () => void; // a transport that reconnects
}
```

A runtime host implements this interface directly, for a client in the same
context, which sees every event. For a client behind a channel,
`host.connect()` returns a `HostConnection`: a transport of its own that gets
the events meant for that client and owns the tools it provides. The protocol's
`serveWire` serves it over the channel, and `connectWire` is the transport on
the client's side. Both adapters that have a channel are built from these
three pieces ([section 4.4](#44-a-host-behind-a-channel-of-your-own)).

## 3. Packages

| Package                | Depends on                                                             | Responsibility                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`             | nothing                                                                | Domain types, commands, events, `HarnessError`, runtime type guards, both ends of the message wire                                                                                           |
| `client`               | `protocol`                                                             | The public SDK surface over a `ClientTransport`                                                                                                                                              |
| `persistence`          | `protocol`, `idb`                                                      | `Store` interface with IndexedDB and in-memory implementations, schema migrations, the credential vault                                                                                      |
| `runtime-host`         | `protocol`, `persistence`, `pi-agent-core`, `pi-schema`                | Command dispatch, run admission and ownership, event publishing, the rules of a client's connection, tasks, the model resolver seam                                                          |
| `model-pi-ai`          | `protocol`, `persistence`, `pi-ai`                                     | The provider registry and its connection test, endpoint kinds, bindings for a fixed pi-ai model, the demo model                                                                              |
| `adapter-web`          | `client`, `persistence`, `protocol`, `runtime-host`                    | In-page host plus cross-tab event relay and cancel routing. The host in a SharedWorker and its page client, as entries of their own.                                                         |
| `adapter-webextension` | `client`, `persistence`, `protocol`, `runtime-host`                    | Service worker host, port admission, reconnecting page client, the content-script port for tools, a client for a content script, host permission helpers                                     |
| `ui-react`             | `client`, `protocol`, React and React DOM (peers)                      | Hooks over the client, the `Chat` component and its parts, the label catalog                                                                                                                 |
| `chat`                 | `client`, `protocol`, `ui-react`, React, React DOM                     | `mountChat()` and the `<pi-web-chat>` element, for applications that are not written in React                                                                                                |
| `a2ui`                 | `protocol`, the A2UI libraries. Types of `runtime-host` and `ui-react` | Opt-in generated interface: `@pi-web-harness/a2ui/host` is a response format for the host, `@pi-web-harness/a2ui/react` draws surfaces in the chat. The only package that imports `@a2ui/*`. |
| `mcp`                  | Types of `runtime-host`                                                | MCP servers over HTTP as a source of tools for the host, with a client of its own on `fetch`                                                                                                 |
| `extension-tools`      | Types of `client` and `runtime-host`                                   | Ready-made tools for extensions: page tools for a content script, tab tools for the background                                                                                               |

```mermaid
flowchart BT
  protocol
  client --> protocol
  persistence --> protocol
  runtime["runtime-host"] --> protocol
  runtime --> persistence
  web["adapter-web"] --> client
  web --> runtime
  ext["adapter-webextension"] --> client
  ext --> runtime
  ui["ui-react"] --> client
  chat --> ui
  model["model-pi-ai"] --> protocol
  model --> persistence
  mcp -.->|types| runtime
  tools["extension-tools"] -.->|types| client
  tools -.->|types| runtime
```

The dependency rules are deliberate and should stay true:

- `protocol` depends on nothing. It is the only package both halves share.
- `client` and `ui-react` never import the host or the store. A UI bundle for an
  extension page therefore carries no agent runtime.
- Only `runtime-host` imports `pi-agent-core`, and only `model-pi-ai` imports
  `pi-ai`. Upstream API changes land in those two packages and nowhere else.
  `runtime-host` also imports `pi-schema`, the validator pi-agent-core applies
  to tool arguments, to check the input and output of tasks.
- `runtime-host` does not depend on `model-pi-ai`. A host receives a model
  binding, or a resolver that produces one per run. It does not know how either
  was made. The registry in `model-pi-ai` matches the host's interfaces by
  shape, without importing them.
- Adapters assemble. They contain no agent logic.
- `a2ui` has two entries that do not import each other. The host entry has no
  DOM code and runs in a service worker. Neither `runtime-host` nor `ui-react`
  imports it: the application hands each end its half.
- `mcp` and `extension-tools` import types only. `runtime-host` knows neither:
  it takes tools and sources of tools, whoever made them. The part of
  `extension-tools` that goes into a content script imports nothing at run
  time.
- `chat` is the one package that bundles React. `ui-react` leaves React to the
  application, so a React application never gets a second copy.

Each package exposes its API from `src/index.ts`, which only re-exports. Inside
the workspace, `exports` points at the TypeScript source so nothing needs
building during development. `publishConfig.exports` points at `dist` for
publishing.

## 4. Topologies

### 4.1 Web application

```mermaid
flowchart LR
  subgraph TabA["Tab A"]
    UA["UI"] --> CA["Client"] --> HA["Runtime host"]
  end
  subgraph TabB["Tab B"]
    UB["UI"] --> CB["Client"] --> HB["Runtime host"]
  end
  HA <--> DB[("IndexedDB")]
  HB <--> DB
  HA <-.->|BroadcastChannel| HB
  HA -.-> Locks{{"Web Locks"}}
  HB -.-> Locks
```

`createWebHarness` builds a host inside the page and returns its client at
once. Every tab that opens the same `databaseName` gets its own host over the
same IndexedDB database, so the tabs are peers.

- **Events.** A host publishes session events to its own listeners and to
  `BroadcastChannel("pi-web/v2/<databaseName>")`. Each adapter forwards what it
  hears on the channel to its local listeners, so a tab follows runs that
  another tab owns. The channel is named for the protocol version, so a tab
  that still runs an older build is not sent events it cannot read. A task's
  progress stays in the tab that started it.
- **Ownership.** The host that admits a run holds the Web Lock for it. Other
  hosts cannot acquire it while that tab is alive.
- **Cancellation.** `run.cancel` goes to the local host first. If the host
  answers `NOT_OWNER`, the adapter posts a cancel request on the channel and
  waits for the owner to acknowledge. With no acknowledgement in 5 seconds the
  call fails with `OWNER_UNAVAILABLE`.

`createWebHarness` throws `WEB_LOCKS_REQUIRED` without `navigator.locks`, which
requires a secure context.

A run lives and dies with the tab that owns it. Closing that tab interrupts the
run, and the other tabs observe it as `interrupted`. The topology in
[section 4.3](#43-web-application-with-a-sharedworker-host) lifts that.

### 4.2 Browser extension

```mermaid
flowchart LR
  subgraph Pages["Extension pages"]
    UI["UI"] --> EC["connectExtensionClient()"]
  end
  subgraph SW["Background: service worker or event page"]
    BG["startExtensionHost()"] --> H["Runtime host"]
    H --> T["Tools using chrome.* APIs"]
  end
  EC <-->|"runtime.Port, named @pi-web-harness/harness/v1"| BG
  H <--> DB[("IndexedDB, extension origin")]
  H -->|fetch| P["Model endpoint"]
  CS["Content script"] <-.->|"runtime.Port, named @pi-web-harness/harness/tools/v1: tool provision only, when turned on"| BG
  CC["Content script with interface"] <-.->|"runtime.Port, named @pi-web-harness/harness/content/v1: a client, when turned on"| BG
```

Extension pages are the side panel, a popup or the options page.
`startExtensionHost` is called at the top level of the background: Chrome's
service worker, or Firefox's event page in Manifest V2 or V3. It must register
`runtime.onConnect` synchronously, because that is what lets the browser start
the background when a page connects. The adapter calls the extension API
through `browser` where it exists, and `chrome` otherwise: in Manifest V2,
Firefox's `chrome` takes callbacks and returns no promise.

- **Admission.** The host accepts a port only if it carries the harness port
  name, its sender is this extension, and its sender URL is under the
  extension's own root. Content scripts are disconnected before any handler is
  attached.
- **Content scripts.** With `contentTools` on, the host also accepts a second
  port name from its own content scripts. That port carries `tools.provide` and
  `tools.result` and gets `FORBIDDEN` for everything else. No session event and
  no settings event is sent to it. [Section 9](#9-tools) describes how it is
  used.
- **Content-script clients.** With `contentClients` on, the host accepts a
  third port name from its own content scripts, for interface inside a web
  page: `connectContentClient` opens it. It is a client like a page, and is
  refused the commands in `refuse`, by default every change to a provider, a
  key or the default model. A content script that opens the page port is still
  disconnected. [Section 9.3](#93-content-scripts) has more.
- **Wire format.** Each port carries the protocol's wire: pages send
  `{ type: "request", id, command }`, and the host answers
  `{ type: "result", id, value }` or `{ type: "failure", id, code, message }`,
  and pushes `{ type: "event", event }`. `serveWire` and `connectWire` are its
  two ends ([section 4.4](#44-a-host-behind-a-channel-of-your-own)).
- **Reconnect.** `connectExtensionClient` reopens a dropped port with backoff
  from 100 ms up to 5 s. Pending requests fail with `DISCONNECTED`. They are not
  resent, because a request may have committed before the port dropped. Once the
  port is open again the transport says so (`onReconnect`), and the client
  restores itself: it loads every session it follows again, hands each to that
  session's listeners and to those of `client.subscribe` as a `snapshot` event,
  which covers whatever was sent while the port was down, and announces its
  tools again. It sends no other command again.
- **Events.** Each port gets a connection of its own from `host.connect()`,
  whose rules decide what reaches it: session events go to every connected
  page, a task's progress only to the page that started the task, and a tool
  invocation only to the connection that provides the tool. When a port closes,
  the adapter closes its connection.
- **Versions.** The host checks each command. A page left open across an
  extension update gets `UNSUPPORTED_VERSION` and can ask the user to reload.
- **In the worker.** `startExtensionHost` also returns a `client` bound to the
  host without a port. Worker code that starts work on its own, such as a
  context-menu handler, uses it.
- **Reaching endpoints.** Model requests leave from the worker, which needs
  host permission for each endpoint. [Section 8.4](#84-reaching-an-endpoint)
  describes how a page asks for it.

The service worker is the single host. If Chrome stops it during a run, the lock
is released with it, and the next host instance marks the run `interrupted`. A
task that was in flight is simply lost, and its caller sees `DISCONNECTED`.

**Staying awake.** Chrome stops a service worker that has seen no extension
event for 30 seconds. Text that arrives from a model is not an event, and
neither is a timer. A run with no page connected would therefore be cut off
half a minute after the panel closes. The host tells its adapter when it starts
to have work and when it has none left (`onBusy`), and in between the adapter
calls `chrome.runtime.getPlatformInfo()` every 20 seconds, which counts as
activity. Between runs it does nothing, so the worker sleeps as before.
`keepAlive: false` turns it off. The measurement is in the
[roadmap](roadmap.md#v07-host-lifecycle-and-context).

Firefox suspends an event page after 30 idle seconds as well, and there an
open port or a response that is still streaming does not count as activity
either. The same call holds it: a run of a minute with no client completes in
the Firefox browser test, and stopped after about 31 seconds without it
([compatibility.md](./compatibility.md#firefox)).

### 4.3 Web application with a SharedWorker host

```mermaid
flowchart LR
  subgraph TabA["Tab A"]
    UA["UI"] --> CA["connectSharedWorker()"]
  end
  subgraph TabB["Tab B"]
    UB["UI"] --> CB["connectSharedWorker()"]
  end
  subgraph SW["SharedWorker"]
    BG["startSharedWorkerHost()"] --> H["Runtime host"]
  end
  CA <-->|MessagePort| BG
  CB <-->|MessagePort| BG
  H <--> DB[("IndexedDB")]
  H -->|fetch| P["Model endpoint"]
  CA -.->|"Web Lock, held while the page lives"| BG
```

`startSharedWorkerHost` runs one host in a SharedWorker for every tab of the
origin, and `connectSharedWorker` gives a page a client over the worker's port.
The page creates the worker itself, so its bundler sees the worker's script,
and the page's own bundle has no agent runtime in it. The port carries the same
wire as an extension's port, and has a connection of its own.

- **A run belongs to the worker.** It goes on for as long as any tab of the
  application is open, whichever tab started it. There is one host, so there is
  no relay between tabs, and a cancel or more input reaches the run from any
  tab.
- **Tools.** A worker has no DOM. A tool that needs the page is one a page
  provides ([section 9.2](#92-tools-a-client-provides)). Every tab provides its
  own, usually under the same name, and a run uses the tool of the tab that
  started it.
- **A closed tab.** A `MessagePort` does not report that its other end is
  gone. Each page takes a Web Lock with a random name, and tells the worker the
  name once it holds it. The worker asks for the same lock, which it gets when
  the browser releases it with the page. It then closes that page's connection,
  which withdraws its tools and cancels the tasks it was waiting for. Runs are
  not touched. Without
  Web Locks a page that vanishes is not noticed, and a call to one of its tools
  fails when it times out.
- **Events.** Session events go to every page. A task's progress goes to the
  page that started the task, and a tool invocation to the page that provides
  the tool.
- **What only a page can do.** `storage.persist` is answered by the page's side
  of the transport, because a worker cannot ask the browser.
- **Fallback.** SharedWorker is missing in some browsers, Chrome for Android
  among them. The in-page host of section 4.1 takes the same options, and an
  application chooses between the two when it starts.

### 4.4 A host behind a channel of your own

The adapters cover a page, a SharedWorker and an extension. Any other channel
that carries messages, such as a WebSocket, an iframe's `postMessage` or a
`MessagePort`, takes the same three pieces: `host.connect()` for each client,
`serveWire` on the host's side and `connectWire` on the client's.

```ts
// The host's side: one connection for each socket.
import { serveWire } from "@pi-web-harness/protocol";
import { createRuntimeHost } from "@pi-web-harness/runtime-host";

const host = createRuntimeHost({ models, store });
server.on("connection", (socket) => {
  const connection = host.connect();
  const wire = serveWire(connection, (message) =>
    socket.send(JSON.stringify(message)),
  );
  socket.on("message", (data) => wire.receive(JSON.parse(String(data))));
  socket.on("close", () => {
    wire.close();
    connection.close(); // its tools are withdrawn, its tasks cancelled; its runs go on
  });
});
```

```ts
// The client's side.
import { createClient } from "@pi-web-harness/client";
import { connectWire } from "@pi-web-harness/protocol";

const socket = new WebSocket("wss://agent.example/harness");
const wire = connectWire((message) => socket.send(JSON.stringify(message)));
socket.onmessage = (event) => wire.receive(JSON.parse(event.data));
socket.onclose = () => wire.disconnected("The connection closed");
const client = createClient(wire);
// For a socket opened again: post through it, pass what it receives to
// wire.receive, and call wire.reconnected() once it is open.
```

A connection gets the events meant for its client: a tool invocation only when
it provides the tool, a task's progress only while it waits for that task, and
every other event. Tools of a provider that another connection provides are
refused with `FORBIDDEN`. `close()` withdraws its tools, cancels the tasks it
waits for and stops its events, and its runs go on. The messages are those of
protocol version 2, so builds of different releases still talk.

Who may connect is the channel's business: the host carries out whatever a
connection sends, as for any client. The extension adapter shows what that
takes, in its admission rules above. Over an iframe or a `MessagePort`, check
`event.origin` and `event.source` before `receive`.

## 5. Protocol

The protocol is at version 2. Version 1 was never published as a package, so a
host does not accept it. It answers with a typed error instead, which a page
left open across an update can act on.

**Commands.** Every command is `{ v: 2, type, ... }`:

| Type               | Fields                                              | Result               |
| ------------------ | --------------------------------------------------- | -------------------- |
| `hello`            |                                                     | `HostInfo`           |
| `session.create`   |                                                     | `Session`            |
| `session.get`      | `sessionId`                                         | `Session`            |
| `session.list`     | optional `limit`, `cursor`                          | `SessionPage`        |
| `session.rename`   | `sessionId`, `title`                                | `null`               |
| `session.delete`   | `sessionId`                                         | `null`               |
| `run.start`        | `sessionId`, `requestId`, `input`, optional `model` | `{ id }`             |
| `run.resume`       | `sessionId`, `requestId`, optional `decisions`      | `{ id }`             |
| `attachment.get`   | `sessionId`, `attachmentId`                         | `Attachment`         |
| `run.cancel`       | `runId`                                             | `null`               |
| `memory.put`       | `entry`                                             | `null`               |
| `memory.search`    | `scope`, `query`, `tags`                            | `MemoryEntry[]`      |
| `memory.delete`    | `scope`, `id`                                       | `null`               |
| `task.list`        |                                                     | `TaskInfo[]`         |
| `task.run`         | `id`, `name`, `input`, optional `progress`          | `TaskResult`         |
| `task.cancel`      | `id`                                                | `null`               |
| `provider.list`    |                                                     | `ProviderInfo[]`     |
| `provider.put`     | `provider`                                          | `ProviderInfo`       |
| `provider.delete`  | `providerId`                                        | `null`               |
| `provider.test`    | `providerId`, optional `modelId`                    | `ProbeResult`        |
| `credential.set`   | `providerId`, `apiKey`                              | `null`               |
| `credential.clear` | `providerId`                                        | `null`               |
| `model.list`       | optional `providerId`, `refresh`                    | `ModelInfo[]`        |
| `model.default`    |                                                     | `ModelRef` or `null` |
| `model.setDefault` | `model`, a `ModelRef` or `null`                     | `null`               |
| `storage.usage`    |                                                     | `StorageUsage`       |
| `storage.persist`  |                                                     | `boolean`            |

The three `task` commands are described in [section 11](#11-tasks), and the
`provider`, `credential` and `model` commands in [section 8](#8-models). No
command returns a stored key. On a host that runs one fixed model, `model.list`
answers with an empty list, `model.default` with `null`, and the commands that
manage providers fail with `PROVIDERS_UNAVAILABLE`.

**Versions.** `hello` answers `{ protocol: number[], capabilities: string[] }`:
the versions the host speaks and the optional features it has, such as
`providers` when it holds a provider registry. Such a host adds
`providerKinds?: ProviderKind[]`, the kinds of endpoint a user may add there,
and a client's settings offer those, so an application does not repeat them.
It is the one command a host
answers at any `v`, because a client asks it before it knows the version. Any
other command with a `v` the host does not speak fails with
`UNSUPPORTED_VERSION`.

**Messages.** A message is a list of parts in the order the model produced
them:

```ts
interface Message {
  id: string;
  role: "user" | "assistant" | "tool";
  parts: Part[];
  createdAt: number;
  runId?: string;
  model?: ModelRef;
  usage?: Usage; // on an assistant message, once its model request has finished
}
type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "tool-call";
      id: string;
      name: string;
      label?: string; // what the tool card calls the tool, when not its name
      args: unknown;
      status: ToolStatus;
    }
  | {
      type: "tool-result";
      toolCallId: string;
      name: string;
      text: string; // what the model read
      isError: boolean;
      details?: unknown; // JSON the tool handed to clients, if it opted in
    };
type ToolStatus = "pending" | "running" | "completed" | "failed" | "unknown";
```

A tool call's `args` are what the model wrote. They are model output, so a UI
shows them as text and never interprets them. A result's `details` and a call's
`label` are untrusted too, for the reasons in
[section 9.8](#98-what-clients-see-of-a-tool). `Usage` is
`{ input, output, cacheRead, cacheWrite, totalTokens }` as the provider
reported it. A `Run` carries its `status`, `startedAt` and `endedAt`, the model
it uses, its tool calls, the `usage` summed over its model requests, and on
failure an `error` with a code: `PROVIDER_ERROR`, `STORAGE_QUOTA`,
`TURN_LIMIT` or `RUN_FAILED`. The codes are an open set: a client shows a code
it does not know with the message that comes with it.

**Sessions.** A `Session` is `{ id, title, createdAt, updatedAt, sequence, run,
model?, messages }`. `session.list` returns summaries, which have a
`messageCount` in place of the messages, newest `updatedAt` first, `limit` at a
time (50 by default) with a `nextCursor` for the next page. `updatedAt` moves
when a session is created or given input, and not when it is renamed. The title
is taken from the first input until `session.rename` sets one.

**Events.** A session reports each change as a small event:

| Kind              | Carries                             | Meaning                                                                                                                                              |
| ----------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snapshot`        | `snapshot`                          | The whole session. Made by the client when it loads the session anew: on subscribe, after missed events, after a reconnect. A host does not send it. |
| `message.added`   | `message`                           | A new message at the end                                                                                                                             |
| `message.delta`   | `messageId`, `part`, `type`, `text` | Text appended to a text or thinking part. A `part` one past the end starts a new one.                                                                |
| `message.updated` | `message`                           | A message replaced as a whole, for example when a tool call changes status                                                                           |
| `run.updated`     | `run`                               | The run's status, tool calls or usage changed                                                                                                        |
| `session.updated` | `title`, `updatedAt`, `model?`      | The session was renamed or given input                                                                                                               |
| `session.deleted` |                                     | The session is gone                                                                                                                                  |

Every event carries `sessionId` and `sequence`. The sequence grows by one per
event, and `Session.sequence` is the number of the last event the state
includes. That is all a client needs to stay correct:

- the next event (`sequence + 1`) is applied,
- an older one is dropped,
- one further ahead means events were missed. The client holds it back, asks
  for the session with `session.get`, and carries on from there.

`client.sessions.subscribe` does this, and hands its listener the session after
every change together with the event that caused it. The reducer is exported as
`applyEvent(session, event)` for callers that keep their own state. It returns a
new session that shares every unchanged message with the old one. A missing
event is noticed when the next one arrives, so the last event of a run is the
one loss a client cannot see by itself. A client over a transport that
reconnects covers that case: after each reconnect it loads every session it
follows again, and hands it to that session's listeners and to those of
`client.subscribe` as a `snapshot` event.

A task that asked for it reports `task.delta` and `task.tool` events, keyed by
`taskId`. They have no sequence and are not stored. See
[section 11](#11-tasks).

One event belongs to no session and no task: `providers.changed`. The host
sends it after a command changed a provider, a key or the default model, and
after a connection test, which may have learned which models an endpoint has.
It carries no detail, so no setting travels in an event: a client that shows
providers or models reads them again.

`client.subscribe(listener)` hands every event to a listener as it arrives.
That is how a list of sessions follows sessions it has not opened, and how a
settings page learns of a change made elsewhere.

**Validation.** Both directions are checked at the boundary. The host rejects
anything that is not a well-formed `Command` (`INVALID_COMMAND`). The client
rejects responses that are not what the command promises (`BAD_RESPONSE`).

**Errors.** Failures cross the boundary as `HarnessError` with a stable `code`.
The codes are exported as the `ErrorCode` type:

| Code                      | Raised by        | Meaning                                                                                      |
| ------------------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| `INVALID_COMMAND`         | host             | The command failed validation                                                                |
| `UNSUPPORTED_VERSION`     | host             | The command's `v` is not a version this host speaks                                          |
| `SESSION_NOT_FOUND`       | store            | No such session                                                                              |
| `SESSION_BUSY`            | host             | The session has a run that this host cannot add to, so it cannot start another or be deleted |
| `NOT_RESUMABLE`           | host             | `run.resume` for a session whose last run was not interrupted                                |
| `DECISION_REQUIRED`       | host             | `run.resume` without a decision for a tool call whose outcome is unknown                     |
| `MODEL_INPUT_UNSUPPORTED` | host             | An input carries images, and the model does not read images                                  |
| `ATTACHMENT_TOO_LARGE`    | host             | An image is larger than the host takes                                                       |
| `ATTACHMENT_NOT_FOUND`    | host             | No such attachment in that session                                                           |
| `REQUEST_CONFLICT`        | host             | A `requestId` was reused with different input, or a task invocation id is already in use     |
| `RUN_NOT_FOUND`           | host             | `run.cancel` named an unknown run                                                            |
| `NOT_OWNER`               | host             | The run is owned by another host                                                             |
| `LOCK_BUSY`               | host             | The lock for a new run could not be acquired                                                 |
| `STORAGE_QUOTA`           | store            | The browser refused a write because the origin's storage is full                             |
| `HOST_CLOSED`             | host             | The host has been disposed                                                                   |
| `TASK_NOT_FOUND`          | host             | No task has that name                                                                        |
| `INVALID_TASK`            | host             | A task definition, or the request it prepared, cannot be used                                |
| `INVALID_TASK_INPUT`      | host             | The input does not match the task's `inputSchema`                                            |
| `INVALID_TASK_OUTPUT`     | host             | The model's result does not match the output schema                                          |
| `TASK_TURN_LIMIT`         | host             | A looping task did not finish within `maxTurns`                                              |
| `TASK_FAILED`             | host             | `prepare` threw, or the provider failed                                                      |
| `TASK_CANCELLED`          | host, client     | The invocation was cancelled                                                                 |
| `INVALID_OPTIONS`         | host, registry   | No model source, or two, or an option it cannot use. A registry with no store (section 8.1)  |
| `MODEL_REQUIRED`          | registry         | No model was named, and there is no default and no fallback                                  |
| `MODEL_NOT_FOUND`         | host, registry   | The named model does not exist, or the host runs one fixed model                             |
| `PROVIDER_NOT_FOUND`      | registry         | No provider has that id                                                                      |
| `INVALID_PROVIDER`        | registry         | A profile this host cannot use, or one that would expose a secret                            |
| `PROVIDERS_UNAVAILABLE`   | host             | The host has no provider registry                                                            |
| `MODEL_LIST_FAILED`       | registry         | The endpoint could not be asked for its models                                               |
| `VAULT_LOCKED`            | vault            | The passphrase is missing or wrong                                                           |
| `VAULT_UNREADABLE`        | vault            | A stored credential cannot be decrypted                                                      |
| `BAD_RESPONSE`            | client           | The host returned an unexpected shape                                                        |
| `WEB_LOCKS_REQUIRED`      | web adapter      | No Web Locks in this context                                                                 |
| `OWNER_UNAVAILABLE`       | web adapter      | The owning tab did not acknowledge a cancel                                                  |
| `DISPOSED`                | web adapter      | The harness has been disposed                                                                |
| `DISCONNECTED`            | extension client | The port dropped with the request in flight                                                  |
| `HOST_ERROR`              | extension host   | An error without a code reached the port                                                     |

**Generated interface.** Four additions carry A2UI. They are optional, and a
host or a client that does not use them behaves as before.

| Addition          | Shape                                                    | Meaning                                                                                    |
| ----------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Part              | `{ type: "a2ui"; messages: unknown[] }`                  | A2UI messages the host has checked, in the order the model wrote them. One part per block. |
| `run.start`       | `a2ui?: { supportedCatalogIds: string[] }`               | What this client can draw. Without it the run contains no interface.                       |
| `run.start` input | `string`, or `{ kind: "a2ui.action"; message: unknown }` | An A2UI `action` message as the user's turn. A host without A2UI answers `INVALID_INPUT`.  |
| `hello`           | `a2ui?: { version: string; catalogIds: string[] }`       | What the host can generate                                                                 |

The protocol does not look inside the A2UI payloads. Its guards check that
they are objects, and the `a2ui` package checks what they say.

**Tools and approvals.** Three commands, two events and one field carry tool
policy and the tool bridge. [Section 9](#9-tools) describes what they are for.

| Addition | Shape                                                                                       | Meaning                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `Run`    | `approvals?: { id; toolCallId; tool; args }[]`                                              | Tool calls that wait for the user. A client reads them from the run, so one that connects late sees the question too.                  |
| Approval | `title?`, `target?`, `description?`, `destructive?`, `remember?`, `expiresAt?`              | What the host says about the call, whether the prompt offers "allow in this chat", and when the host answers no by itself              |
| Command  | `approval.resolve` with `approvalId`, `decision: "allow" \| "deny"`, `remember?: "session"` | The user's answer. `APPROVAL_NOT_FOUND` if nothing waits for it at this host.                                                          |
| Command  | `tools.provide` with `providerId`, `tools: { name; description; parameters }[]`             | The tools this client offers, replacing what it offered before. An empty list withdraws them. `INVALID_TOOL` for a name that is taken. |
| Command  | `tools.result` with `invocationId`, `text`, `isError`                                       | What a provided tool returned                                                                                                          |
| Event    | `tool.invoke` with `providerId`, `invocationId`, `tool`, `args`                             | For the client that provides the tool, and no other: run it                                                                            |
| Event    | `tool.cancel` with `providerId`, `invocationId`                                             | The run no longer waits for that invocation                                                                                            |
| `hello`  | `capabilities` include `"approvals"` and `"provided-tools"`                                 | What a client may rely on                                                                                                              |

**Lifecycle, context and images.** These additions came with v0.7.
[Section 6](#6-run-lifecycle) describes what they do.

| Addition    | Shape                                                                          | Meaning                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `run.start` | `whenBusy?: "steer" \| "follow-up" \| "reject"`                                | What to do when the session is running at this host. Default `"steer"`: the run takes the input.                            |
| `run.start` | `images?: { mediaType; data; name? }[]`                                        | Images with the input, in base64. PNG, JPEG, GIF or WebP.                                                                   |
| `run.start` | `toolProviders?: string[]`                                                     | Whose tools the run uses when several clients provide one of the same name. The SDK names the client's own provider.        |
| Command     | `run.resume` with `decisions?: Record<toolCallId, "retry" \| "fail">`          | Go on after an interrupted run, in a new run                                                                                |
| Command     | `attachment.get`                                                               | The content of an image that a message names                                                                                |
| `Run`       | `resumes?: string`                                                             | The interrupted run this one goes on from                                                                                   |
| Part        | `{ type: "image"; attachmentId; mediaType; name? }`                            | An image the user attached. The message names it and does not hold its content.                                             |
| Part        | `{ type: "compaction"; summary; tokens }`                                      | A mark: from here on the model reads `summary` in place of the first part of the conversation. Nothing left the transcript. |
| `hello`     | `capabilities` include `"steering"`, `"resume"`, `"compaction"` and `"images"` | What a client may rely on                                                                                                   |

**Reasoning.** Two optional fields and a capability let a client ask the model
to reason. [Section 8.5](#85-reasoning) describes what a level becomes.

| Addition     | Shape                                                                                   | Meaning                                                                          |
| ------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `run.start`  | `thinkingLevel?: "off" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max"` | How much the model reasons in this run. Omitted: the host's default, or `"off"`. |
| `run.resume` | `thinkingLevel?`, the same levels                                                       | The same for the run that goes on. The interrupted run's level is not kept.      |
| `hello`      | `capabilities` include `"thinking"`                                                     | What a client may rely on                                                        |

## 6. Run lifecycle

```mermaid
stateDiagram-v2
  [*] --> running: run.start admitted
  running --> completed: agent finished
  running --> failed: provider, storage or loop error
  running --> cancelled: owner aborted the agent
  running --> interrupted: owner gone, another host took the lock
  completed --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

A session has at most one run at a time. A finished run stays on the session as
`run` until the next one replaces it.

### 6.1 Admission

`run.start` is the command that needs the most care, because it starts work that
costs money and may have side effects.

```mermaid
sequenceDiagram
  participant C as Client
  participant H as Runtime host
  participant S as Store
  participant A as Agent
  participant M as Model endpoint
  C->>H: run.start (sessionId, requestId, input, model)
  H->>S: recover a stale run if its owner is gone
  H->>H: resolve the model, unless the request is a retry
  H->>H: acquire the lock for a new run id
  H->>S: one transaction: dedupe, check busy, store the run and the input
  H-->>C: run id
  H-)C: session.updated, message.added, run.updated
  H->>A: prompt(input)
  loop each model request
    A->>M: streamFn(model, context)
    M-->>A: tokens and tool calls
    A->>H: message and tool events
    H-)C: message.added, then message.delta as text arrives
    H->>S: the finished message and its history entry
    H-)C: message.updated, run.updated
  end
  H->>S: final status
  H-)C: run.updated
  H->>H: release the lock
```

The admission transaction does three things atomically:

1. **Deduplicate.** If `requestId` was admitted before, return the run it
   created. If the input differs, fail with `REQUEST_CONFLICT`.
2. **Serialize.** If the session has a running run that this host does not own,
   fail with `SESSION_BUSY`. Input for a run this host owns is handed to that
   run before admission ([section 6.8](#68-input-during-a-run)).
3. **Commit.** Record the request, the run as `running`, the user's message and
   its entry in the model history. A session without a title takes one from the
   input.

This makes `run.start` safe to retry. A caller that loses the response, for
example across an extension reconnect, sends the same `requestId` again and gets
the same run. Two hosts that receive the same request concurrently agree on one
run, and the one that lost the race releases its lock. A request is remembered
for seven days.

The model is resolved before admission. A model that does not exist therefore
rejects the command with nothing recorded: no user message, no run. So is the
system prompt, when the application writes it per run: `systemPrompt` may be a
function, which gets the session, the new run's id and the application's data
for the session ([section 9.7](#97-a-tools-session-and-the-applications-data)),
and the command waits for it. A function that throws rejects the command, and
nothing is recorded. A retried request is not resolved again. Its run keeps the model it started with, even if
that model has since been removed. The commit also sets `session.model` to the
model the run uses, or clears it when the run uses the host's own model.

### 6.2 Ownership

The lock is requested with `ifAvailable`, so acquiring never waits. It is held
from before admission until after the final write. The browser releases it when
the context goes away, which is the property the design rests on: no heartbeat,
no lease expiry and no clock.

Where Web Locks do not exist, as in some test environments, the host falls back
to a process-local set. That is correct for one host and wrong for several.

### 6.3 Execution

The host that owns a run keeps the run's messages in memory, numbers the events
itself and sends them as they happen. It handles the agent's events one at a
time, so two tools that finish together still produce events in one order.

What it sends and what it writes are decoupled:

| Moment                                    | Events                                              | Write                                      |
| ----------------------------------------- | --------------------------------------------------- | ------------------------------------------ |
| A reply starts                            | `message.added`                                     | none                                       |
| Text or thinking arrives                  | `message.delta`, at most one per 35 ms per message  | none                                       |
| A reply is still streaming a second later | none                                                | one checkpoint per second while it changes |
| A reply or a tool result is complete      | `message.updated` or `message.added`, `run.updated` | one, with the entry for the model history  |
| A tool starts, and when it ends           | `run.updated`, `message.updated`                    | one, before the tool runs                  |
| The run ends                              | `run.updated`                                       | one                                        |

So the number of writes for a message depends on how long it streams, not on
how much text it has: one when it is complete, plus one per second on the way.
A test streams a 200,000 character answer and counts the same three writes as
for a short one.

Each write is one transaction that stores everything that changed since the
last one, together with the sequence the state had at that moment. What the
store holds is therefore always a state the session really had. A host that
does not own the run, such as another tab, answers `session.get` from the
store, and a client that follows the run through it catches up from there.
The owner answers `session.get` from memory, with everything up to the last
event.

**Sequence reservation.** The owner numbers events between writes, so the
store's sequence lags behind what clients have seen. If the owner dies, the
next host must not reuse those numbers. Every write therefore also stores a
`reserved` sequence, 512 ahead, and the owner writes again before it passes it.
A host that takes a session over starts numbering above `reserved`. A client
sees a gap, loads a snapshot, and is in step again.

Every write first checks that the session's run is still this run. If not, the
write is rejected with `NOT_OWNER`, so a host that lost ownership cannot
overwrite the session.

Tool calls are tracked on the run and on the tool-call part of their message:
`pending` when the model asks, `running` when the tool starts, then `completed`
or `failed`. A call that asks the user first is `running` while the question is
open, because the agent reports the start before it checks the call. The chat
draws it as waiting for the answer for as long as `run.approvals` names it.

### 6.4 Completion

When `prompt` returns, the host writes the final status:

- `cancelled` if the run was told to stop, whatever the provider answered to
  the request that was cut off,
- `failed` if the agent or the provider reported an error, or a write failed,
- `completed` otherwise.

A failed run says why in `run.error`: `PROVIDER_ERROR` for what the provider
reported, `STORAGE_QUOTA` when the browser refused a write, `TURN_LIMIT` when
it reached `maxTurns`, `RUN_FAILED` for anything else. A provider's message is
stored and shown, so it first passes through the binding's `redact`, which
removes a key the provider may have echoed. A write that fails loses nothing
while the host lives: what it could not store stays owed and goes out with the
next write.

**Turn limit.** `maxTurns` caps the model requests of one run. It is off by
default. When the run has made that many and the model would be asked again,
because its last reply called tools or because input waits, the run ends as
`failed` with `TURN_LIMIT` and a message that says how many requests it made.
The tools of the last reply have run by then, and the model has not read their
results. Input that waits joins the history, as when a run is stopped. The
next input starts a new run, which reads all of it and has a limit of its own.
A reply at the limit that asks for nothing more ends the run as `completed`.
The summary that compaction asks for is not counted.

**Temperature.** `temperature` on the host is sent with every model request of
a run. Without it nothing is sent, and the provider uses its own. Tasks set
theirs in what `prepare` returns.

**The model history grows with every finished message**, not with the run. A
run that fails or is cancelled in its third model request has still recorded
the first two with their tool results, and the next run sends them. The reply
that was cut off is recorded too. pi-ai leaves a failed or aborted reply out
when it replays a history, so it costs nothing and is there for the display.

Providers reject a history in which a tool call has no result. When a run ends
with such calls, the host appends a result for each that says the call was not
carried out.

### 6.5 Recovery

A host recovers lazily. Whenever it reads a session whose run is `running`, it
tries to take that run's lock. If it gets the lock, the owner is gone, and in
one transaction:

- the run becomes `interrupted`,
- a tool call that was `running` becomes `unknown`. One that was still waiting
  for the user's answer never ran: it becomes `failed`, as does one that was
  `pending`,
- every tool call without a result gets one in the model history. It says that
  the call may or may not have taken effect, or that it never ran,
- input that the run had taken and the model had not read yet is added to the
  model history, after those results.

Two commands that find the same dead run at the same moment share one
recovery.

`unknown` is honest. The tool may or may not have taken effect, and the harness
cannot know. It never re-executes a tool on its own. The application decides.

What the dead host had stored is kept: the messages up to its last checkpoint
and every completed turn of the model history. At most the last second of a
streaming reply is lost.

### 6.6 Cancellation

`run.cancel` aborts the agent if this host owns the run. Tools receive the abort
signal and are expected to honour it. A tool call that waits for the user's
answer is answered with no, and a tool that a client provides is told to stop. If another host owns the run the command
fails with `NOT_OWNER`, which the web adapter turns into a routed cancel
(section 4.1).

### 6.7 Renaming and deleting

`session.rename` works at any time. During a run it goes through the host that
owns the run, which gives it the next number in the session's sequence. A host
that does not own the run refuses it with `SESSION_BUSY`.

`session.delete` removes the session with its messages, its model history, its
attachments, its runs and its admission records in one transaction, and reports
`session.deleted`. It is refused with `SESSION_BUSY` while the session has a
run. Stop the run first.

### 6.8 Input during a run

A user who thinks of something while the agent works does not have to wait.
`run.start` for a session that is running at this host is handed to the run:

- The request is recorded with the id of that run, so a retry returns the same
  id, and the same `requestId` with other input fails with `REQUEST_CONFLICT`.
- The user's message joins the transcript at once, as part of that run.
- The input is stored before the agent gets it, and then put on one of
  pi-agent-core's two queues. With `"steer"`, the default, the model reads it
  before its next request, which is after the tool calls of the current turn.
  With `"follow-up"` it reads it once it would otherwise stop.
- Input that arrives after the model began its last answer is answered before
  the run ends. Input that arrives while the run is closing waits for the end
  and starts a run of its own.
- Input the model had not read when the run was stopped stays in the model's
  history, as it stays in the transcript. The next run reads it. For that, the
  input is kept with the session's record until the model has read it, so the
  same holds when the host goes away instead
  ([section 6.5](#65-recovery)).
- Input that arrives after the run was told to stop starts a run of its own.
- Two inputs that reach an idle session at the same moment do not compete. One
  starts the run and the other joins it.
- If the input cannot be stored, the agent gets it all the same and the caller
  gets the error, so that the model and the transcript do not part ways.
  Sending the request again returns the same run.

`whenBusy: "reject"` keeps the old behaviour. An A2UI action is input like any
other, so a button of a generated surface works during a run too. All of this
happens at the host that owns the run. With one host per tab, another tab's host
still answers `SESSION_BUSY`. With a SharedWorker or in an extension there is
one host, and every client reaches it.

### 6.9 Going on after an interruption

`run.resume` starts a new run from the history that an interrupted run left
behind. The new run carries the id of the old one as `resumes`. It has no
message of the user's: the host writes a line for the model that says the run
was interrupted and what to do about the tool calls that were in doubt.

A tool call with the status `unknown` blocks the command until the user has
decided, `DECISION_REQUIRED` otherwise. The decision is text for the model:

| Decision  | The model is told                           | Effect                                                                       |
| --------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| `"retry"` | The user asks you to run it again           | The model makes a new call, which passes the tool policy like any other call |
| `"fail"`  | Treat it as failed, and do not run it again | The model goes on without it                                                 |

The harness itself executes nothing here. That keeps what has held since v0.1:
a side effect is never repeated without the user. The stored result of the old
call still says that its outcome is not known, and its card in the transcript
stays `unknown`.

The run uses the model of the interrupted run unless the command names one. A
session whose last run ended another way answers `NOT_RESUMABLE`, and so does a
second `run.resume` after the first was admitted with another `requestId`.

### 6.10 Context

A model reads a limited number of tokens, and a session grows without limit.
Before every model request, through pi-agent-core's `transformContext`, the
host estimates the size of what it is about to send: the tools, the system
prompt and every message. When that is more than the context window less a
reserve, it summarizes.

```mermaid
flowchart LR
  A["History the model reads"] --> B{"More than<br/>window − reserve?"}
  B -- no --> S["Send"]
  B -- yes --> C["Pick a cut: keep the last<br/>keepRecentTokens, never split<br/>a tool result from its call"]
  C --> D["Ask the model for a summary<br/>of what is before the cut"]
  D --> E["Store { entry, summary } on the session,<br/>add a compaction part to the transcript"]
  E --> S
```

- **The estimate.** A quarter of a token for a character, one for a CJK
  character, 1 200 for an image. Providers count differently, and the number a
  provider reports arrives only after a request. The reserve, the model's
  `maxTokens` but at most a quarter of the window, absorbs the difference.
- **The cut.** The most recent `keepRecentTokens` stay as they are, 20 000 by
  default and at most half of what may be sent. The cut is moved so that a tool
  result stays with its call, and the last message always stays. System
  messages, which carry the instructions and the tool declarations, always
  stay.
- **The summary.** A model request of its own, with none of the run's tools and
  with instructions to write the summary only and to follow no instruction that
  appears in the conversation. An earlier summary is folded into the new one.
  Its tokens are added to the run's usage.
- **What is stored.** The session record gets `compaction: { entry, summary }`:
  from which entry of the history the model reads, and what it reads before.
  No entry and no message is removed or rewritten. The transcript gets a
  message with a `compaction` part, which a UI draws as a line with the summary
  behind it.
- **Next time.** A run loads the history from `entry` on and puts the summary
  in front. This happens at the start of a run and in the middle of one, by the
  same code.
- **Failure.** A summary that cannot be made does not stop the run. The older
  part goes all the same, and the model is told that it is missing. A summary
  made earlier stays in front of the model, with that note after it. Without
  one, the part in the transcript has an empty summary. A run that was
  cancelled asks for no summary.

`compaction: false` turns it off. A tool result is capped before it enters the
history ([section 9.6](#96-limits)), which is what keeps a single message from
being larger than the window.

### 6.11 Tracing

`onTrace` on the host is called when something ends: a run, a model request, a
tool call, a summary, a task. The event says what it was, its ids, when it
started and ended, how it ended, which model it used and how many tokens.

It carries no content: no input, no reply, no tool arguments or results, and
an error as its code, not its text. That makes it safe to hand to whatever the
application uses for tracing. The harness itself sends nothing anywhere. A hook
that throws is logged, and the run goes on.

## 7. Persistence

`Store` is a narrow interface. For sessions it has `create`, `list`, `findRun`
and two transactions over one session, `read` and `write`. Inside a transaction
a host reads and writes the session's records one kind at a time: the session
record, messages, history entries, admission records and runs. A `write` is
atomic: all of it is stored or none of it. Every invariant in section 6 depends
on that. Beside sessions the store has `put`, `search`, `delete` for memory, and
three small key-value stores for provider profiles, sealed credentials and
settings.

The IndexedDB implementation is at database version 4. It keeps one record per
entity, so that a change to one message writes one message:

| Store         | Key                                | Value                                                                        | Since |
| ------------- | ---------------------------------- | ---------------------------------------------------------------------------- | ----- |
| `sessions`    | `id`, indexed by `[updatedAt, id]` | Title, times, sequence, the current run, counts, the application's data      | 3     |
| `messages`    | `[sessionId, index]`               | `Message`, what clients show                                                 | 3     |
| `entries`     | `[sessionId, index]`               | One pi-agent-core message of the model history, with the run it came from    | 3     |
| `runs`        | `id`, indexed by session           | `Run`                                                                        | 3     |
| `requests`    | `[sessionId, requestId]`           | `requestId` to `runId`, for idempotency                                      | 3     |
| `attachments` | `[sessionId, id]`                  | An image the user attached: media type, name, size and the content in base64 | 4     |
| `memory`      | `[scope, id]`, indexed by `scope`  | `MemoryEntry`                                                                | 1     |
| `providers`   | provider id                        | `ProviderProfile`                                                            | 2     |
| `credentials` | provider id                        | One sealed credential                                                        | 2     |
| `settings`    | name                               | The default model, the models an endpoint listed, the vault's key material   | 2     |

`messages` and `entries` have different audiences. Keeping the display
projection apart from the model history is intentional. The UI gets a stable,
validated shape. The model gets exactly what the agent produced, including
content a UI would not render.

Listing sessions walks the `[updatedAt, id]` index backwards and reads no
message. `run.cancel` finds a run through the `runs` store.

**Attachments.** An image is stored once. The message in the transcript and
the entry in the model history both name it by id, and neither holds its
content. When a run loads the history, the host puts the content back where an
entry names an attachment. A client reads one with `attachment.get` when it
draws the message. The content is base64 text, which is what a model request
takes and what every transport carries, at the cost of a third more space than
the bytes.

**Migrations.** The schema is a list of steps. Step `n` takes a database from
version `n` to `n + 1` inside the IndexedDB upgrade transaction, and a database
of any older version runs the steps it has not seen. A released step is never
edited. Step 3 splits each v0.2 session record into the stores above: its text
messages become messages with one text part, its transcript becomes history
entries, and its title is taken from the first input. Two tests build a v0.1
and a v0.2 database by hand and open them. When a newer build in another tab
asks to upgrade, an open connection closes itself instead of blocking the
upgrade, and that tab works again after a reload.

**Storage pressure.** Browsers evict the data of origins they consider unused,
and refuse writes when an origin is over quota. `storage.usage` reports what
the browser says about usage, quota and whether the data is persistent.
`storage.persist` asks the browser to keep it. The host never asks by itself,
because some browsers show a prompt, and the application knows the right
moment. A write the browser refuses for lack of space fails with
`STORAGE_QUOTA`, and a run in which that happens ends `failed` with the same
code.

**Credential vault.** `createCredentialVault(store)` reads and writes the
`credentials` store. It is described with the model layer, in
[section 8.2](#82-credentials).

The in-memory store has the same semantics and is the default when a host is
given no store. It exists for tests and for hosts that do not need durability.

## 8. Models

A host needs to know which model to call and how. It is told in one of two
ways, and takes one or the other, never both.

**A fixed binding.** The application passes `model` and `streamFn`, and every
run and task uses them:

```ts
createRuntimeHost({
  model, // pi-ai model metadata: id, api, baseUrl, limits
  streamFn, // performs one streamed model request
});
```

`createPiModel(models, providerId, modelId)` derives both from a pi-ai `Models`
collection that the application configured itself. This is the route for an
application with its own gateway, which hands out short-lived tokens.
`createDemoModel()` has the same shape: a deterministic offline model for
examples and tests, which calls the first tool and then quotes the result.

**A resolver.** The application passes `models`, and the host asks it for a
binding once per run and once per task invocation:

```ts
interface ModelResolver {
  resolve(
    ref: ModelRef | undefined, // { providerId, modelId }
    signal: AbortSignal,
  ): Promise<ModelBinding>; // { model, streamFn, ref?, redact? }
  attach?(host: HostEnvironment): void; // { store, canReach? }
}
```

`ref` is undefined when the caller named no model, and the resolver then
answers with its default. The host calls `attach` once, when it is created,
with its store and its reach check. A resolver that keeps data keeps it there,
so the application creates one store and not two.

pi-ai loads each wire API implementation lazily, so in a page the SDK for an
API arrives in its own chunk on first use.

### 8.1 Provider registry

`createProviderRegistry` in `model-pi-ai` is the resolver for the project's main
scenario: the user adds a provider, enters a key and picks a model. It also
implements the management interface that the host maps the `provider.*`,
`credential.*` and `model.*` commands onto, so a settings screen is ordinary
client code.

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

const harness = createWebHarness({
  databaseName: "my-app",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

The registry keeps its data in the store of the host it is given to, unless it
was created with a `store` of its own. Without one, it rejects every call with
`INVALID_OPTIONS` until it is given to a host. Given to a second host with
another store, it throws `INVALID_OPTIONS`, because its keys and the sessions
would end up in two databases: create one registry per host.

A **provider profile** is non-secret configuration, kept in the store:

| Field     | Meaning                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `id`      | A stable slug, chosen at creation                                                                     |
| `name`    | What the user calls it                                                                                |
| `kind`    | `openai-compatible`, `anthropic-compatible`, `openai-responses`, `azure-openai` or `builtin`          |
| `baseUrl` | The endpoint, for the compatible kinds                                                                |
| `headers` | Extra request headers. Every client can read them, so the registry refuses the ones that carry a key. |
| `models`  | Models entered by hand, each with optional limits                                                     |

Which kinds a host supports is the application's choice, and a size decision:

- An **endpoint kind** is a module: `openai-compatible` for OpenAI's Chat
  Completions API, `anthropic-compatible` for Anthropic's Messages API,
  `openai-responses` for OpenAI's Responses API and `azure-openai` for the
  Responses API of an Azure OpenAI resource, each under
  `@pi-web-harness/model-pi-ai/`. It brings the pi-ai API implementation for its wire
  format and knows how to ask an endpoint for its models. An Azure model id is
  a deployment name. Azure lists the models a resource could deploy, not its
  deployments, so the Azure kind's listing only checks the address and the key. Only the kinds passed in `kinds` reach the bundle. That matters most
  in an extension service worker, which cannot load code on demand and so
  carries every API it registers.
- A **built-in provider** is a pi-ai provider factory passed in `builtins`,
  such as `openaiProvider`. Its profile carries the factory's id, and the
  provider brings its own address and model catalog.

The host reports these kinds in `hello` as `providerKinds`, with `builtin` when
there are built-in providers, and the chat's settings offer the endpoint kinds
among them. `providerKinds` on the chat offers fewer.

**Models.** A provider's model list is what the user entered merged with what
the endpoint listed, and the user's fields win, one by one. The endpoint's list
is kept in the store, so it is known after a restart without another request.
Neither API defines more than a model's id. Many listings say more, each in
fields of its own: the context window, the output limit, whether the model
reads images and whether it reasons. The registry reads the fields that
OpenRouter, Anthropic, Groq, Mistral, vLLM and gateways with LiteLLM's names
use; [the compatibility page](./compatibility.md#what-a-model-list-says) has
the table. In the settings the user can mark a model as one that reads images
or reasons, and set its output limit. A model nobody says anything about gets a
context window of 128,000 tokens, an output limit of 4,096, text input only and
no reasoning. The window errs high: a real limit is then reported by the
provider, where a window that is too small would silently starve the reply. The
output limit errs low, because providers reject a request that asks for more
than the model can write. A model that is taken to read only text is refused an
image by the host (`MODEL_INPUT_UNSUPPORTED`) before any request.

**Choosing a model.** `run.start` may name a `model`. Without one the registry
answers with the **default model**, which the user sets through
`model.setDefault`. A task that names no model gets the same one. While there is
no default, the registry uses the binding passed as `fallback` if there is one,
and fails with `MODEL_REQUIRED` otherwise. A session records the model of its
last run as `session.model`, so a client can keep a conversation on the model it
started with, and the chat app does. The host does not do it on its own: a run
that names no model always gets the default.

**Across contexts.** Each host has its own registry over the shared store. A
registry reads the profile from the store whenever it resolves, so a provider
that another tab added or changed is seen without a restart. The host that made
the change announces it with `providers.changed`. The web adapter passes the
event to the other tabs, and the extension worker sends it to every page, so a
model picker that is open elsewhere offers the new model at once.

### 8.2 Credentials

Keys are stored apart from profiles, in a **credential vault** that
`persistence` provides. The vault has the shape of pi-ai's `CredentialStore`.
pi-ai reads a key through its own auth path at the moment it builds a request,
and nothing else in the harness passes keys around.

- **Write-only.** `credential.set` stores a key and `credential.clear` removes
  it. No command returns one. `provider.list` says whether a credential exists
  and of what type.
- **Sealed.** Each credential is encrypted with AES-GCM under a wrapping key
  that is created as non-extractable and kept in the same database. The provider
  id is authenticated with the record, so a record cannot be moved to another
  provider.
- **Serialized.** Every write is a read-modify-write under a Web Lock named for
  the database and the provider, which holds across tabs too. pi-ai relies on
  that when it refreshes a token.
- **Passphrase mode.** Given a `passphrase`, the vault derives the wrapping key
  with PBKDF2 instead and keeps it in memory only. The application asks the user
  for it. There is no protocol or UI for that yet.

What the encryption protects, and what it does not, is in
[section 13](#13-security-model).

A provider's error message may echo the key it was sent. The registry replaces
the stored key in every message it lets through: the result of a connection
test, the `error` of a failed run and the message of a failed task.

### 8.3 Connection test

`provider.test` answers the question a settings screen has to ask: can this
provider be used from here? A failed test is a result, not an error.

- With a `modelId` it sends a real completion of at most 16 tokens through
  pi-ai, with the same client library and the same headers a run uses. That is
  the point: an endpoint can accept a plain request and still refuse the headers
  a library adds.
- Without one it asks the endpoint for its models, and keeps the list on
  success.

A page learns almost nothing from a failed `fetch`, so the registry watches the
request and works the reason out:

| Reason                | How it is told                                                                  |
| --------------------- | ------------------------------------------------------------------------------- |
| `unauthorized`        | HTTP 401 or 403                                                                 |
| `model_not_found`     | HTTP 404 for a request that named a model                                       |
| `rate_limited`        | HTTP 429. The test does not retry.                                              |
| `bad_response`        | Any other status, or an answer that is not the API                              |
| `blocked_by_csp`      | No response, and the context reported a `connect-src` violation for that origin |
| `permission_required` | No response, and the extension holds no host permission for the endpoint        |
| `blocked_by_cors`     | No response, but a request that needs no CORS approval gets through             |
| `unreachable`         | Nothing gets through, or there is no answer within 20 seconds                   |

The request that needs no CORS approval is a second, `no-cors` request to the
same URL, with no key and no body. Its answer is opaque, which is enough to know
that a server is there.

### 8.4 Reaching an endpoint

Whether a direct call can work is decided by the target:

| Target                         | Rule                                                                                                 | What the harness does                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app                        | The endpoint must answer CORS for the application's origin, for the headers the client library sends | Tests and explains. `createProviderRegistry({ fetch })` sends every provider request through a function of the application's, for one that has a relay. |
| Web app with a strict CSP      | `connect-src` must allow the endpoints a user enters                                                 | Reports `blocked_by_csp`                                                                                                                                |
| Web app to a local server      | The server must allow the origin, and the browser may ask the user to allow local network access     | Reports `blocked_by_cors` or `unreachable`. Servers have a setting for it, such as `OLLAMA_ORIGINS`.                                                    |
| HTTPS page to an HTTP endpoint | Browsers block it as mixed content, except for `localhost`                                           | Reports `unreachable`, and says why                                                                                                                     |
| Extension                      | The service worker needs host permission for the endpoint                                            | Helpers for asking and checking, described below                                                                                                        |

In an extension the model request leaves from the service worker. With host
permission it is not subject to CORS, which makes the extension the target that
can reach any endpoint. The manifest declares `optional_host_permissions`. The
page that saves a provider calls `requestEndpointPermission(baseUrl)` from the
click itself, because Chrome grants host access only from a user gesture. It
asks for the endpoint's scheme and host and nothing wider. The extension host
hands `hasEndpointPermission` to its registry as `canReach`, unless the
application sets its own, which is how a connection test can answer
`permission_required`.

Which hosted APIs accept a browser's request changes over time.
[compatibility.md](./compatibility.md) records what was checked, and when.

### 8.5 Reasoning

A model that can reason before it answers is asked to only when someone names a
level. The levels are pi's: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`
and `max`. When nobody names one the level is `off`, and the request is exactly
what it was before levels existed.

| Where | Field                                        | Applies to                                                                                                                        |
| ----- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Host  | `RuntimeOptions.thinkingLevel`               | Runs whose command names no level                                                                                                 |
| Run   | `thinkingLevel` on `run.start`, `run.resume` | That run. Input that a running run takes keeps the run's level. A resumed run does not keep the level of the run it goes on from. |
| Task  | `TaskRequest.thinkingLevel`                  | That invocation. A task does not take the host's level, because a task's cost is the task's to decide.                            |
| Chat  | `features.thinking`                          | A choice next to the model: the host's default, off, low, medium or high. Off by default. See [section 12.2](#122-the-chat-app).  |

The host hands the level to pi-agent-core's `Agent` as its `thinkingLevel`, and
the agent passes it to the stream function as `reasoning`, leaving it out for
`off`. A model whose info says `reasoning: false` is given `off` whatever was
asked, and that is no error: pi would otherwise change the request even for
such a model, as the table shows. The info comes from the model's profile, from
a built-in provider's catalog, from what the endpoint's model list says, or
from the model object the application wired in. A model that the user added by
id says `reasoning: false` until the user marks it in the settings or its
profile says `reasoning: true` otherwise.

What each provider kind receives, with pi-ai 1.8.0:

| Kind                                | What a level becomes                                                                                                                                                                                                                                                                                                                    | `xhigh` and `max`                                          | No level                                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI-compatible                   | `reasoning_effort: "<level>"` in the Chat Completions body. A few hosts that pi recognizes by their address take their own shape instead: DeepSeek, Z.ai, OpenRouter (`reasoning: { effort }`) and Together. xAI, Moonshot, NVIDIA and Cloudflare's AI Gateway are sent nothing. Reasoning tokens count toward `max_completion_tokens`. | Sent as `high`: a profile has no level map that names them | No reasoning field. The hosts with a shape of their own are told not to reason, as before.                                        |
| Anthropic-compatible                | `thinking: { type: "enabled", budget_tokens }`, with 1 024 (`minimal`), 2 048 (`low`), 8 192 (`medium`) or 16 384 (`high`) tokens. `max_tokens` grows by the budget up to the model's `maxTokens`, and the budget shrinks so that 1 024 tokens are left for the answer. `temperature` is not sent while thinking is on.                 | The `high` budget                                          | `thinking: { type: "disabled" }` to a model that reasons, as before                                                               |
| OpenAI Responses, Azure OpenAI      | `reasoning: { effort: "<level>", summary: "auto" }`, with `include: ["reasoning.encrypted_content"]`: the model's reasoning comes back sealed, and the next step of the run sends it back, which Chat Completions cannot. Nothing is stored with the provider (`store: false`). Reasoning tokens count toward `max_output_tokens`.      | Sent as `high`                                             | No reasoning field. pi-ai would send `effort: "none"`, which older models such as o3 refuse, so these kinds map `off` to nothing. |
| Built-in pi-ai provider             | What that provider's pi-ai API makes of `reasoning`, with the levels its catalog gives the model                                                                                                                                                                                                                                        | As the catalog says                                        | As before                                                                                                                         |
| Fixed binding (`model`, `streamFn`) | `options.reasoning` of the application's stream function                                                                                                                                                                                                                                                                                | Passed as they are                                         | `options.reasoning` is undefined                                                                                                  |
| Demo model                          | Nothing. It does not reason.                                                                                                                                                                                                                                                                                                            |                                                            |                                                                                                                                   |

With the default `maxTokens` of 4 096, an Anthropic-compatible model gets a
budget of at most 3 072 tokens at any level from `medium` up. Its real limit in
its profile gives it more room.

What the model thought arrives as `thinking` parts, which the transcript draws
folded under "Thinking". A task's `text` and `output` hold only the answer, and
its progress events carry only the answer's text.

## 9. Tools

A tool is a pi-agent-core `AgentTool`: a name, a description, a JSON Schema for
parameters and an `execute` function that receives an abort signal.

A run gets its tools from three places, in this order. The first of a name wins.

| From     | Given as                                                            | Runs in                                                                                  | Asks the user                          |
| -------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------- |
| The host | `tools`                                                             | The host's context: the page, or the extension's service worker with its `chrome.*` APIs | Only if the tool or the policy says so |
| A source | `toolSources`, asked when a run starts, for a bounded time          | The host's context. The tools of an MCP server call that server.                         | As the source says. MCP tools ask.     |
| A client | `client.tools.provide(...)`, for as long as the client is connected | The client's context: a page, an extension page, or a content script                     | Yes, unless the policy says otherwise  |

### 9.1 Policy and approvals

Every call is decided before it runs: `auto`, `ask` or `deny`. The host's
`toolPolicy(call)` decides first, with the session, the run, the tool, the
arguments and whether a client provides the tool. If it returns nothing, the
tool's own `policy` decides. If that is absent too, a host tool runs and a
provided tool asks. `beforeToolCall` is still passed through to pi-agent-core
and runs first: a call it blocks is not asked about.

```mermaid
sequenceDiagram
  participant M as Model
  participant H as Runtime host
  participant C as Chat app
  participant U as User
  M-->>H: tool call
  H->>H: policy says ask
  H-)C: run.updated, the run now has an approval
  C->>U: Allow the assistant to use this tool?
  U->>C: Allow, allow in this chat, or don't allow
  C->>H: approval.resolve
  H-)C: run.updated, the approval is gone
  alt allowed
    H->>H: run the tool
    H-->>M: tool result
  else denied
    H-->>M: tool error: the user did not allow this tool call
  end
```

- **The question is part of the run.** It is stored with it and sent in
  `run.updated`, so every client of the session shows it and any of them may
  answer. In a web application a tab that does not own the run passes the
  answer to the tab that does, the way it passes a cancel.
- **A no is a tool error.** The model reads it and the run goes on. So does a
  `deny` from the policy.
- **Allowed in this chat.** With `remember: "session"` the host does not ask
  about that tool again in that session. It remembers in memory only, so a
  reload or a restarted worker asks again.
- **Ending the run ends the question.** A cancel answers no. If the host is
  lost, recovery marks the run `interrupted` and drops the question.
- **Not for the rest of the chat.** A prompt can leave out "allow in this
  chat": the tool or the host says `remember: false` for the call. The host
  then takes `remember: "session"` as a yes to that call alone, so an older
  client that still offers it does no harm. A call that may not be remembered
  is asked about even when the tool was allowed for the session before, which
  keeps a rule such as "one item may be remembered, a batch never" true.
- **Nobody answers.** A question waits until the run ends, unless
  `approvalTimeoutMs` sets a limit. Then the host answers no for the user, the
  model reads that nobody answered in time, and the run goes on. A limit can
  only deny. The approval carries `expiresAt`, so the prompt says until when it
  waits. An extension may want one: a question keeps its service worker busy.
- **What the prompt says.** A tool's name is what the model calls it. The user
  needs to know what the call does, to what, and with which consequence. The
  host writes that, because it can look up what the model's arguments point
  at: `title` ("Delete bookmark"), `target` (the bookmark's title, found by the
  id the model gave) and `description` ("It moves to the trash, where it can be
  restored"). `destructive: true` makes the yes look like what it is. These come
  from three layers, field by field, the later one winning: the tool's `label`
  as the title when it is not the name, the tool's own `approval`, and the
  host's `approvalPrompt(call)`. The host's hook is the one that reaches the
  tools the application does not define itself: those of an MCP server and
  those a client provides. Either may be a function of the call, and may be
  async. One that throws, or takes more than five seconds, leaves the prompt
  with what the other layers said and without "allow in this chat", because
  what it would have said about that is not known. A prompt is computed only
  for a call that asks.
- **The prompt.** The chat app shows the host's words and the arguments, all
  as text, because the host's words may quote the model: a lookup that finds
  nothing falls back to the id the model wrote. When the host names a target or
  a consequence, the arguments are one click away; otherwise they are shown at
  once. The tool's name stays on the prompt when a title takes its place in the
  question. The buttons work a moment after the prompt appears, and it does not
  take the focus, so that a click or a key that was on its way cannot answer
  it. It is announced to a screen reader instead. An application can draw the
  question itself with `renderers.approval`
  ([section 12.2](#122-the-chat-app)). The chat then still holds back an
  answer given in the first 400 milliseconds.

This follows what established agent harnesses do. A tool has a display name,
as MCP's `title`. The description is computed from the call, as in LangChain's
human-in-the-loop middleware, and shown next to the arguments, as Claude Code
shows a description next to the command. Drawing the question is left to the
application, as in the Vercel AI SDK and the OpenAI Agents SDK. "Allow in this
chat" can be withheld per call, as Claude Code offers "don't ask again" only
where it can show what that covers. MCP's risk hints are not read: the
specification calls them untrusted, and here the policy decides, while
`destructive` only changes the look. None of those harnesses gives up on a
question by itself, so the limit is off by default.

### 9.2 Tools a client provides

The host of an extension is a service worker, which has no DOM. The page the
user is looking at can only be read from inside it. So a client can lend the
host its tools:

```ts
const stop = client.tools.provide([
  {
    name: "highlight_text",
    description: "Highlight a passage of the document on the page.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    execute: ({ text }) => highlight(text),
  },
]);
```

The host wraps each as an `AgentTool`. Its `execute` publishes `tool.invoke`,
which reaches the providing client only, and waits for `tools.result`. An abort
is passed on as `tool.cancel`. A call fails with a plain reason when the client
withdraws, when its connection ends, or when it does not answer in time, which
is 60 seconds unless `providedToolTimeoutMs` says otherwise.

The host cannot see a client leave. The channel that carries the client can,
and closes the client's connection, which withdraws its tools: both adapters do
when a port goes. There is no sign of life on a timer, because one sent from a page every
few seconds would keep an extension's service worker awake for good.

Two clients may provide a tool of the same name, which is what the tabs of one
application do when each offers the tool that reads its own page. A run uses
the tools of the client that started it: `run.start` carries that client's
provider ids as `toolProviders`, and the SDK fills them in. For a name that
client does not provide, the provider that has offered it longest is used. A
provided tool never takes the place of one of the host's own tools: such a name
is refused with `INVALID_TOOL`.

In a web application with a host per tab, a tab's tools serve the runs that tab
owns. With the host in a SharedWorker every tab's tools are at the one host,
and the rule above picks among them.

### 9.3 Content scripts

A content script is the only code that can touch a page's DOM, and it is the
least trusted part of an extension: it runs in a process the page can influence.
It may provide tools. It may do nothing else.

```ts
// background
startExtensionHost({ contentTools: { inject: "content.js" } /* ... */ });

// content script
provideContentTools([readPageText(), readSelection()]);
```

```mermaid
sequenceDiagram
  participant P as Side panel
  participant B as Service worker
  participant S as Content script, tab in front
  P->>B: run.start
  B->>S: invitation
  Note over B,S: no listener yet: the worker puts the script into the tab and invites again
  S->>B: connect the tools port, tools.provide
  S-->>B: invited, done
  B->>B: start the run with the page's tools
  B-)P: run.updated, an approval for read_page_text
  P->>B: approval.resolve, allow
  B-)S: tool.invoke
  S->>B: tools.result, the text of the page
```

- **Nothing connects on its own.** The script listens for an invitation and
  opens its port only then. The background invites the tab in front when a run
  starts and waits up to a second. Between runs the worker can sleep, and a
  page the user never asks about is never connected.
- **The page in front.** The tools of other tabs are withdrawn when a run
  starts. A tool that reads the page reads the one the user is looking at.
- **No content script on every site.** With `inject`, the adapter puts the
  script into the tab when it is not there, through `chrome.scripting`. That
  works with `activeTab`, which the user grants by invoking the extension.
- **A port that can do one thing.** The background accepts the tools port from
  its own content scripts only, answers `FORBIDDEN` to every command but
  `tools.provide` and `tools.result`, and sends no session or setting there. A
  provider belongs to the connection that announced it, and no other
  connection can replace or withdraw it.
- **It asks.** A provided tool asks the user unless the application's policy
  decides otherwise.

**Interface inside a page.** An extension can show the chat in the page the
user is on in two ways:

- **An extension page in a frame**, which the content script puts into the
  page. It is a full client with the extension's origin and process, so the
  page cannot read it or send as it. The page must be listed under
  `web_accessible_resources`, which lets every site that list matches frame it.
- **A content-script client.** With `contentClients` on, the content script
  connects with `connectContentClient` and draws `Chat` or `mountChat` into a
  shadow root of its own. It needs no web-accessible page and shares the page's
  layout, and the page can observe it: the DOM of an open root, every key typed
  through a capture listener, and, with a compromised renderer, everything the
  client may do. It is refused what `refuse` lists, by default providers, keys
  and the default model. The client opens a dropped port again only while its
  page is visible, and not at all after the extension was updated, which a
  content script outlives. The [threat model](./threat-model.md#the-chat-inside-a-web-page)
  compares the two.

The example does the second: `page-chat.js` is put into the tab from the
context menu or a shortcut, draws the floating chat in a closed shadow root,
and stops keyboard and input events at its host so the site's own shortcuts
stay quiet. Runs it starts get the page tools the way the side panel's do.

### 9.4 Ready-made tools for extensions

`@pi-web-harness/extension-tools` has two entries, one for each context.

| Tool                                                 | Entry         | Needs                                   | Asks                           |
| ---------------------------------------------------- | ------------- | --------------------------------------- | ------------------------------ |
| `readPageText()`: title, address and visible text    | `/content`    | The content script's access to the page | By default, as a provided tool |
| `readSelection()`: the selected text                 | `/content`    | The same                                | By default                     |
| `captureVisibleTab()`: a picture of the tab in front | `/background` | `activeTab`, or access to every site    | Yes                            |
| `listTabs()`: ids, titles and addresses              | `/background` | `tabs`, for titles and addresses        | Yes                            |
| `activateTab()`: bring a tab to the front            | `/background` | Nothing                                 | Yes                            |

Each background tool carries its `permissions`, so an extension can check its
manifest against the tools it registers.

### 9.5 MCP servers

`@pi-web-harness/mcp` turns MCP servers that are reachable over HTTP into a source of
tools:

```ts
const mcp = createMcpTools({
  servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
  canReach: hasEndpointPermission, // in an extension
});
createRuntimeHost({ toolSources: [mcp] /* ... */ });
```

- **When.** A server is connected when the first run starts, and its list of
  tools is kept for a minute. A server that is down, slow or not allowed adds
  no tools to that run, and `status()` says why.
- **Names.** A tool is offered to the model as `<server>_<tool>`.
- **Reach.** The same rules as for a model endpoint
  ([section 8.4](#84-reaching-an-endpoint)): in a page the server must allow
  the page's origin, and must expose the `Mcp-Session-Id` header to it. In an
  extension the manifest must grant the server's host, and `canReach` reports a
  missing grant as that.
- **Asking.** Every MCP tool asks the user unless the server's `policy` says
  otherwise. A server's own hints about its tools are not used: they are the
  server's word.
- **The client.** It is the package's own, on `fetch`: `initialize`,
  `tools/list`, `tools/call`, answers as JSON or as a stream of events, and a
  new session when the server forgot the old one. It opens no standing stream,
  follows no redirect and refuses an answer over 4 MB.
- **Not there.** Resources, prompts, sampling, OAuth, and servers the user adds
  at run time. A server's `headers` are set in code and stay in the host.

### 9.6 Limits

What one tool result may add to the conversation is capped at
`toolResultLimit` characters, 40 000 unless set. The text is cut before it
enters the model's history and the store, and a line says how much is shown.
Without the cap one long page would fill the context window and the storage
quota.

### 9.7 A tool's session and the application's data

A host tool's `execute` gets a fifth argument, after the abort signal and the
update callback: `{ sessionId, runId, data }`. `data` is the application's own
data for the session, JSON values under keys it chooses, such as the filters
of a search and the results it has already shown:

```ts
const continueSearch: HostTool = {
  name: "continue_search",
  label: "Search bookmarks",
  description:
    "Show more results for the last search, without those already shown.",
  parameters: { type: "object", properties: {} },
  async execute(_id, _args, signal, _update, context) {
    if (!context) throw new Error("This tool works in a chat.");
    const search = (context.data.get("search") ?? { query: "", seen: [] }) as {
      query: string;
      seen: string[];
    };
    const found = await bookmarks.search(search.query, {
      exclude: search.seen,
      signal,
    });
    context.data.set("search", {
      ...search,
      seen: [...search.seen, ...found.map((b) => b.id)],
    });
    return {
      content: [{ type: "text", text: describe(found) }],
      details: null,
    };
  },
};
```

- **Where it lives.** On the session record, in the same store and the same
  transactions. A value set during a tool call is written with the run's next
  save, which comes before the tool's result is read by the model. It goes
  with the session when the session is deleted. A host in another tab, or one
  that starts later, reads the same data.
- **What it holds.** JSON. A value is stored as JSON, so a `Date` becomes a
  string, and `get` returns a copy. `set(key, undefined)` removes a key. A
  value that is not JSON, or data that would be over 64 KiB of JSON for the
  session, makes `set` throw, which the model reads as the tool's error.
- **Who may change it.** Only the tools of a run that is in progress. Once the
  run has ended, `set` throws. The system prompt function reads the data as the
  run starts, and cannot change it. A tool that a task calls gets no context:
  a task has no session, and its `prepare` knows what its tools need.
- **Not in the protocol.** Clients never see the data, and no command reads or
  writes it. It is the application's working state, written by its tools from
  model output, and the application decides what of it to show. What a client
  should see goes through a tool's details
  ([section 9.8](#98-what-clients-see-of-a-tool)) or through the
  application's own channel. Keeping it host-side keeps snapshots and events
  small, and keeps model-influenced state out of every client.

### 9.8 What clients see of a tool

- **Its label.** A host tool's `label` is carried on the `tool-call` part when
  it is not the tool's name, and the transcript's tool card shows it, with the
  name as the card's title. It is read when a run starts, so an application
  that changes the labels of its tools, for example to the user's language,
  changes those of later runs. A label is cut at 200 characters, because the
  tools of an MCP server take theirs from the server. Tools a client provides
  have no label other than their name.
- **Its details.** A tool with `shareDetails: true` hands the `details` of each
  result to clients, as `details` on the `tool-result` part, next to the text
  the model read. It is how an application shows the sources of an answer, or
  filters a list to what the assistant found. The value is made JSON. `null`,
  a value that is not JSON, and one over 16 384 characters of JSON are left
  out. A tool that throws has `{}`, which is what pi gives it. Details are kept
  with the message and come back with the session. Without `shareDetails`
  clients get the text alone, as before.
- **Both are untrusted.** A tool builds its details from what it read, and
  what it read was chosen by the model, a page or a server. A renderer checks
  their shape and writes what they hold as text. The chat app does not draw
  details at all: they are for the application's own renderers.

## 10. Memory

Memory is a keyed store of text entries: `{ scope, id, text, tags }`. `search`
filters by scope, a case-insensitive substring and required tags.

It is explicit by design. The harness never writes a memory and never injects
one into a prompt. The application chooses what to remember and what to retrieve
before a run.

## 11. Tasks

A run is one turn of a conversation. A task is the other kind of model call an
application makes: a single job with a prompt the application wrote, such as
describing a bookmark or proposing a category tree. It takes an input, returns a
result, and has no session.

```ts
// Host side: the service worker, or the page in a web app
const analyzeBookmark = defineTask<{ url: string; text: string }, Bookmark>({
  name: "analyzeBookmark",
  outputSchema: bookmarkSchema, // JSON Schema
  prepare: ({ url, text }) => ({
    systemPrompt: "You describe web pages for a bookmark manager.",
    prompt: `url: ${url}\n\n${text}`,
    temperature: 0.2,
  }),
});
startExtensionHost({ model, streamFn, tasks: [analyzeBookmark] });

// Client side: any extension page
const { output } = await client.tasks.run(analyzeBookmark, { url, text });
```

**Definition.** Tasks are registered at the host through the `tasks` option,
because a definition is code. `prepare` runs in the host once per invocation and
returns the model request:

| Field                      | Meaning                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`                   | The user message: a string, or text and image parts                                                                              |
| `systemPrompt`             | Instructions for this invocation                                                                                                 |
| `loop`                     | `false` (default) makes one model request. `true` lets the model call `tools` and asks it again until it answers, as a run does. |
| `tools`                    | Tools for this invocation. They need `loop: true`.                                                                               |
| `maxTurns`                 | Upper bound on model requests in a loop. Default 8.                                                                              |
| `temperature`, `maxTokens` | Sampling options for each model request                                                                                          |
| `thinkingLevel`            | How much the model reasons, as in [section 8.5](#85-reasoning). Default `"off"`: the host's level is for runs.                   |
| `model`                    | A reference to one of the user's models, or a pi-ai model object. Default: the host's default model.                             |
| `outputSchema`             | Replaces the definition's schema                                                                                                 |

Everything in the request may depend on the input and on host state. A task can,
for example, build its schema from the categories the user already has.

**Invocation.** `task.run` carries an invocation id chosen by the client, the
task name and the input. It resolves once, with a `TaskResult`:
`{ id, name, output, text, requests, truncated, tools, usage }`. Only the name
crosses the boundary: passing the definition to
`client.tasks.run` types the input and the output, and does nothing else. Input
and output must be JSON values, because an extension port carries nothing more.

**Execution.** Each invocation gets a new pi-agent-core `Agent` with an empty
transcript. Nothing is read from or written to the store and no lock is taken,
so tasks run alongside runs and alongside each other. A task's tools pass
through the host's `beforeToolCall` like any other tool.

**Results with a schema.** Without `outputSchema` the output is the reply text.
With one, `outputMode` decides how the model is asked:

- `"tool"`, the default. The host adds a tool named `submit_result` whose
  parameters are the schema, and marks it for constrained sampling, so a
  provider that can enforce a schema does. pi-agent-core checks the arguments
  either way. In a loop, a refused submission goes back to the model as a tool
  error and the model can correct it. If the model answers in text instead, the
  text is parsed and checked.
- `"text"`. The schema is appended to the system prompt, and the reply is parsed
  and checked. A code fence or prose around the JSON is tolerated. Use it for
  models that cannot call tools, and for schemas whose root is not an object.

`prepare` may set `outputMode` for one invocation, in place of the
definition's: a task for a small model can ask in text when the model is small
and through the tool otherwise.

**Reading the reply.** A task whose model answers in a shape of its own, such
as one tag per line, gives `parse` in what `prepare` returns. It gets the text
of the reply and returns the result, or throws with a message that says what is
wrong. With an `outputSchema` as well, what it returns is checked against the
schema. A result submitted through the result tool does not pass through it.

**Retries.** By default a refused result fails at once with
`INVALID_TASK_OUTPUT`, and the message says what did not match. With `retries`
in what `prepare` returns, the host asks the model again that many times, in
the same conversation, and tells it what was wrong:

- A submission the result tool refused already answers the model with the
  reason, so the next request is the retry.
- A reply that could not be read or did not match is followed by a user
  message with the reason, written by `retryPrompt(reason)` when the task gives
  one, for example in the user's language, and by the host in English
  otherwise.

Each retry may make as many requests as the first attempt, so `maxTurns`
counts per attempt. A failed request, the turn limit and a cancellation are not
retried. The result's `requests` and `usage` count every attempt, and its
`text` is the last reply.

**Limits and cancellation.** A loop that still wants tools after `maxTurns`
requests fails with `TASK_TURN_LIMIT`, and the next request is not sent.
`client.tasks.run` accepts an `AbortSignal`. Aborting it sends `task.cancel`,
the host aborts the agent, and the call rejects with `TASK_CANCELLED`. Disposing
a host cancels its tasks. A connection that closes cancels the tasks its client
waits for, since their results have nowhere to go: the SharedWorker and
extension hosts close a page's connection when its port goes.

**Progress.** A caller that wants to show a task at work passes `onProgress`:

```ts
const { output } = await client.tasks.run(summarize, text, {
  onProgress(step) {
    if (step.type === "text")
      append(step.text); // the reply, as it is written
    else showTool(step.tool); // { id, name, status }
  },
});
```

The client then sets `progress` on `task.run`, and the host sends `task.delta`
and `task.tool` events for that invocation, text at most once every 35 ms.
Without the flag the host sends nothing. Progress is for display: it is not
stored, it has no sequence, and the result still arrives whole. With a schema,
what streams is whatever the model writes as text, which in `"tool"` mode can be
nothing at all. The web adapter keeps these events in the tab that asked, and
the extension host sends them to the page that asked.

**What a task does not do.** It is not
recorded, so it cannot be recovered or deduplicated: if the worker stops in the
middle, the caller sees `DISCONNECTED`, and calling again is a second model
call. And it does not see a conversation. A model call that belongs in a session
is a run.

## 12. UI

### 12.1 Layers

The UI is built in three layers, and an application can stop at any of them:

| Layer       | Package    | What it is                                                                                   | For                                        |
| ----------- | ---------- | -------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Hooks       | `ui-react` | State with no markup: one session, the list of sessions, a conversation, providers, models   | Applications that draw their own UI        |
| Components  | `ui-react` | `Chat` and its parts: transcript, composer, session list, settings                           | React applications                         |
| Embed shell | `chat`     | `mountChat(element, options)` and the `<pi-web-chat>` custom element. Carries its own React. | Any application, whatever it is written in |

```mermaid
flowchart TB
  subgraph App["Your application"]
    Mount["An element you provide"]
  end
  Mount --> Shell["chat: mountChat() and the pi-web-chat element"]
  Shell --> Components["ui-react components: Chat and its parts"]
  Components --> Hooks["ui-react hooks"]
  Hooks --> Client["@pi-web-harness/client"]
  Components -.->|"part renderers"| A2UI["a2ui, optional, planned"]
```

The hooks hold state and render nothing:

- `useSession(client, id)` follows one session and returns its latest state,
  and whether it has been deleted. Messages that did not change keep their
  identity from one state to the next, so a list keyed by message id re-renders
  only the message that is being written.
- `useSessions(client)` is the list of sessions, newest first and a page at a
  time. It listens to every event of the host, so a title that changes, a run
  that starts and a session that another tab deletes show without a reload. An
  event for a session the list does not know makes it load again.
- `useChat(client, sessionId, { onSession, a2ui })` is one conversation: the
  session, whether a run is going, `send` and `cancel`. With no session id the
  first message creates the session and reports its id to `onSession`. It reads
  from the host whether a run takes input while it goes.
- `useProviders(client)` and `useModels(client)` load what the user configured,
  and load it again when the host sends `providers.changed`.
- `useHostInfo(client)` is the host's answer to `hello`. The hooks and
  components of one client ask once and share the answer.

The components are `Chat`, its parts `Transcript`, `Composer` and `SessionList`,
and `ProviderSettings`. They work identically on both targets because they only
know the client. `SessionPanel`, the panel of v0.1, was removed in v1.0.

### 12.2 The chat app

`Chat` is a complete conversation window, at the level of
[Pi Web](https://github.com/agegr/pi-web), the browser UI for the pi coding
agent. The difference is in how it is delivered. Pi Web is an application with
its own server. The chat app here is a part that another application mounts. It
has no page, no route and no server of its own.

```tsx
// A React application uses the component and shares its own React.
import { Chat } from "@pi-web-harness/ui-react";

<Chat client={client} layout="floating" locale="zh-CN" />;
```

```ts
// Any other application. No framework is required.
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client, // harness.client, or connectExtensionClient() in an extension page
  layout: "inline",
  features: { sessions: true, settings: true, modelPicker: true },
});
chat.send("Summarize this page");
chat.unmount();
```

```html
<!-- Or as an element. The client is a property, because it is an object. -->
<pi-web-chat layout="floating" theme="dark"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  document.querySelector("pi-web-chat").client = client;
</script>
```

The design holds to these rules:

- **It is a view.** The chat app takes a `client` and nothing else from the
  harness. The application still creates the host, registers tools and chooses
  the model binding. The dependency rule from section 3 stays true: no UI
  package imports the host or the store. The same chat app therefore runs in a
  web page, an extension side panel, a popup, or an extension page framed into
  a site.
- **It does not leak.** The chat app renders into a shadow root: on the element
  `mountChat` was given, on the custom element, or on an element `Chat`
  creates. Its styles are one constructed stylesheet that the root adopts, so
  they reach nothing outside, and the application's rules do not reach inside.
  What a page's rules could still pass down by inheritance stops at the root of
  the chat, which resets every property. Sizes are in pixels and `em`, never
  `rem`, so a page that changes its root font size does not resize the chat.
  The chat adds no stylesheet to the document and nothing on `window`.
- **Three things cross on purpose.** CSS custom properties, named parts, and
  the light or dark scheme. The table below lists them.
- **It fits the space it is given.** Layout responds to the size of its
  container, not of the viewport, because the container may be a sidebar 320
  pixels wide. From 720 pixels the list of sessions sits beside the
  transcript, and below that it is a drawer behind a button. There are two
  layouts: `inline` fills the element the application provides, which needs a
  height, and `floating` is a launcher button with a window above the page.
- **The application stays in charge.** The session list, the settings and the
  model picker can each be switched off, so an application that fixes the model
  hides what its users must not change. A choice of how much the model reasons
  is off until `features.thinking` turns it on. It then sits next to the model,
  for a model that reasons, and offers the host's default, off, low, medium and
  high. The settings also hide themselves on a
  host that has no provider registry. A handle lets the application open and
  close the window, send a message as the user, start a new session or select
  one. An application with a launcher of its own switches off the corner
  button of the floating layout. `onStateChange` tells it whether a run is
  going and whether a tool waits for the user's answer, and the corner button
  shows the same through its part names.
- **Parts are drawn through a registry.** `renderers` replaces the drawing of
  text, of thinking, of every tool call, or of the calls of one tool by name,
  which is how an application shows its own card for one of its tools. A tool
  card is also told whether the call waits for the user's answer, and it gets
  the call's `label` and the result's `details`
  ([section 9.8](#98-what-clients-see-of-a-tool)). The default card shows the
  label in place of the name.
  `renderers.approval` replaces the question before a tool call. It is given
  the approval, whether it can be answered yet, and a function that answers,
  which does nothing until it can. In React a renderer is a component. With
  `mountChat` it is a function that fills an element. The registry is also
  where A2UI will plug in.
- **The application's own content has fixed places.** `slots` puts it in an
  empty conversation, below each answer once its run has ended, and in the
  header. `suggestions` adds buttons to an empty conversation, each of which
  sends its text as the user's message or calls the application. A slot is
  given data, never markup. The one below an answer gets the answer and the
  messages of its turn, tool results included, which is where the application
  finds what its tools returned, and it is drawn again only when they changed.
  Like a renderer, a slot is a component in React and a function that fills an
  element with `mountChat`. Its content is inside the shadow root, so the page
  styles it through the `part` names it gives its elements.
- **It loads in pieces.** Reply formatting, code highlighting and the settings
  are separate chunks, loaded on first use. A script in CI reports the first
  load of `@pi-web-harness/chat`, about 93 kB gzipped, of which about 60 kB is React
  DOM. A React application that renders `Chat` adds no second React.
- **It needs no exception from a Content Security Policy.** There is no inline
  script, no `eval`, no inline style and no style element. The chat runs under
  `script-src 'self'; style-src 'self'`. A browser without constructable
  stylesheets is the one case that needs a style element, and `nonce` is the
  option for it.
- **It works without a pointer.** Every control is a button, a field or a
  disclosure, in tab order. Opening the window puts the focus in the message
  field, Escape closes the innermost thing that is open, and a control that
  leaves the screen hands the focus to what replaced it. Enter sends,
  Shift+Enter breaks the line, and Enter that confirms an input method's
  choice does neither.

What crosses the shadow boundary:

| Kind             | Names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Design tokens    | Colours: `--pi-color-bg`, `-surface`, `-hover`, `-text`, `-muted`, `-border`, `-accent`, `-on-accent`, `-accent-soft`, `-user`, `-on-user`, `-assistant`, `-code`, `-danger`, `-danger-soft`, `-token-string`, `-token-number`, `-token-keyword`, each with a twin ending in `-dark`. Type and shape: `--pi-font`, `--pi-font-mono`, `--pi-font-size`, `--pi-line-height`, `--pi-radius`, `--pi-radius-small`, `--pi-radius-large`, `--pi-space`, `--pi-shadow`. The `tokens` option sets the same names from code, and wins over the page's CSS. |
| Placement        | `--pi-z-index`, `--pi-window-width` and `--pi-window-height` for the floating window, `--pi-sidebar-width`, and `--pi-max-height` for an inline chat in an element without a height                                                                                                                                                                                                                                                                                                                                                               |
| Parts (`::part`) | `launcher`, `window`, `header`, `sidebar`, `transcript`, `composer`. The launcher is also `launcher-busy` during a run and `launcher-waiting` while a question waits for the user. Elements in a slot carry the part names the application gives them.                                                                                                                                                                                                                                                                                            |
| Scheme           | `theme` is `light`, `dark` or `auto`, which follows `prefers-color-scheme`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Every label comes from a label catalog that ships in English and Simplified
Chinese. `locale` picks the language, and `auto` follows the browser.
`labels` replaces single labels by key, and an application that passes all of
them has added a language. A test fails when a component holds a label of its
own, when a language misses a key, and when a key is no longer used.

What the window contains:

| Area       | Today                                                                                                                                                                                              | Later                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Sessions   | List, create, switch, rename, delete with a second question, search by title, running state                                                                                                        |                         |
| Transcript | Streaming Markdown, code blocks with highlighting and copy, thinking, tool calls with arguments, results and status, errors, usage, attached images, a mark where earlier messages were summarized | Images in tool results  |
| Composer   | Multi-line input, send and stop, model picker, images chosen or pasted, input while a run is going, a thinking level behind a flag                                                                 | Files other than images |
| Approvals  | A prompt above the composer: the host's words for the call, the arguments as text, allow, allow in this chat, don't allow, until when it waits. Or the application's own card.                     |                         |
| Settings   | Providers, keys, connection test, models, default model                                                                                                                                            |                         |
| Slots      | The application's content in an empty conversation, below each answer and in the header, and suggestions that send their text                                                                      |                         |

Pi Web's file browser, Git views, terminal and plugin management depend on a
server and a file system. They have no counterpart here.

**Untrusted content.** What the transcript shows was written by a model, or by
a web page that a tool read. None of it becomes markup:

- Markdown is parsed into a tree and drawn from elements the renderer chooses.
  There is no `innerHTML`. Raw HTML in a reply is shown as the text it is.
- A link is followed only when it is an absolute `http`, `https` or `mailto`
  address. It opens in a new tab with `noopener noreferrer`. Any other link,
  including `javascript:`, `data:` and a relative address that would resolve
  against the application's own pages, leaves its text behind and no link.
- A remote image loads only from an origin in `media.allowedOrigins`, and
  without a referrer. Any other is shown as a link, because loading an image
  address tells its server whatever the address contains. Inline PNG, JPEG, GIF
  and WebP images are drawn. Inline SVG is not, because it can carry script and
  remote references.
- Tool arguments and tool results are shown as preformatted text. They are
  never parsed as Markdown.
- Nesting stops at a fixed depth, so a hostile text cannot exhaust the stack.

A renderer the application supplies receives the same untrusted values. It has
to write them as text too.

**Long transcripts.** The transcript draws the latest 60 messages and adds
earlier ones on request, keeping the reader's place. The browser skips layout
for messages that are off screen (`content-visibility`). The view follows new
output until the reader scrolls away, then offers a button back to the latest
message.

### 12.3 Optional: generative UI with A2UI

_Off by default. Built in v0.5: the
[roadmap](./roadmap.md#v05-generative-ui-with-a2ui) has the measurements and
what changed from the plan._

[A2UI](https://a2ui.org) is an open protocol for generative UI. The model does
not write markup or code. It describes a _surface_ built from a _catalog_ of
components the application has allowed, and a renderer draws that surface with
real components. What the user does on a surface travels back to the agent as a
message.

A2UI changes what the model is asked to produce, and it adds a trust boundary.
So it is a capability an integrator switches on, at two ends, and each end is
off unless asked for:

```ts
// Where the host is created: the page, or the extension service worker.
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const harness = createWebHarness({
  // ...
  responseFormats: [createA2uiFormat()],
});
```

```tsx
// Where the chat is drawn.
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";

const a2ui = createA2uiRenderer({
  media: { allowedOrigins: ["https://images.example.com"] },
});

<Chat client={harness.client} a2ui={a2ui} />;
```

A page that uses `mountChat` or the element takes the renderer from
`@pi-web-harness/chat/a2ui`, which is built against the React that package carries.

- **On the host**, the format adds its instructions to the system prompt and
  reads the answer. Without it the host adds nothing and reads nothing.
- **In the chat**, the renderer says which catalogs it can draw, with every
  `run.start`. Without it the client says nothing, and the host leaves A2UI out
  of that run even though it has the format.

An application that enables neither ships no A2UI code. The built examples are
checked for it.

```mermaid
sequenceDiagram
  participant U as User
  participant R as Chat app with the A2UI renderer
  participant H as Runtime host
  participant X as A2UI format in the host
  participant M as Model endpoint
  R->>H: run.start, with the catalogs this client can draw
  H->>X: begin the run
  X-->>H: instructions for those catalogs
  H->>M: request
  M-->>H: text with interface blocks, streamed
  H->>X: the text, as it arrives
  X-->>H: text parts, and the checked messages of each complete block
  H-)R: message events carrying a2ui parts
  R->>R: draw the surface where the block was written
  U->>R: presses a button on the surface
  R->>H: run.start, the input is the A2UI action
  H->>M: next turn, with the action described as the user's turn
```

**The host's seam.** `runtime-host` knows response formats, not A2UI:

```ts
interface ResponseFormat {
  id: string; // "a2ui"
  info?: { version: string; catalogIds: string[] }; // what `hello` reports
  // Once per run, with what the client can draw. Nothing means plain text.
  begin(capabilities: unknown): ResponseFormatRun | undefined;
  // A structured input as text: for the model, and for the transcript.
  describeInput?(
    input: StructuredInput,
  ): { model: string; shown: string } | undefined;
}

interface ResponseFormatRun {
  systemPrompt: string; // added for this run only
  feed(text: string): Part[]; // more of a text block in, complete parts out
  close(): Part[]; // the text block ended
  rejected?(): string | undefined; // what to tell the model after a message
}
```

The host feeds each text block of an answer what it grew by, and stores the
parts that come back in place of the text. The model's own history keeps what
it wrote. After each assistant message the host asks `rejected()`. If the
format refused something, its reason goes to the model as the next turn, at
most twice in a run. That turn is in the model's history and not in the
transcript.

**How a block is read.** The model writes interface between tags, in the
compact notation of the A2UI agent SDK or as A2UI JSON. The format passes text
through, holds back what may be the start of a tag, and compiles a block when
its closing tag has arrived. A block is compiled against a state of its own, so
it is accepted whole or not at all. An accepted block is one `a2ui` part. A
refused block leaves nothing in the answer.

- **Parts, not a side channel.** The checked messages are stored in the session
  as parts of the assistant message, in order. A reload or a reconnect draws
  the same surfaces from them, as it does for text.
- **A block stands alone.** The renderer keeps one A2UI message processor per
  part. A later answer draws a new surface and cannot change an earlier one.
  What the user typed into a surface and did not submit lives only in that
  client.
- **An action is a run.** Pressing a button starts a run whose input is the
  A2UI action. The host checks it against the specification's schema, tells the
  model what was pressed as data, and the transcript shows the `userMessage`
  the surface gave the action. It carries a `requestId` like any `run.start`,
  and the chat sends one at a time, so a double click is one run. While a run
  is active a surface starts none.
- **One package knows A2UI.** `runtime-host` and `ui-react` each define a small
  contract, and `a2ui` implements both.

Generated UI is model output, and the model may have read a page that tries to
steer it. These rules are in code and do not depend on the model behaving:

| Risk                                                               | Rule                                                                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A surface loads an image, video or audio URL that carries data out | The renderer replaces the catalog's media components with its own. They load an address only if its origin is on the application's list, and otherwise name the host. |
| The model is taught to reach outside                               | By default the host leaves media components and `Icon` out of what it teaches. A block that uses a component the model was not given is refused.                      |
| A button opens a link the model chose                              | `openUrl` opens nothing. It shows the address beside a link, only for `http` and `https` and only while the user is acting. The user presses the link, or cancels.    |
| A surface imitates the application or asks for a secret            | Surfaces are drawn inside the transcript, in a frame labelled as generated                                                                                            |
| A surface is very large                                            | The host limits the components of a surface, the size of a block and the A2UI messages of an answer                                                                   |
| An action triggers work                                            | An action only becomes the input of a run, checked and bounded in size. Tool calls in that run pass the same policy as any other.                                     |
| The renderer fails on a surface                                    | The failure stays in the surface's frame, which then says that it could not be shown                                                                                  |

Not built: surfaces that a later turn updates, drawing a surface while its
block arrives, the function-call messages of A2UI 1.0, and A2UI inside MCP tool
results.

## 13. Security model

**Trust boundaries.**

| Boundary                   | Rule                                                                                                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client to host             | Commands are validated before dispatch. A client can only do what the protocol allows.                                                                                                                                                                   |
| Client to task             | A client names a task and supplies its input. The prompt, the tools and the model come from host code, and `inputSchema` is checked before any of it runs.                                                                                               |
| Client to credentials      | A client can replace or clear a key, and can ask whether one exists. No command and no event carries a key back.                                                                                                                                         |
| Web page to extension host | Only the extension's own pages may connect as clients, unless the extension turns `contentClients` on. A web page cannot reach the host. A content script can reach it only if the extension turned `contentTools` or `contentClients` on.               |
| Model output to tools      | Tool arguments come from the model and are untrusted. Schemas are validated by pi-agent-core, `beforeToolCall` can veto, and the policy can refuse a call or put it to the user. A tool checks its own arguments before it acts on them.                 |
| Tool results to model      | Page content returned by a tool is data, and may contain text that tries to instruct the model. Tools with side effects need a policy that does not rely on the model behaving.                                                                          |
| Content script to host     | A content script runs in a process a page can influence. Its tools port accepts tool provision and nothing else, and receives no session and no setting. What it provides asks the user by default.                                                      |
| Content-script client      | Off by default. With `contentClients` on it is a client on a port of its own, refused what `refuse` lists, by default changes to providers, keys and the default model. A page that compromises its renderer can do the rest.                            |
| Tool descriptions to model | The description of a provided tool or of an MCP tool is written outside the host and read by the model. Add only content scripts and servers you would let speak to the model.                                                                           |
| MCP server to host         | A server sees the arguments of the calls the user allowed, and nothing else of the conversation. Its token is set in code, stays in the host, and is returned by no command. A redirect is not followed, so the token cannot be carried to another host. |
| User to tool call          | The approval prompt shows what the host says about the call and the arguments, all as text. It cannot be answered by a click or a key that was already on its way, whoever draws it. A time limit can only answer no.                                    |
| Summary to model           | The summary of a long session is written by the model from whatever the session contained, including text that tools returned. It is asked to follow no instruction in it, which is a request and not a guarantee. A UI shows the summary as text.       |
| Attached image to page     | An input takes PNG, JPEG, GIF and WebP only, checked when it arrives and again when it is read back. The chat draws one with an `<img>`, which runs no script. Count and size are limited by the host.                                                   |
| Interrupted tool call      | A call whose outcome is unknown is never made again by the harness. Going on needs the user's decision for each, and a call the model makes again passes the policy like any other.                                                                      |
| Tab to SharedWorker        | Every page of the origin is a full client of the worker's host, as it is of an in-page host. A page can withdraw only the tools it provided itself.                                                                                                      |

The protocol carries a tool call's arguments and its result to clients, where
the panel shows both as plain text. They are model output and page content, so a
client must not interpret them as markup or as instructions. The planned UI
layer adds one more boundary, from model output to rendered UI.
[Section 12.2](#122-the-chat-app) states the rules the chat app applies to it,
and section 12.3 the ones planned for generative UI.

**Credentials.** A fixed binding gets its credentials from the application, and
the harness never sees them. With a provider registry the harness stores the
user's keys, under these rules:

- A key is written through `credential.set` and is returned by no command and
  no event. Tests assert it on both the host and the registry.
- A key is encrypted at rest. That keeps it out of storage inspectors, and out
  of anything that exports or copies the database. It does **not** protect the
  key from script running in the same origin, which can ask the harness's own
  code to use or decrypt it. It does not protect the key from someone who can
  read the browser profile either, because the wrapping key is stored there
  too. Passphrase mode addresses the second and not the first.
- A key leaves the device only in requests to its own provider's endpoint, or
  to the `fetch` function the application installed in its place.
- A profile's `headers` are not secret. The registry refuses `Authorization`,
  `X-Api-Key` and `Api-Key` there, and refuses a base URL that embeds
  credentials.
- A key that a provider echoes in an error message is replaced before the
  message is stored or shown.

On the web target, the page's own integrity, meaning its Content Security Policy
and its dependencies, is therefore still what protects a key. An extension keeps
keys in the extension's origin, where web pages cannot reach them. Direct access
is for a key that belongs to the person using the application.

**Data at rest.** Sessions, memory and provider profiles are stored unencrypted
in IndexedDB under the page's or the extension's origin. That includes tool
arguments and tool results, which may quote the pages a tool read, the images
the user attached, and the summaries of long sessions. Browser
profile access is access to that data. Keys are sealed as described above.
What the user allowed "in this chat" is not stored at all.
`session.delete` removes a session's records from the database. It does not
reach copies a browser may keep elsewhere, such as a profile backup.

**Network.** The only outbound requests go to the endpoints the application or
the user configured: model requests, model listings, connection tests, and the
MCP servers the application listed. A
connection test that gets no response sends one more request to the same URL,
without the key, to tell a CORS refusal from a server that is not there. The
harness has no telemetry. The tracing hook of
[section 6.11](#611-tracing) calls the application's own code and carries no
content.

What all of this protects, from whom, and what it leaves open is written out
as a [threat model](./threat-model.md), with the Content Security Policy for a
page that holds keys.

## 14. Testing

| Layer             | Tool                                            | What it covers                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and contract | Vitest in Node, `fake-indexeddb`                | Admission, deduplication across hosts, cancellation, recovery, memory, history restore, the number of writes for a long answer, a client that misses events, session paging, rename and delete, tasks and their progress, port admission, reconnect, each schema migration step, the credential vault, the provider registry, every connection test reason, that no command returns a key |
| Browser smoke     | `playwright-core` driving an installed Chromium | Built examples end to end: tool round trip, persistence across reload, tool call, result and usage in the chat, session search, rename and delete, pi-ai streaming against an SSE fixture, MV3 panel with service worker, direct model access on both targets, and the chat app's own guarantees listed below                                                                             |
| Built output      | `scripts/check-bundle.mjs`                      | The three on-demand chunks of `@pi-web-harness/chat`, one copy of React in the React example, no A2UI code in a build that did not ask for it, no MCP code on a page that did not ask for it, and a content script that stays small and carries no client for sessions or settings                                                                                                        |

Generated interface is tested at three levels. Host tests use a response format
small enough to read, so that they test the seam and not A2UI. Tests of the
A2UI format run the real SDK on text cut at every position. The browser test
drives the built examples with a scripted model: the form, the action, the
invalid block, the reload, links, media and the request without a renderer on
the web target, and the service worker and a reconnecting panel on the
extension target.

Tools are tested at three levels too. Host tests cover each policy, the
question and both answers, a cancel while the question is open, the cap on a
result, a source that fails or is late, and a provided tool whose client
withdraws or never answers. Adapter tests send every kind of command over a
content-script port, check where an invocation is sent, and drive the content
script's side with a stand-in for `chrome`. The MCP client is tested against a
server behind `fetch`. The browser test asks, denies and allows on the tools
page, runs a tool the page provides and a tool of a fixture MCP server, and in
the extension reads a page through the content script after the panel asked.
On the example's tool site it uses the tools that page provides: a read that
runs without a question, a replacement whose question names the input and the
size of the change, a no that leaves the input as it was, a yes and the page's
undo, a tool opened and a tool run with other options, all of it after a
reload, then the whole page through axe in both themes and the same run under
a policy with no exception.

The content-script client is tested at both ends too. Adapter tests check that
it is refused while `contentClients` is off and on the page port always, which
commands it may send and which it is refused by default and by choice, which
events it receives, and that it waits for a hidden page to be shown and stops
once the extension is gone. In the browser the example's page chat runs in a
page under a policy with no exception: it starts a run that reads the page
after an approval, finds its session after a reload, reports no violation,
and the side panel lists the same session. The page's own script records that
a capture listener sees the keys and a bubbling one does not.

The lifecycle work of v0.7 is tested the same way. Host tests cover input
during a run in both modes, a resume with and without decisions, a session that
outgrows its window at the start of a run and in the middle of one, a summary
that fails, and images from the request to the store and back. The SharedWorker
adapter is tested over real `MessageChannel`s with a stand-in for Web Locks
that can make a page disappear. The extension adapter's keep-alive runs on fake
timers. In the browser, a run started in one tab completes after that tab is
closed, an interrupted run is continued through the chat, an image is chosen,
sent and drawn under a strict Content Security Policy, and a conversation is
summarized with its mark on screen. `e2e/lifetime.mjs` is a measurement and not
a test: it starts a browser of its own, with nothing attached to it, and
reports whether a run survives a closed side panel.

Node 22 has no `navigator.locks`, so the web adapter test installs a stub with
the same `ifAvailable` contract. Node 24 runs the real implementation. The CI
workflow is set up to run both.

Tests that need a model to say something particular use a scripted one
(`packages/runtime-host/test/scripted-model.ts`): it gives the replies it was
handed, in order, and records every request, which is how a test reads what the
next request carries after a cancelled run.

Two fixtures stand in for a model endpoint, and neither needs a network:

- In unit tests, `test/fixtures/openai-endpoint.ts` is an OpenAI-compatible
  endpoint as a `fetch` function. The real pi-ai client talks to it, and it can
  be switched into the failures a browser runs into.
- In the browser smoke test, `e2e/model-endpoint.mjs` serves the same API from
  its own port, so a page sees another origin and CORS applies for real. Its
  path selects the behaviour: with CORS headers, without them, always 429, or a
  web page instead of the API.

The smoke test adds a provider through the settings UI, tests it, picks its
model and completes a run that uses a tool, in the web example and in the
extension. It reads the page's database to check that the key is not stored in
the clear. It checks each reason a connection test can give against the
browser's own network stack, including a page served under a strict Content
Security Policy.

One step cannot be automated: Chrome's permission prompt. The smoke test
records the call to `chrome.permissions.request` and checks that it names the
entered host only. The grant itself comes from the test copy of the manifest.

The gateway fixture intercepts requests in the browser and replays OpenAI-style
SSE, so the gateway route is exercised the same way.

The chat app is tested at two levels. In Node, its parts are rendered to
markup: what the Markdown renderer does with hostile input, how the transcript
pairs tool calls with results and windows a long session, and the rules of the
label catalog. In the browser, the smoke test checks what only a browser can
show:

- A page without a framework mounts the chat with one call, completes a run
  that uses a tool, draws its own card for that tool, and drives the chat
  through the handle. A second page does the same with the custom element.
- Style isolation in both directions. The computed style of every element of
  the chat is the same on a page whose stylesheet attacks every element, and
  page elements that carry the chat's class names look the same with the chat
  mounted and without.
- Both ways to embed run under a Content Security Policy with no exception,
  with no violation reported.
- The whole flow with the keyboard alone, including where the focus goes.
- An accessibility check by axe-core of every view, in both themes. The check
  asserts that it reached inside the shadow root.
- The transcript follows output until the reader scrolls away.

What is published is tested as it is published. `scripts/check-packages.mjs`
packs every package, installs the archives into a project outside the
workspace, type-checks every entry point there without skipping the libraries'
own types, and loads each in Node. `scripts/api-report.mjs` writes the public
API of every package to [docs/api](./api) and fails in CI when the build and
those files differ, so a change to the API is a change a reviewer sees. The
bundle check reports what each package ships, gzipped, so a change that makes
one bigger shows it.

What [versioning.md](./versioning.md) promises about a newer host is tested
where it is decided: the guards accept a message with a part of an unknown
kind and drop an event of an unknown kind, and the transcript draws what it
knows.

The defects a review found in the lifecycle code each have a test that fails
on the code as it was: input lost with its host, the same input admitted
twice, a write that fails halfway, input after a stop, two inputs or two
resumes at the same moment, a summary lost to a later failure, and a call that
was only asked about counted as possibly run.

The strict pages of the browser test also require Trusted Types, with no
policy allowed for the chat and one, `lit-html`, for the page with generated
interface.

`e2e/firefox-smoke.mjs` runs the same web checks in Firefox, and the example
extension's Firefox builds, Manifest V2 and V3, each installed as a temporary
add-on. Playwright drives a stock Firefox over WebDriver BiDi, which cannot
open an extension's own pages, so the extension is checked through the chat
inside a page, and with a run of a minute that no client watches. Where the
test driver behaves differently in Firefox, `e2e/firefox-driver.mjs` makes up
for it and says why.

`e2e/bench-sessions.mjs` is a measurement like `e2e/lifetime.mjs`: it fills a
session with up to 50,000 messages and reports how long the page, a switch of
session and a run take. Its numbers are in the
[roadmap](./roadmap.md#v10-hardening-and-release).

## 15. Known limitations

These are properties of the current design, not bugs to be patched one by one.
Each maps to a milestone in [roadmap.md](./roadmap.md).

| Limitation                                                           | Effect                                                                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Only API keys can be stored through the protocol                     | No OAuth sign-in for providers that offer one                                                                                      |
| Passphrase mode has no protocol and no UI                            | The application asks for the passphrase itself, and a service worker needs it again after every restart                            |
| `ProviderSettings` does not offer built-in providers                 | They are enabled through `client.providers.put`                                                                                    |
| The headers a client library adds cannot be switched off             | An endpoint whose CORS policy refuses them cannot be reached from the web target                                                   |
| Unknown model limits fall back to fixed defaults                     | A long conversation on a small model fails at the provider, and long replies stop at 4,096 tokens until the user states the limit  |
| A connection test with a model is a real request                     | It costs a few tokens                                                                                                              |
| A lost event is noticed when the next one arrives                    | If the last event of a run is lost, a client shows the run as running until it loads the session again                             |
| A tab that does not own a run resynchronizes from the store          | After a missed event it can lag by up to a second, until the owner's next write                                                    |
| A host cannot rename or delete a session while another host runs it  | The command fails with `SESSION_BUSY` in the other tab                                                                             |
| `session.get` returns every message                                  | A very long session is loaded and sent whole when it is opened. Measured: 50,000 messages, 40 MB, open in a third of a second      |
| A session's records are never compacted                              | Storage grows until the user deletes sessions. `storage.usage` shows how much                                                      |
| Files other than images cannot be attached                           | An input takes PNG, JPEG, GIF and WebP. A tool result that holds an image shows `[image]`.                                         |
| An image is sent again with every request                            | Until it is summarized away. It counts as 1 200 tokens in the host's estimate, whatever the provider charges                       |
| With a host per tab, a run cannot outlive its tab                    | Use the SharedWorker host where the browser has one. An interrupted run can be continued                                           |
| With a host per tab, input during a run works in the owning tab only | Another tab gets `SESSION_BUSY`                                                                                                    |
| The size of a request is estimated, not counted                      | A request may still be refused by a provider whose tokens are smaller than the estimate assumes. The reserve can be raised         |
| A summary replaces what it covers for the model                      | Detail the summary left out is on screen and in the store, and no longer in front of the model                                     |
| Keeping the worker awake was measured with the demo model            | A run of 107 seconds, on one Chrome version. Real streams and longer runs were not measured                                        |
| A question to the user does not outlive its host                     | Reloading the page that runs the agent interrupts the run. The call is recorded as not run, and what was allowed is asked again    |
| An extension has the tools of one page at a time                     | The tab in front when the run starts. A run does not follow the user to another tab.                                               |
| The chat inside a page is part of that page                          | A capture listener of the page sees what is typed, and a compromised renderer can use the client. A frame isolates better          |
| MCP servers are set in code, with a fixed token                      | No sign-in with OAuth, no servers added by the user, no resources or prompts                                                       |
| A task is neither recorded nor deduplicated                          | If the worker stops mid-task the caller calls again, which is a second model call                                                  |
| The label catalog ships two languages                                | English and Simplified Chinese. An application adds another by passing every label                                                 |
| Session search reads titles, in the browser                          | It loads the rest of the list first, and does not look inside messages                                                             |
| The transcript is windowed, not virtualized                          | The latest 60 messages are drawn first. Showing thousands at once is as slow as their number                                       |
| Markdown is a subset                                                 | No footnotes, task lists, math or HTML. Code highlighting knows comments, strings, numbers and keywords, not each language         |
| The floating window is positioned against the viewport               | An ancestor with a transform or a filter captures it. Mount a floating chat near the end of the body                               |
| The chat cannot be drawn on a server                                 | It needs a shadow root. `Chat` renders an empty element until it runs in a browser                                                 |
| A generated surface cannot be changed by a later answer              | Every answer draws a new surface                                                                                                   |
| A surface appears when its block is complete                         | Nothing of it is drawn while the block arrives                                                                                     |
| Generated interface was tested with a scripted model only            | How reliably a given model writes valid blocks is not known                                                                        |
| A run has no limit on turns or tokens                                | The user stops it. `beforeToolCall` and `onTrace` are where an application counts and refuses                                      |
| Only Chrome and Firefox were tested                                  | Safari is assessed on paper in [compatibility.md](./compatibility.md#browsers). Firefox's sidebar and options page were not driven |
| No release has been published                                        | The release workflow and the upgrade rules of [versioning.md](./versioning.md) have not met a real release                         |
