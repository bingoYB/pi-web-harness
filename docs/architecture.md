# Architecture

**English** · [简体中文](./architecture.zh-CN.md)

This document describes Pi Web Harness as it is now: v0.1, plus the direct model
access that the v0.2 milestone adds. It covers what the parts are, how they
talk, and which rules hold them together. Where the code falls short of the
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
    UI["UI: @pi-web/ui-react or your own"]
    HostTools["Host tools"]
  end
  UI --> Client["@pi-web/client"]
  Client -->|ClientTransport| Adapter["@pi-web/adapter-web or @pi-web/adapter-webextension"]
  Adapter --> Host["@pi-web/runtime-host"]
  HostTools --> Host
  Host --> Agent["pi-agent-core Agent"]
  Host --> Store[("@pi-web/persistence")]
  Host -->|"which model"| Binding["@pi-web/model-pi-ai"]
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
  subscribe(listener: (event: SessionEvent) => void): () => void;
}
```

A runtime host implements this interface directly. An adapter either hands the
host to the client as is, or puts a channel in between and implements the
interface on the far side.

## 3. Packages

| Package                | Depends on                                              | Responsibility                                                                                                  |
| ---------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `protocol`             | nothing                                                 | Domain types, commands, events, `HarnessError`, runtime type guards                                             |
| `client`               | `protocol`                                              | The public SDK surface over a `ClientTransport`                                                                 |
| `persistence`          | `protocol`, `idb`                                       | `Store` interface with IndexedDB and in-memory implementations, schema migrations, the credential vault         |
| `runtime-host`         | `protocol`, `persistence`, `pi-agent-core`, `pi-schema` | Command dispatch, run admission and ownership, event publishing, tasks, the model resolver seam                 |
| `model-pi-ai`          | `protocol`, `persistence`, `pi-ai`                      | The provider registry and its connection test, endpoint kinds, bindings for a fixed pi-ai model, the demo model |
| `adapter-web`          | `client`, `persistence`, `protocol`, `runtime-host`     | In-page host plus cross-tab event relay and cancel routing                                                      |
| `adapter-webextension` | `client`, `persistence`, `protocol`, `runtime-host`     | Service worker host, port wire format, reconnecting page client, host permission helpers                        |
| `ui-react`             | `client`, `protocol`, React (peer)                      | `useSession`, `useProviders`, `useModels`, `SessionPanel` and `ProviderSettings`                                |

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
  model["model-pi-ai"] --> protocol
  model --> persistence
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

Each package exposes its API from `src/index.ts`, which only re-exports. Inside
the workspace, `exports` points at the TypeScript source so nothing needs
building during development. `publishConfig.exports` points at `dist` for
publishing.

Two more packages are planned for the UI layer, `chat` and `a2ui`. Section 12
describes them.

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

`createWebHarness` builds a host inside the page. Every tab that opens the same
`databaseName` gets its own host over the same IndexedDB database, so the tabs
are peers.

- **Events.** A host publishes snapshots to its own listeners and to
  `BroadcastChannel("pi-web/v1/<databaseName>")`. Each adapter forwards what it
  hears on the channel to its local listeners, so a tab sees runs that another
  tab owns.
- **Ownership.** The host that admits a run holds the Web Lock for it. Other
  hosts cannot acquire it while that tab is alive.
- **Cancellation.** `run.cancel` goes to the local host first. If the host
  answers `NOT_OWNER`, the adapter posts a cancel request on the channel and
  waits for the owner to acknowledge. With no acknowledgement in 5 seconds the
  call fails with `OWNER_UNAVAILABLE`.

The adapter refuses to start without `navigator.locks`, which requires a secure
context (`WEB_LOCKS_REQUIRED`).

A run lives and dies with the tab that owns it. Closing that tab interrupts the
run, and the other tabs observe it as `interrupted`.

### 4.2 Browser extension

```mermaid
flowchart LR
  subgraph Pages["Extension pages"]
    UI["UI"] --> EC["connectExtensionClient()"]
  end
  subgraph SW["Service worker"]
    BG["startExtensionHost()"] --> H["Runtime host"]
    H --> T["Tools using chrome.* APIs"]
  end
  EC <-->|"runtime.Port, named @pi-web/harness/v1"| BG
  H <--> DB[("IndexedDB, extension origin")]
  H -->|fetch| P["Model endpoint"]
  CS["Content scripts"] -.->|refused| BG
```

Extension pages are the side panel, a popup or the options page.
`startExtensionHost` is called at the top level of the service worker. It must
register `chrome.runtime.onConnect` synchronously, because that is what lets
Chrome start the worker when a page connects.

- **Admission.** The host accepts a port only if it carries the harness port
  name, its sender is this extension, and its sender URL is under the
  extension's own root. Content scripts are disconnected before any handler is
  attached.
- **Wire format.** Pages send `{ type: "request", id, command }`. The host
  answers `{ type: "result", id, value }` or `{ type: "failure", id, code,
  message }`, and pushes `{ type: "event", event }`.
- **Reconnect.** `connectExtensionClient` reopens a dropped port with backoff
  from 100 ms up to 5 s. Pending requests fail with `DISCONNECTED`. They are not
  resent, because a request may have committed before the port dropped. After a
  reconnect the client reloads a snapshot for every subscribed session.
- **In the worker.** `startExtensionHost` also returns a `client` bound to the
  host without a port. Worker code that starts work on its own, such as a
  context-menu handler, uses it.
- **Reaching endpoints.** Model requests leave from the worker, which needs
  host permission for each endpoint. [Section 8.4](#84-reaching-an-endpoint)
  describes how a page asks for it.

The service worker is the single host. If Chrome stops it during a run, the lock
is released with it, and the next host instance marks the run `interrupted`. A
task that was in flight is simply lost, and its caller sees `DISCONNECTED`.

## 5. Protocol

Version 1 of the protocol is small on purpose.

**Commands.** Every command is `{ v: 1, type, ... }`:

| Type               | Fields                                              | Result               |
| ------------------ | --------------------------------------------------- | -------------------- |
| `session.create`   |                                                     | `Session`            |
| `session.get`      | `sessionId`                                         | `Session`            |
| `session.list`     |                                                     | `Session[]`          |
| `run.start`        | `sessionId`, `requestId`, `input`, optional `model` | `{ id }`             |
| `run.cancel`       | `runId`                                             | `null`               |
| `memory.put`       | `entry`                                             | `null`               |
| `memory.search`    | `scope`, `query`, `tags`                            | `MemoryEntry[]`      |
| `memory.delete`    | `scope`, `id`                                       | `null`               |
| `task.list`        |                                                     | `TaskInfo[]`         |
| `task.run`         | `id`, `name`, `input`                               | `TaskResult`         |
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

The three `task` commands are described in [section 11](#11-tasks), and the
`provider`, `credential` and `model` commands in [section 8](#8-models). No
command returns a stored key. On a host that runs one fixed model, `model.list`
answers with an empty list, `model.default` with `null`, and the commands that
manage providers fail with `PROVIDERS_UNAVAILABLE`.

**Events.** There is one event kind, a full snapshot:

```ts
interface SessionEvent {
  kind: "snapshot";
  sessionId: string;
  sequence: number;
  snapshot: Session; // { id, sequence, messages, run, model? }
}
```

`sequence` increases by one on every write to a session. A client keeps the
highest sequence it has seen and drops anything older, so snapshots that arrive
late or twice are harmless. Because every event is the whole state, a client
that missed events only needs the newest one.

**Validation.** Both directions are checked at the boundary. The host rejects
anything that is not a well-formed `Command` (`INVALID_COMMAND`). The client
rejects responses that are not what the command promises (`BAD_RESPONSE`).

**Errors.** Failures cross the boundary as `HarnessError` with a stable `code`:

| Code                    | Raised by        | Meaning                                                                                  |
| ----------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `INVALID_COMMAND`       | host             | The command failed validation                                                            |
| `SESSION_NOT_FOUND`     | store            | No such session                                                                          |
| `SESSION_BUSY`          | host             | The session already has a running run                                                    |
| `REQUEST_CONFLICT`      | host             | A `requestId` was reused with different input, or a task invocation id is already in use |
| `RUN_NOT_FOUND`         | host             | `run.cancel` named an unknown run                                                        |
| `NOT_OWNER`             | host             | The run is owned by another host                                                         |
| `LOCK_BUSY`             | host             | The lock for a new run could not be acquired                                             |
| `HOST_CLOSED`           | host             | The host has been disposed                                                               |
| `TASK_NOT_FOUND`        | host             | No task has that name                                                                    |
| `INVALID_TASK`          | host             | A task definition, or the request it prepared, cannot be used                            |
| `INVALID_TASK_INPUT`    | host             | The input does not match the task's `inputSchema`                                        |
| `INVALID_TASK_OUTPUT`   | host             | The model's result does not match the output schema                                      |
| `TASK_TURN_LIMIT`       | host             | A looping task did not finish within `maxTurns`                                          |
| `TASK_FAILED`           | host             | `prepare` threw, or the provider failed                                                  |
| `TASK_CANCELLED`        | host, client     | The invocation was cancelled                                                             |
| `INVALID_OPTIONS`       | host             | The host was given no model source, or two                                               |
| `MODEL_REQUIRED`        | registry         | No model was named, and there is no default and no fallback                              |
| `MODEL_NOT_FOUND`       | host, registry   | The named model does not exist, or the host runs one fixed model                         |
| `PROVIDER_NOT_FOUND`    | registry         | No provider has that id                                                                  |
| `INVALID_PROVIDER`      | registry         | A profile this host cannot use, or one that would expose a secret                        |
| `PROVIDERS_UNAVAILABLE` | host             | The host has no provider registry                                                        |
| `MODEL_LIST_FAILED`     | registry         | The endpoint could not be asked for its models                                           |
| `VAULT_LOCKED`          | vault            | The passphrase is missing or wrong                                                       |
| `VAULT_UNREADABLE`      | vault            | A stored credential cannot be decrypted                                                  |
| `BAD_RESPONSE`          | client           | The host returned an unexpected shape                                                    |
| `WEB_LOCKS_REQUIRED`    | web adapter      | No Web Locks in this context                                                             |
| `OWNER_UNAVAILABLE`     | web adapter      | The owning tab did not acknowledge a cancel                                              |
| `DISPOSED`              | web adapter      | The harness has been disposed                                                            |
| `DISCONNECTED`          | extension client | The port dropped with the request in flight                                              |
| `HOST_ERROR`            | extension host   | An error without a code reached the port                                                 |

## 6. Run lifecycle

```mermaid
stateDiagram-v2
  [*] --> running: run.start admitted
  running --> completed: agent finished
  running --> failed: provider or loop error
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

`run.start` is the only command that needs care, because it starts work that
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
  H->>S: one transaction: dedupe, check busy, mark running
  H-->>C: run id
  H-)C: snapshot
  H->>A: prompt(input)
  loop each turn
    A->>M: streamFn(model, context)
    M-->>A: tokens and tool calls
    A->>H: message and tool events
    H->>S: write snapshot
    H-)C: snapshot
  end
  H->>S: final status, commit transcript on success
  H-)C: snapshot
  H->>H: release the lock
```

The admission transaction does three things atomically:

1. **Deduplicate.** If `requestId` was admitted before, return the run it
   created. If the input differs, fail with `REQUEST_CONFLICT`.
2. **Serialize.** If the session has a running run, fail with `SESSION_BUSY`.
3. **Commit.** Record the request, set the run to `running`, append the user
   message and bump the sequence.

This makes `run.start` safe to retry. A caller that loses the response, for
example across an extension reconnect, sends the same `requestId` again and gets
the same run. Two hosts that receive the same request concurrently agree on one
run, and the one that lost the race releases its lock.

The model is resolved before admission. A model that does not exist therefore
rejects the command with nothing recorded: no user message, no run. A retried
request is not resolved again. Its run keeps the model it started with, even if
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

While the agent runs, the host listens to its events and rewrites the session
snapshot on `message_end`, `tool_execution_start`, `tool_execution_end`, and on
`message_update` at most once every 35 ms. Each write bumps the sequence and
publishes a snapshot.

Every write first checks that the session's run is still this run. If not, the
write is rejected with `NOT_OWNER`, so a host that lost ownership cannot
overwrite the session.

Tool calls are tracked on the run as `running`, then `completed` or `failed`.

### 6.4 Completion

When `prompt` returns, the host writes the final status:

- `cancelled` if the last assistant message was aborted,
- `failed` if the agent or the provider reported an error,
- `completed` otherwise.

A provider's error message is stored and shown, so it first passes through the
binding's `redact`, which removes a key the provider may have echoed.

The model-facing history (`transcript`) is committed only for `completed` runs.
A failed or cancelled run leaves its visible messages in the snapshot but adds
nothing to what the model will see next time.

### 6.5 Recovery

A host recovers lazily. Whenever it reads a session whose run is `running`, it
tries to take that run's lock. If it gets the lock, the owner is gone: the run
becomes `interrupted`, and any tool call still `running` becomes `unknown`.

`unknown` is honest. The tool may or may not have taken effect, and the harness
cannot know. It never re-executes a tool on its own. The application decides.

### 6.6 Cancellation

`run.cancel` aborts the agent if this host owns the run. Tools receive the abort
signal and are expected to honour it. If another host owns the run the command
fails with `NOT_OWNER`, which the web adapter turns into a routed cancel
(section 4.1).

## 7. Persistence

`Store` is a narrow interface: `create`, `get`, `list`, `update` for sessions,
`put`, `search`, `delete` for memory, and three small key-value stores for
provider profiles, sealed credentials and settings. `update` takes a synchronous
callback and runs the read and the write in one transaction. Every invariant in
section 6 depends on that.

The IndexedDB implementation is at database version 2:

| Store         | Key                               | Value                                                                      | Since |
| ------------- | --------------------------------- | -------------------------------------------------------------------------- | ----- |
| `sessions`    | `snapshot.id`                     | `SessionRecord`                                                            | 1     |
| `memory`      | `[scope, id]`, indexed by `scope` | `MemoryEntry`                                                              | 1     |
| `providers`   | provider id                       | `ProviderProfile`                                                          | 2     |
| `credentials` | provider id                       | One sealed credential                                                      | 2     |
| `settings`    | name                              | The default model, the models an endpoint listed, the vault's key material | 2     |

A `SessionRecord` holds three things with different audiences:

| Field        | Audience  | Content                                                       |
| ------------ | --------- | ------------------------------------------------------------- |
| `snapshot`   | Clients   | What the UI shows: text messages and run status               |
| `transcript` | The model | pi-agent-core messages, committed at completed run boundaries |
| `requests`   | Admission | `requestId` to `runId`, for idempotency                       |

Keeping the display projection apart from the model history is intentional. The
UI gets a stable, validated shape. The model gets exactly what the agent
produced, including content a UI would not render.

**Migrations.** The schema is a list of steps. Step `n` takes a database from
version `n` to `n + 1` inside the IndexedDB upgrade transaction, and a database
of any older version runs the steps it has not seen. A released step is never
edited. A v0.1 database opens with its sessions and memory intact, and a test
builds one to prove it. When a newer build in another tab asks to upgrade, an
open connection closes itself instead of blocking the upgrade, and that tab
works again after a reload.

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
}
```

`ref` is undefined when the caller named no model, and the resolver then
answers with its default.

pi-ai loads each wire API implementation lazily, so in a page the SDK for an
API arrives in its own chunk on first use.

### 8.1 Provider registry

`createProviderRegistry` in `model-pi-ai` is the resolver for the project's main
scenario: the user adds a provider, enters a key and picks a model. It also
implements the management interface that the host maps the `provider.*`,
`credential.*` and `model.*` commands onto, so a settings screen is ordinary
client code.

```ts
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";

const store = createIndexedDBStore("my-app");
const harness = await createWebHarness({
  store,
  models: createProviderRegistry({ store, kinds: [openAICompatible] }),
});
```

A **provider profile** is non-secret configuration, kept in the store:

| Field     | Meaning                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------- |
| `id`      | A stable slug, chosen at creation                                                                     |
| `name`    | What the user calls it                                                                                |
| `kind`    | `openai-compatible`, `anthropic-compatible` or `builtin`                                              |
| `baseUrl` | The endpoint, for the compatible kinds                                                                |
| `headers` | Extra request headers. Every client can read them, so the registry refuses the ones that carry a key. |
| `models`  | Models entered by hand, each with optional limits                                                     |

Which kinds a host supports is the application's choice, and a size decision:

- An **endpoint kind** is a module, `@pi-web/model-pi-ai/openai-compatible` or
  `@pi-web/model-pi-ai/anthropic-compatible`. It brings the pi-ai API
  implementation for its wire format and knows how to ask an endpoint for its
  models. Only the kinds passed in `kinds` reach the bundle. That matters most
  in an extension service worker, which cannot load code on demand and so
  carries every API it registers.
- A **built-in provider** is a pi-ai provider factory passed in `builtins`,
  such as `openaiProvider`. Its profile carries the factory's id, and the
  provider brings its own address and model catalog.

**Models.** A provider's model list is what the user entered merged with what
the endpoint listed, and the user's fields win. The endpoint's list is kept in
the store, so it is known after a restart without another request. Neither API
reports limits. A model whose limits nobody stated gets a context window of
128,000 tokens and an output limit of 4,096. The window errs high: a real limit
is then reported by the provider, where a window that is too small would
silently starve the reply. The output limit errs low, because providers reject a
request that asks for more than the model can write.

**Choosing a model.** `run.start` may name a `model`. Without one the registry
answers with the **default model**, which the user sets through
`model.setDefault`. A task that names no model gets the same one. While there is
no default, the registry uses the binding passed as `fallback` if there is one,
and fails with `MODEL_REQUIRED` otherwise. A session records the model of its
last run as `session.model`, so a client can keep a conversation on the model it
started with, and `SessionPanel` does. The host does not do it on its own: a run
that names no model always gets the default.

**Across contexts.** Each host has its own registry over the shared store. A
registry reads the profile from the store whenever it resolves, so a provider
that another tab added or changed is seen without a restart. There is no event
for such a change yet. `ui-react` loads its lists again when a page regains
focus.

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
asks for the endpoint's scheme and host and nothing wider. The worker passes
`hasEndpointPermission` to the registry as `canReach`, which is how a connection
test can answer `permission_required`.

Which hosted APIs accept a browser's request changes over time.
[compatibility.md](./compatibility.md) records what was checked, and when.

## 9. Tools

A tool is a pi-agent-core `AgentTool`: a name, a description, a JSON Schema for
parameters and an `execute` function that receives an abort signal.

Tools are registered on the host and execute in the host's context. This is what
gives each target its reach:

- In a web app the host is in the page, so a tool can read application state.
- In an extension the host is in the service worker, so a tool can call
  `chrome.tabs`, `chrome.scripting` and other privileged APIs.

`beforeToolCall` is passed through to pi-agent-core. It runs after arguments are
validated and can block the call. This is the hook for permission policy.

There is no path yet for a tool to run in a different context from the host, and
no protocol for asking the user to approve a call.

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
| `model`                    | A reference to one of the user's models, or a pi-ai model object. Default: the host's default model.                             |
| `outputSchema`             | Replaces the definition's schema                                                                                                 |

Everything in the request may depend on the input and on host state. A task can,
for example, build its schema from the categories the user already has.

**Invocation.** `task.run` carries an invocation id chosen by the client, the
task name and the input. It resolves once, with a `TaskResult`:
`{ id, name, output, text, requests, truncated, tools, usage }`. There are no
task events. Only the name crosses the boundary: passing the definition to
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

A task with `loop: false` never makes a second request to repair a result. An
invalid result fails with `INVALID_TASK_OUTPUT`, the message says what did not
match, and the caller decides what to do.

**Limits and cancellation.** A loop that still wants tools after `maxTurns`
requests fails with `TASK_TURN_LIMIT`, and the next request is not sent.
`client.tasks.run` accepts an `AbortSignal`. Aborting it sends `task.cancel`,
the host aborts the agent, and the call rejects with `TASK_CANCELLED`. Disposing
a host cancels its tasks. The extension host also cancels the tasks of a page
whose port closes, since their results have nowhere to go.

**What a task does not do.** It does not stream partial output. It is not
recorded, so it cannot be recovered or deduplicated: if the worker stops in the
middle, the caller sees `DISCONNECTED`, and calling again is a second model
call. And it does not see a conversation. A model call that belongs in a session
is a run.

## 12. UI

### 12.1 What exists today

`ui-react` is a thin layer over the client:

- `useSession(client, id)` subscribes to one session and returns the latest
  snapshot.
- `useProviders(client)` and `useModels(client)` load what the user configured,
  and load it again when a component reports a change or the page regains
  focus.
- `SessionPanel` is a complete surface: session picker, model picker,
  transcript, composer, status and a stop button. The model picker appears when
  the host has models to choose from.
- `ProviderSettings` is where the user adds a provider, stores its key, tests
  the connection and picks the default model. Its `requestAccess` prop is the
  hook for an extension's permission request.

The components work identically on both targets because they only know the
client. Their labels are currently fixed in Chinese.

They are a demonstration, not a product surface. They render plain text, they
need React in the application that hosts them, and their styles are ordinary
global CSS. The hooks are what the chat app of section 12.2 will be built on.

### 12.2 Target: a conversation window you embed

_Planned. Nothing in this section is built yet. The milestone is
[v0.4 in the roadmap](./roadmap.md#v04-embeddable-chat-app)._

The UI this project is heading for is a complete conversation window, at the
level of [Pi Web](https://github.com/agegr/pi-web), the browser UI for the pi
coding agent. The difference is in how it is delivered. Pi Web is an application
with its own server. The chat app here is a part that another application
mounts. It has no page, no route and no server of its own.

```mermaid
flowchart TB
  subgraph App["Your application"]
    Mount["An element you provide"]
  end
  Mount --> Shell["chat: mountChat() and the pi-web-chat element"]
  Shell --> Components["ui-react components: Chat and its parts"]
  Components --> Hooks["ui-react hooks"]
  Hooks --> Client["@pi-web/client"]
  Components -.->|"part renderers"| A2UI["a2ui, optional"]
```

It is built in three layers, and an application can stop at any of them:

| Layer       | Package               | What it is                                                                                 | For                                        |
| ----------- | --------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Hooks       | `ui-react`            | State with no markup: sessions, a run, providers, models, approvals                        | Applications that draw their own UI        |
| Components  | `ui-react`            | `Chat` and its parts: transcript, composer, session list, settings, model picker           | React applications                         |
| Embed shell | `chat`, a new package | `mountChat(element, options)` and a `<pi-web-chat>` custom element. Carries its own React. | Any application, whatever it is written in |

The design holds to these rules:

- **It is a view.** The chat app takes a `client` and nothing else from the
  harness. The application still creates the host, registers tools and chooses
  the model binding. The dependency rule from section 3 stays true: no UI
  package imports the host or the store. The same chat app therefore runs in a
  web page, an extension side panel, a popup, or an extension page framed into
  a site.
- **It does not leak.** The chat app renders into a shadow root. Its styles
  do not reach the application, and the application's styles do not reach it.
  Theming crosses that boundary on purpose, through CSS custom properties.
  Menus and dialogs stay inside the same root. The chat app adds no global
  styles and nothing on `window`.
- **It fits the space it is given.** Layout responds to the size of its
  container, not of the viewport, because the container may be a sidebar 320
  pixels wide. There are two layouts: `inline` fills the element the
  application provides, and `floating` is a launcher button with a window above
  the page.
- **The application stays in charge.** The session list, the settings and the
  model picker can each be switched off, so an application that fixes the model
  hides what its users must not change. A handle lets the application open the
  window, select a session or send a message. Callbacks report what the user
  did.
- **Parts are drawn through a registry.** Every kind of message part has a
  renderer, and an application can replace one, for example to draw its own
  card for one of its tools. The registry is also where A2UI plugs in.
- **It loads in pieces.** Markdown, syntax highlighting, settings and A2UI are
  separate chunks, loaded on first use.

What the window contains:

| Area       | Content                                                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| Sessions   | List, create, switch, rename, delete, search, running state                                                                 |
| Transcript | Streaming Markdown, code blocks, thinking, tool calls with arguments, results and status, errors, usage, compaction markers |
| Composer   | Multi-line input, send and stop, model picker, image attachments, input while a run is active                               |
| Approvals  | A prompt in the transcript when a tool asks first                                                                           |
| Settings   | Providers, keys, connection test, models, language, theme                                                                   |

Each area arrives when the protocol under it does, and the roadmap says when.
Pi Web's file browser, Git views, terminal and plugin management depend on a
server and a file system. They have no counterpart here.

The transcript renders model output, which is untrusted. Markdown is sanitized
and raw HTML in it is not rendered. Remote images are not loaded unless their
origin is allowed, because an image URL can carry data out of the page.

### 12.3 Optional: generative UI with A2UI

_Planned, and off by default. The milestone is
[v0.5 in the roadmap](./roadmap.md#v05-generative-ui-with-a2ui)._

[A2UI](https://a2ui.org) is an open protocol for generative UI. The model does
not write markup or code. It emits JSON messages that describe a _surface_ built
from a _catalog_ of components the application has allowed, and a renderer draws
that surface with real components. What the user does on a surface travels back
to the agent as a message.

A2UI changes what the model is asked to produce, and it adds a trust boundary.
So it is a capability an integrator switches on, at two ends, and each end is
off unless asked for:

- **On the host**, the integrator passes the catalogs the model may use.
  Without them the host adds nothing to the prompt and parses nothing.
- **In the UI**, the integrator passes an A2UI renderer to the chat app.
  Without it the client declares no A2UI capability, and the host leaves A2UI
  out of that run even when it has catalogs.

An application that enables neither ships no A2UI code.

```mermaid
sequenceDiagram
  participant U as User
  participant R as Chat app with the A2UI renderer
  participant H as Runtime host
  participant X as A2UI format in the host
  participant M as Model endpoint
  R->>H: run.start, with the catalogs this client can draw
  H->>X: begin the run
  X-->>H: prompt addition for those catalogs
  H->>M: request
  M-->>H: text with A2UI blocks, streamed
  H->>X: assistant text
  X-->>H: text parts and validated A2UI messages
  H-)R: message events carrying a2ui parts
  R->>R: draw the surface in the transcript
  U->>R: presses a button on the surface
  R->>H: run.start, the input is the A2UI action
  H->>M: next turn, with the action as user input
```

- **Parts, not a side channel.** Validated A2UI messages are stored in the
  session as parts of the assistant message, in order. A client rebuilds every
  surface by replaying the session, so a reload or a reconnect works as it does
  for text.
- **Checked before it leaves the host.** The model's output is compiled and
  checked against the catalogs in the host. Only messages that pass reach a
  client. A rejected block is reported back to the model so that it can correct
  itself.
- **An action is a run.** Pressing a button starts a run whose input is the
  A2UI action. It carries a `requestId` like any other `run.start`, so a
  repeated click does not run twice.
- **One package knows A2UI.** A new `a2ui` package has a host entry and a UI
  entry, and the two do not import each other. `runtime-host` gains a general
  seam for a response format and does not import the A2UI libraries.

Generated UI is model output, and the model may have read a page that tries to
steer it. These rules do not depend on the model behaving:

| Risk                                                               | Rule                                                                                                |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| A surface loads an image, video or audio URL that carries data out | Remote media is blocked unless its origin is on the integrator's allow-list                         |
| A button opens a link the model chose                              | Links open only on a user gesture, only to `http` and `https`, and the destination is shown first   |
| A surface imitates the application or asks for a secret            | Surfaces are drawn inside the transcript in a marked frame and cannot leave the chat window         |
| A surface is very large                                            | Limits on components per surface and on data size, enforced in the host                             |
| An action triggers work                                            | An action only becomes the input of a run. Tool calls in that run pass the same policy as any other |

## 13. Security model

**Trust boundaries.**

| Boundary                   | Rule                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client to host             | Commands are validated before dispatch. A client can only do what the protocol allows.                                                                                          |
| Client to task             | A client names a task and supplies its input. The prompt, the tools and the model come from host code, and `inputSchema` is checked before any of it runs.                      |
| Client to credentials      | A client can replace or clear a key, and can ask whether one exists. No command and no event carries a key back.                                                                |
| Web page to extension host | Only the extension's own pages may connect. A web page or content script cannot reach the host.                                                                                 |
| Model output to tools      | Tool arguments come from the model and are untrusted. Schemas are validated by pi-agent-core, and `beforeToolCall` can veto.                                                    |
| Tool results to model      | Page content returned by a tool is data, and may contain text that tries to instruct the model. Tools with side effects need a policy that does not rely on the model behaving. |

The planned UI layer adds one more boundary, from model output to rendered UI.
Sections 12.2 and 12.3 cover it.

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
in IndexedDB under the page's or the extension's origin. Browser profile access
is access to that data. Keys are sealed as described above.

**Network.** The only outbound requests go to the endpoints the application or
the user configured: model requests, model listings and connection tests. A
connection test that gets no response sends one more request to the same URL,
without the key, to tell a CORS refusal from a server that is not there. The
harness has no telemetry.

## 14. Testing

| Layer             | Tool                                            | What it covers                                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and contract | Vitest in Node, `fake-indexeddb`                | Admission, deduplication across hosts, cancellation, recovery, memory, transcript restore, tasks, port admission, reconnect, schema migration, the credential vault, the provider registry, every connection test reason, that no command returns a key |
| Browser smoke     | `playwright-core` driving an installed Chromium | Built examples end to end: tool round trip, persistence across reload, pi-ai streaming against an SSE fixture, MV3 panel with service worker, direct model access on both targets                                                                       |

Node 22 has no `navigator.locks`, so the web adapter test installs a stub with
the same `ifAvailable` contract. Node 24 runs the real implementation. The CI
workflow is set up to run both.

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

## 15. Known limitations

These are properties of the current design, not bugs to be patched one by one.
Each maps to a milestone in [roadmap.md](./roadmap.md).

| Limitation                                                             | Effect                                                                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Provider changes raise no event                                        | Another tab or page sees a new provider when it regains focus, not at once                                                        |
| Only API keys can be stored through the protocol                       | No OAuth sign-in for providers that offer one                                                                                     |
| Passphrase mode has no protocol and no UI                              | The application asks for the passphrase itself, and a service worker needs it again after every restart                           |
| `ProviderSettings` does not offer built-in providers                   | They are enabled through `client.providers.put`                                                                                   |
| The headers a client library adds cannot be switched off               | An endpoint whose CORS policy refuses them cannot be reached from the web target                                                  |
| Unknown model limits fall back to fixed defaults                       | A long conversation on a small model fails at the provider, and long replies stop at 4,096 tokens until the user states the limit |
| A connection test with a model is a real request                       | It costs a few tokens                                                                                                             |
| Messages are text only                                                 | No thinking, tool arguments, images or token usage in the UI                                                                      |
| Every change rewrites and broadcasts the whole session                 | Write and message volume grows with session length                                                                                |
| The transcript is committed only on success                            | After a failed or cancelled run, the UI shows messages the model will not remember                                                |
| A run cannot outlive its tab, and nothing keeps a service worker alive | Long runs are fragile                                                                                                             |
| An interrupted run cannot be resumed                                   | The user starts over                                                                                                              |
| The whole transcript is sent on every turn                             | No pruning or compaction as context fills                                                                                         |
| Tools run only in the host context                                     | No DOM tools from a worker host, no content-script tools                                                                          |
| No approval protocol                                                   | A tool with side effects cannot ask the user first                                                                                |
| A task returns only its final result                                   | No partial output or progress while a task runs                                                                                   |
| A task is neither recorded nor deduplicated                            | If the worker stops mid-task the caller calls again, which is a second model call                                                 |
| `run.cancel` for a run this host does not own scans every session      | Cost grows with the number of sessions                                                                                            |
| `requests` grows without bound                                         | Idempotency records are never expired                                                                                             |
| No session delete or rename, no quota handling                         | Storage only grows                                                                                                                |
| UI labels are fixed in Chinese                                         | Not usable as is for other languages                                                                                              |
| The UI is one minimal React panel with global styles                   | No complete conversation window to embed, and nothing for applications without React                                              |
| No generative UI                                                       | The model can answer with text only                                                                                               |
