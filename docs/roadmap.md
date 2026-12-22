# Roadmap

**English** · [简体中文](./roadmap.zh-CN.md)

This is the technical plan that takes Pi Web Harness from v0.1 to v1.0. It
assumes you have read [architecture.md](./architecture.md).

The plan is ordered by dependency, not by date. Each milestone lists what it
delivers, the design it commits to, and how to tell it is done.

## Contents

1. [Where the project stands](#1-where-the-project-stands)
2. [Target architecture](#2-target-architecture)
3. [Milestones](#3-milestones)
   - [v0.2 Direct model access](#v02-direct-model-access)
   - [v0.3 Protocol and storage v2](#v03-protocol-and-storage-v2)
   - [v0.4 Embeddable chat app](#v04-embeddable-chat-app)
   - [v0.5 Generative UI with A2UI](#v05-generative-ui-with-a2ui)
   - [v0.6 Tools and page integration](#v06-tools-and-page-integration)
   - [v0.7 Host lifecycle and context](#v07-host-lifecycle-and-context)
   - [v1.0 Hardening and release](#v10-hardening-and-release)
4. [Cross-cutting work](#4-cross-cutting-work)
5. [Risks](#5-risks)
6. [Decisions needed](#6-decisions-needed)
7. [Non-goals](#7-non-goals)

## 1. Where the project stands

The product promise is: _a user opens a web app or an extension, enters a model
endpoint and a key, and has a working agent, with no backend involved._

v0.1 built the hard foundation under that promise, which is a runtime that
behaves correctly when tabs and service workers disappear. v0.2 built the
promise itself in its first form: providers, keys and a connection test. v0.3
rebuilt what travels and what is stored, so that a client can show what a run
did and a long session stays cheap. v0.4 built the window all of that appears
in, as a part an application mounts. v0.5 lets an answer contain interface, for
applications that ask for it. v0.6 lets the agent use tools where the page is,
and ask the user before it does. v0.7 lets long work survive what browsers do
to tabs and workers, and lets a session grow past what a model can read. v1.0
makes it something others can depend on: a policy for what may change, the
packages checked as they are published, a threat model. What is left is the
release itself, and what only other people and other browsers can show.
After v1.0, the first application that is to move onto the harness needed
three things more, and they were built: an approval prompt that says what a
call does, the chat inside a web page, and Firefox.

| Area           | Has today                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The promise needs                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Model access   | Providers the user adds, tests and switches at run time. Keys sealed in a vault. A default model.                                                                                                                                                                                                                                                                                                                                                         | Sign-in for providers that use OAuth. A prompt for the vault passphrase. A compatibility run with real keys. |
| Network reach  | A connection test that says why an endpoint cannot be used. Host permission per endpoint in extensions.                                                                                                                                                                                                                                                                                                                                                   | A way around endpoints whose CORS policy refuses a client library's headers                                  |
| Protocol       | Messages in parts: text, thinking, tool calls and results. Incremental events with resynchronization. Usage. Typed errors. Approvals. Tools a client provides. Images with an input. Input during a run, and going on after an interruption.                                                                                                                                                                                                              | Files other than images                                                                                      |
| Storage        | One record per message, run and history entry. Ordered schema migrations. Deletion. Quota errors and usage reported. Attachments. A summary in place of the first part of a long session, for the model only.                                                                                                                                                                                                                                             | A way to shrink what is stored, which today only deleting a session does                                     |
| Run durability | A host in a SharedWorker, so that a run goes on while any tab is open. A service worker, or Firefox's event page, kept awake while it works. An interrupted run can be continued, with the user's decision on every tool call whose outcome is unknown.                                                                                                                                                                                                   | Measurements with real model streams and longer runs                                                         |
| Tools          | Host tools, tools that a page or a content script provides, and MCP servers over HTTP. A policy for every call: run, ask the user, or refuse. A cap on what one result may add. A tool pack for extensions.                                                                                                                                                                                                                                               | Sign-in for MCP servers that use OAuth                                                                       |
| Tasks          | Single-purpose model calls with a fixed prompt, typed input and checked output, with progress for a caller that asks                                                                                                                                                                                                                                                                                                                                      | Partial values of a structured result                                                                        |
| Context        | An estimate of every request, and a summary of the older part once a session no longer fits the model's window                                                                                                                                                                                                                                                                                                                                            | Counting with the provider's numbers. A check against real models.                                           |
| UI             | A chat app to embed, as a React component, a function call or a custom element: sessions, Markdown, tool calls, settings, two languages. Generated interface through A2UI, opt-in. Approval prompts that say what a call does, or that the application draws itself. The chat inside a web page, from an extension's content script. Images, input during a run, an offer to continue an interrupted run, and a mark where a conversation was summarized. | Files other than images. A pass with a screen reader. Safari, and the extension's own pages in Firefox.      |
| Distribution   | Twelve packages with one version, a written public API and a policy for what may change. Checked as the archives that would be published. A release workflow that has not been run.                                                                                                                                                                                                                                                                       | The first release                                                                                            |

## 2. Target architecture

```mermaid
flowchart TB
  subgraph Clients["Client contexts"]
    Page["Chat app or your own UI, in a web or extension page"]
    CS["Content script, extension only"]
  end
  subgraph HostCtx["Host context"]
    Router["Command router, protocol v2"]
    Runs["Run manager"]
    Ctx["Context manager"]
    ToolReg["Tool registry and approvals"]
    Registry["Provider registry"]
    Vault["Credential vault"]
  end
  Page <-->|"full protocol"| Router
  CS <-->|"tool provision only"| Router
  Router --> Runs
  Runs --> Agent["pi-agent-core"]
  Runs --> Ctx
  Agent --> ToolReg
  ToolReg -.->|"tool bridge"| Page
  ToolReg -.->|"tool bridge"| CS
  Agent --> Registry
  Registry --> PiAI["pi-ai Models"]
  Vault --> PiAI
  PiAI -->|"HTTPS with the user's key"| Endpoints["Hosted APIs, compatible gateways, local servers"]
  Runs --> DB[("IndexedDB")]
  Registry --> DB
  Vault --> DB
```

The host context is a page, a SharedWorker or a service worker, depending on the
target. What changes relative to v0.1:

- **The model layer becomes a subsystem.** A provider registry and a credential
  vault sit between the host and pi-ai. The model is chosen per run.
- **The host can move.** On the web it may live in a SharedWorker. The page keeps
  the UI and lends its tools to the host.
- **Tools get a location.** A tool runs in the host, or in a client context
  through a bridge.
- **The protocol carries structure.** Messages have typed parts, and events are
  incremental.
- **The UI becomes an app you embed.** A complete conversation window mounts
  into a web application or an extension page. It can draw generative UI
  through A2UI when the integrator turns that on.

What does not change: one protocol boundary, one owner per run enforced by a
browser lock, local-first storage, and the rule that only two packages touch pi.

## 3. Milestones

```mermaid
flowchart LR
  M1["v0.2<br/>Direct model access"] --> M2["v0.3<br/>Protocol and storage v2"]
  M2 --> M3["v0.4<br/>Embeddable chat app"]
  M3 --> M4["v0.5<br/>Generative UI with A2UI"]
  M3 --> M5["v0.6<br/>Tools and page integration"]
  M5 --> M6["v0.7<br/>Host lifecycle and context"]
  M4 --> M7["v1.0<br/>Hardening and release"]
  M6 --> M7
```

Why this order:

- v0.2 comes first because it is the product. Everything else improves an agent
  that users can already connect.
- v0.3 comes before feature work on tools and UI because both would otherwise be
  built on text-only snapshots and rebuilt later.
- v0.4 builds the conversation window on v0.3's structured parts. Everything
  after it has a place to appear: a generated surface, an approval prompt, a
  compaction marker.
- v0.5 and v0.6 both build on v0.4 and do not depend on each other. A2UI comes
  first because it is small and uses the part renderers v0.4 has just built.
- v0.6 needs v0.3's structured parts to show a tool call worth approving, and
  v0.4's window to ask in.
- v0.7 needs v0.6's tool bridge, because a host in a worker cannot touch the DOM.

### v0.2 Direct model access

**Status.** Built. One item is open before the milestone is done: a
compatibility run against hosted endpoints with real keys. So far the hosted
APIs were only checked with a keyless CORS preflight. After v1.0,
`pnpm test:live` ran one OpenAI-compatible endpoint with a real key: a local
gateway in front of a hosted model. The results are in
[compatibility.md](./compatibility.md).

**Outcome.** A user adds a provider in a settings screen, tests it, picks a
model and chats. The key never leaves the device except in requests to that
provider, and cannot be read back through the SDK.

**Scope**

1. Provider registry and model selection per run
2. Credential vault
3. Connectivity probe with classified failures
4. Endpoint reachability rules for both targets
5. Settings UI and model picker
6. Minimal schema migration support, since this adds object stores

**Design.** The design is now a description of the code, in
[section 8 of the architecture](./architecture.md#8-models). In short:

- A **provider registry** in `model-pi-ai` keeps provider profiles and resolves
  a model per run and per task. The host reaches it through a `ModelResolver`
  seam and still does not import pi-ai.
- A **credential vault** in `persistence` has the shape of pi-ai's
  `CredentialStore`. Keys are encrypted at rest under a non-extractable key and
  written under a Web Lock. The default mode does not protect a key against
  script running in the same origin, nor against someone who can read the
  browser profile. Passphrase mode addresses the second.
- **Protocol commands** for providers, credentials and models are new types on
  the v1 envelope: `provider.list`, `provider.put`, `provider.delete`,
  `provider.test`, `credential.set`, `credential.clear`, `model.list`,
  `model.default` and `model.setDefault`. `run.start` gains an optional `model`.
  None of them returns a key.
- A **connection test** says why an endpoint cannot be used: a missing
  permission, CORS, the page's own Content Security Policy, nothing answering, a
  rejected key, an unknown model, a rate limit, or an answer that is not the
  API.
- **Reachability** is explained on the web and requested in extensions, where
  the page asks for host permission to the entered host at the moment the user
  saves a provider.
- `ui-react` has `useProviders`, `useModels`, a `ProviderSettings` component and
  a model picker in `SessionPanel`. They are hooks with components on top, so
  the v0.4 chat app can reuse the hooks as they are.
- The store's schema is a list of **migration steps**, and gains three object
  stores.

**What changed from the plan**

| Planned                                                          | Built                                                                                                            | Why                                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `models` holds a resolver or a fixed pair                        | `models` holds a resolver, next to the unchanged `model` and `streamFn`                                          | v0.1 code keeps working as written                                         |
| A session remembers its last model                               | A session records it. A run that names no model uses the default, and the client continues with `session.model`. | No hidden state decides which provider a conversation is sent to           |
| No default model                                                 | `model.default` and `model.setDefault`                                                                           | A task needs a model without a picker in front of it                       |
| Seven failure reasons                                            | An eighth, `blocked_by_csp`                                                                                      | The plan asked to detect the violation, and a detected case needs a name   |
| The registry knows both compatible kinds                         | The application passes the kinds it supports                                                                     | Each kind puts an API implementation into an extension worker's bundle     |
| Passphrase mode                                                  | In the SDK only: the application supplies the passphrase                                                         | Unlocking through the protocol needs a UI, which arrives with the chat app |
| Host permission for exactly the origin entered                   | For the scheme and host entered, on any port                                                                     | Chrome grants host access per host                                         |
| A compatibility run decides which hosted APIs accept browser use | A keyless CORS preflight of fifteen hosted APIs                                                                  | The run had no provider keys                                               |

**Done when**

| Criterion                                                                                                                                  | State                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| In both examples, a user can add an OpenAI-compatible endpoint, pass the connection test, pick a model and complete a run that uses a tool | Done against a local fixture endpoint. The browser smoke test does it on both targets.                                                        |
| No protocol command returns a stored key, and a test asserts it                                                                            | Done                                                                                                                                          |
| The probe returns the right reason for each failure, against fixture servers with and without CORS headers                                 | Done, in unit tests and in a real browser                                                                                                     |
| The extension requests host permission for exactly the origin entered                                                                      | Done for the scheme and host. Chrome's prompt cannot be automated, so the test records the call.                                              |
| A compatibility table lists the endpoints checked, by target, with the date                                                                | Partly. The table has keyless preflight results, and one OpenAI-compatible gateway run with a real key. Hosted APIs called directly are open. |
| An existing v0.1 database opens after the upgrade                                                                                          | Done                                                                                                                                          |

**Left for later milestones**

- Sign-in for providers that use OAuth, and a prompt for the vault passphrase.
  Both need UI that the v0.4 chat app brings.
- An event for provider changes. v0.3 did not add it. It moves to v0.4, where
  the settings UI needs it.
- A switch that removes the headers a client library adds, for endpoints whose
  CORS policy refuses them.

### v0.3 Protocol and storage v2

**Status.** Built. Image parts and the attachment store moved to v0.7, where
image attachments are planned.

**Outcome.** The UI can render what actually happened in a run, long sessions
stay cheap, and a failed run does not make the model forget.

**Scope**

1. Structured messages
2. Incremental events with resynchronization
3. Storage layout by entity, with migrations
4. History committed per turn
5. Session management: delete, rename, ordered and paged listing
6. Usage accounting and typed error codes

**Design.** The design is now a description of the code, in sections
[5](./architecture.md#5-protocol), [6](./architecture.md#6-run-lifecycle) and
[7](./architecture.md#7-persistence) of the architecture. In short:

- A **message** is a list of parts: text, thinking, tool calls with their
  arguments and state, and tool results. An assistant message carries the usage
  of its model request, and a run the sum. The projection from pi-agent-core
  messages stays in one module of the host, so that upstream changes have one
  place to land.
- A session reports each change as a **small event**: a message added, text
  appended to a part, a message replaced, the run or the session updated, the
  session deleted. Events are numbered per session. A client applies the next
  one, drops an old one and loads the session again when there is a gap. The
  client package does this, and exports the reducer.
- The host that owns a run numbers and sends events from memory and **writes at
  fixed points**: a finished message, a tool starting and ending, the end of the
  run, and once a second while a message streams. Each write reserves a block
  of sequence numbers, so that a host which takes the session over after a
  crash numbers its events above anything that was sent.
- The **store** keeps one record per session, message, history entry, run and
  admission record. Listing sessions reads no message, and finding a run reads
  no session. Schema step 3 converts a v0.2 database.
- The **model history grows with every finished message**. A run that fails or
  is cancelled keeps its completed turns, and a tool call left without a result
  is closed with one that says so.
- Sessions are **listed** newest first in pages, **renamed** and **deleted**.
- A **`hello`** command reports the protocol versions and capabilities of a
  host. A command of another version fails with `UNSUPPORTED_VERSION`.
- A task reports **progress** to a caller that passes `onProgress`: the reply's
  text as it is written, and its tools.
- `storage.usage` and `storage.persist` expose **storage pressure**, and a write
  the browser refuses fails with `STORAGE_QUOTA`.

**What changed from the plan**

| Planned                                                      | Built                                                                                              | Why                                                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| v1 commands keep working for one minor release               | A v1 command fails with `UNSUPPORTED_VERSION`                                                      | No package was published at v1, so there is no client to keep working, and a release ships both halves  |
| Clients pick the highest common version                      | `hello` reports versions and capabilities. The client speaks version 2.                            | There is one version to pick                                                                            |
| `image` parts and an `attachments` store                     | Not built. They move to v0.7, with image attachments.                                              | Nothing writes an image before that feature exists, and a store nothing writes would be untested schema |
| History committed at each turn boundary                      | At each finished message                                                                           | A tool result is kept even when the turn it belongs to did not finish. The guarantees are the same.     |
| A `snapshot` event on subscribe and on request               | The client asks with `session.get`. A transport sends a `snapshot` event only after it reconnects. | A snapshot answers one client. As an event it would send the whole session to every tab.                |
| The host requests persistent storage                         | A `storage.persist` command that the application calls                                             | Some browsers show a prompt, and the application knows the right moment                                 |
| Six event kinds                                              | A seventh, `session.deleted`                                                                       | A tab that shows a session has to learn that another tab deleted it                                     |
| Tool calls are `running`, `completed`, `failed` or `unknown` | A fifth state, `pending`                                                                           | A call the model asked for that has not started is not running, and recovery treats the two differently |
| A bounded number of writes per message, whatever its length  | One when the message is complete, plus one a second while it streams                               | Without the checkpoint, a crash or another tab would find nothing of a long answer                      |
| `usage` on a message has four counts                         | Five, with `totalTokens`, and the run carries the sum                                              | It is the shape tasks already report                                                                    |
| An event for provider changes, left over from v0.2           | Not built. It moves to v0.4.                                                                       | It belongs with the settings UI that needs it                                                           |

**Done when**

| Criterion                                                                                          | State                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streaming a long answer performs a bounded number of writes per message, independent of its length | Done. A test streams a 200,000 character answer and counts the same three writes as for a short one. While a message streams for longer than a second, each second adds a write. |
| A client that drops events mid-stream converges to the same state as one that did not              | Done. A test loses every third event. The last event of a run is the exception: nothing follows it that would show the gap.                                                      |
| A v0.2 database migrates, with a test per step                                                     | Done. One test opens a v0.2 database, another a v0.1 database that runs every step.                                                                                              |
| After a cancelled run, the next run's request contains the completed turns                         | Done, and the same after a failed run and after a recovered one                                                                                                                  |
| The existing panel shows thinking, tool calls with arguments and results, and usage in plain form  | Done. The browser smoke test checks tool calls, results and usage. Thinking is covered by host tests only: the demo model writes none, so no browser test shows it.              |

**Left for later milestones**

- Image parts and the `attachments` store, with the image attachments of v0.7.
- An event for provider changes, with the settings UI of v0.4.
- A way for a client to notice that the last event of a run was lost, other
  than loading the session again.
- Paging inside one session. `session.get` returns every message.
- A browser test that fills an origin's storage. The quota error is mapped and
  tested with an injected failure, not with a real full disk.

### v0.4 Embeddable chat app

**Status.** Built. The event for provider changes that v0.2 and v0.3 left open
came with it.

**Outcome.** An application adds a complete conversation window with a few
lines of code, in a web page or an extension page. The window behaves like part
of that application, and the application did not have to build it.

**Scope**

1. Headless hooks for everything the client exposes
2. The component set and the assembled `Chat`
3. The embed shell: `mountChat()` and a custom element, with style isolation
4. Sessions in the UI: list, search, rename, delete
5. A rich transcript: Markdown, code, thinking, tool calls, usage, errors
6. Text in two languages, theming and accessibility
7. A registry of part renderers, for application-specific cards

**Design**

The design is now a description of the code, in
[section 12 of the architecture](./architecture.md#12-ui). What follows is the
plan as it was written, kept for the comparison below.

_Reference._ The bar for "complete" is the conversation experience of
[Pi Web](https://github.com/agegr/pi-web), the browser UI for the pi coding
agent: a session sidebar, a transcript with structured Markdown and tool calls,
model selection, settings in the UI, and several languages. What does not carry
over is everything that needs Pi Web's server: files, Git, terminals and plugin
management. Pi Web is an application you run. This is a part you mount.

_Layers._ `ui-react` is split into hooks, which hold state and render nothing,
and components built on them. `SessionPanel` is rebuilt on the hooks as `Chat`.
A new package, `chat`, wraps `Chat` for applications that are not written in
React.

```ts
// Any application. No framework is required.
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client, // harness.client, or connectExtensionClient() in an extension page
  layout: "floating", // or "inline"
  locale: "zh-CN",
  theme: "auto",
  features: { sessions: true, settings: true, modelPicker: true },
});

chat.open();
chat.send("Summarize this page");
chat.unmount();
```

```tsx
// A React application uses the component and shares its own React.
import { Chat } from "@pi-web-harness/ui-react";

<Chat client={client} layout="inline" />;
```

The names above show the shape. They are not a frozen API.

_Isolation._ Both builds render into a shadow root, which keeps styles from
crossing in either direction. Three things cross on purpose: CSS custom
properties for colour, type and radius, a small set of named parts for the
launcher and the window frame, and the light or dark scheme. Layout uses
container queries, so the window adapts to the element it is in and not to the
viewport. Menus, dialogs and tooltips are portaled inside the shadow root.

_Content Security Policy._ Pages that hold keys are advised to run a strict
policy. The chat app must not make that harder: no inline script, no `eval`,
and no style that needs an exception.

_Sessions._ The sidebar uses the commands v0.3 adds: paged listing, rename and
delete. A session's title defaults to its first user message. Search covers
titles in this milestone.

_Transcript._ Markdown is rendered as it streams and is sanitized. Raw HTML is
not rendered, and links open in a new tab. A remote image loads only if its
origin is on an allow-list the application sets, and is shown as a link
otherwise, because loading an image URL can send data out. Long transcripts are
virtualized. The view follows new output until the user scrolls away.

_Text and theme._ Every label comes from a message catalog, shipped in English
and Simplified Chinese. The application picks the locale and can replace any
message. Themes are light, dark and automatic.

_Part renderers._ A registry maps a part type to a renderer, and for tool calls
a tool name to a renderer. In the React build a renderer is a component. In the
element build it is a function that fills a DOM node. This is how an application
draws its own card for one of its tools, and it is the seam v0.5 uses for A2UI.

_What fills in later._ The window has a place for every area in the target
design, but some arrive with later milestones: approval prompts in v0.6, and
attachments, input during a run and compaction markers in v0.7.

_Examples._ Both examples move to the chat app. The web example mounts it as a
floating window over a page with content of its own. The extension example
fills the side panel with it. `SessionPanel` stays, deprecated, until v1.0.

_Size._ Markdown, highlighting and settings are separate chunks. This milestone
sets a size budget for the initial chunk of each build, and CI enforces it from
then on.

**What changed from the plan**

| Planned                                                         | Built                                                                                                                                              | Why                                                                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown is sanitized                                           | Markdown is parsed into a tree and drawn from elements the renderer chooses. Nothing is sanitized, because no HTML is ever produced from the text. | A sanitizer is a list of what to remove. A renderer that never makes markup has nothing to forget.                                                                        |
| A Markdown library and a highlighting library                   | A parser and a tokenizer written for this, about 4 kB gzipped together                                                                             | The size budget, and the rule above. The cost is a subset of Markdown and highlighting that is not per language.                                                          |
| Long transcripts are virtualized                                | The latest 60 messages are drawn, earlier ones on request, and the browser skips layout off screen                                                 | Virtualizing messages of unknown and changing height while one of them streams is a source of scroll bugs. A window covers the case that matters, opening a long session. |
| Menus, dialogs and tooltips are portaled inside the shadow root | There are none. The session list is a drawer, and rename and delete happen in the row.                                                             | Nothing needs to escape its container, so nothing needs a portal                                                                                                          |
| The handle has `open`, `send` and `unmount`                     | Also `close`, `newSession`, `select` and, for `mountChat`, `update`                                                                                | An application needs to change the language or the theme without losing the conversation                                                                                  |
| Callbacks report what the user did                              | One callback, `onOpenChange`. The element fires `pi-open-change`.                                                                                  | The others had no use yet. Everything else the user does is an event of the client.                                                                                       |
| Settings include language and theme                             | They are options of the application, not settings of the user                                                                                      | The application around the chat already has a language and a theme, and the chat should match it                                                                          |
| A size budget for the initial chunk of each build               | A budget for `@pi-web-harness/chat`, the one build this project ships whole. For `ui-react` the check is that the React example has one React.     | What a React application loads depends on its own bundler                                                                                                                 |
| A visual test asserts isolation                                 | A test compares the computed style of every element, on a clean page and on a hostile one                                                          | It names the property that leaked, and it does not depend on how a font is drawn                                                                                          |
| An event for provider changes, left over from v0.2              | `providers.changed`, and `client.subscribe` for every event of the host                                                                            | The session list needs the same raw stream                                                                                                                                |

**Done when**

| Criterion                                                                                        | State                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A page with no framework mounts the chat app with one call and completes a run that uses a tool  | Done. `examples/web/embed.html` does it with `mountChat`, and `element.html` with `<pi-web-chat>`. The browser test runs both.                                                                   |
| A React application renders `Chat` without a second copy of React                                | Done. `scripts/check-bundle.mjs` counts the copies in the built example.                                                                                                                         |
| The extension example's side panel is the same chat app, with no changes                         | Done. The panel is one `Chat` element, and the MV3 browser test drives it.                                                                                                                       |
| Aggressive page styles do not change the chat, and the chat changes nothing outside its root     | Done, by computed style in both directions. See "What changed from the plan".                                                                                                                    |
| The chat app runs under a strict Content Security Policy with no exception added for it          | Done. `default-src 'none'; script-src 'self'; style-src 'self'`, with no violation reported, for the component and for `mountChat`.                                                              |
| Every label comes from the message catalog, in two languages, and an application can replace any | Done. Unit tests hold the catalog to it, and the browser test switches the language and replaces a label on a mounted chat.                                                                      |
| The window can be used with the keyboard alone and passes an automated accessibility check       | Done. The keyboard test covers opening, writing, sending, every control, the session list and where the focus goes. axe-core checks every view in both themes, with the WCAG 2.1 A and AA rules. |
| The initial chunk of each build is within the budget this milestone sets                         | Done for `@pi-web-harness/chat`: 85 kB gzipped against a budget of 92 kB, checked in CI.                                                                                                         |

**Not verified**

- A screen reader. The automated check finds missing names, roles and
  contrast. It does not tell whether the window is pleasant to use with one.
- A browser other than Chrome. The tests run in Chrome 155.
- The fallback for a browser without constructable stylesheets. Every current
  browser has them, so the style element and its `nonce` are untested.
- A transcript of thousands of messages. The window is tested with 150.
- Thinking parts and image rules in a browser. Unit tests cover both. The demo
  model writes neither.

**Left for later milestones**

- Approval prompts in the transcript, with v0.6.
- Attachments, input during a run and compaction markers, with v0.7.
- Search inside messages. The host would have to do it.
- More languages in the catalog.
- Removing `SessionPanel` and its stylesheet, in v1.0.

### v0.5 Generative UI with A2UI

**Status.** Built. The design below is the plan as it was written. Where the
code differs, the table after it says how and why.

**Outcome.** An integrator who opts in gets answers that contain real
interface: forms, choices, cards and lists, drawn from a catalog the integrator
controls. An integrator who does not opt in gets exactly the v0.4 chat app,
with no added code and no change to what the model is sent.

**Scope**

1. A feasibility check of the A2UI libraries on both targets, done first
2. A response-format seam in the host
3. The `a2ui` package, with a host entry and a UI entry
4. Protocol additions: a part, a structured run input, capability exchange
5. Catalogs: A2UI's basic catalog and the integrator's own
6. Safety rules for generated UI

**Design**

The target design is in
[section 12.3 of the architecture](./architecture.md#123-optional-generative-ui-with-a2ui).
This section covers what the milestone commits to.

_What A2UI is._ [A2UI](https://a2ui.org) describes UI as data. An agent sends
`createSurface`, `updateComponents`, `updateDataModel` and `deleteSurface`
messages, and the renderer sends back `action` messages when the user
interacts. The current specification is v1.0. This plan uses three of its
libraries: `@a2ui/web_core` for message processing and the basic catalog,
`@a2ui/react` for rendering, and `@a2ui/agent` for the prompt, parsing and
validation on the agent side. At the time of writing the specification is at
1.0 while these packages are still 0.x, so they are pinned exactly, like pi.

_Check first._ `@a2ui/agent` describes itself as an SDK for TypeScript and
Node.js. The harness needs it in a page and in an MV3 service worker. The first
task is to confirm that it runs in both and to measure what it adds, because a
service worker bundle carries everything it registers. If it does not fit, the
fallback to evaluate is a smaller host entry built on `@a2ui/web_core` alone.

_Opt-in at two ends._ A2UI is off unless the integrator turns it on where the
host is created and where the UI is mounted:

```ts
// Where the host is created: the page, or the extension service worker.
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const harness = await createWebHarness({
  // ...
  responseFormats: [createA2uiFormat({ catalogs: [catalogDefinition] })],
});
```

```tsx
// Where the UI is mounted.
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";

const a2ui = createA2uiRenderer({
  catalogs: [catalog],
  media: { allowedOrigins: ["https://images.example.com"] },
});

<Chat client={harness.client} a2ui={a2ui} />;
```

The element build takes the same option through `mountChat`, with a renderer
entry built against the React it carries. With neither end turned on, no A2UI
module is imported.

_Host seam._ `runtime-host` learns about response formats, not about A2UI:

```ts
interface ResponseFormat {
  id: string; // "a2ui"
  // Called for each run with what the client said it can draw.
  // Returning undefined keeps the format out of that run.
  begin(clientCapabilities: unknown): ResponseFormatRun | undefined;
  // Turns a structured run input into what the model reads.
  describeInput?(input: unknown): string | undefined;
}

interface ResponseFormatRun {
  systemPrompt: string; // added for this run only
  feed(textDelta: string): Part[]; // assistant text in, parts out
  close(): Part[];
}
```

The A2UI host entry implements it with the agent SDK. The SDK's prompt snippet
becomes `systemPrompt`, and its response stream splits the assistant text into
text and validated A2UI messages. A block that fails validation becomes an
error part. The host reports the error to the model and lets it try again a
bounded number of times. The model-facing history keeps the text the model
wrote, unchanged.

_Protocol additions._ These go on protocol v2:

| Addition          | Shape                                                   | Notes                                                                     |
| ----------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Part              | `{ type: "a2ui"; messages: unknown[] }`                 | Validated agent-to-renderer messages, in the order the model wrote them   |
| `run.start`       | `a2ui?: { supportedCatalogIds: string[] }`              | What this client can draw, for this run. Absent means no A2UI in the run. |
| `run.start` input | `string` or `{ kind: "a2ui.action"; message: unknown }` | An A2UI `action` message as the user's turn                               |
| `hello`           | `a2ui?: { version: string; catalogIds: string[] }`      | What the host can generate                                                |

`protocol` treats the A2UI payloads as opaque JSON. Validating them belongs to
the `a2ui` package, which is the only one that imports the A2UI libraries.

_Rendering._ The UI entry keeps one A2UI message processor for the session on
screen, feeds it the session's `a2ui` parts in order, and draws each surface
where the message that created it sits in the transcript. A later turn can
update an earlier surface, and the surface updates in place. What the user
typed into a surface and did not submit lives only in that client.

_Actions._ When the user presses a button that has an agent action, the
renderer builds the A2UI `action` message and the client sends it as the input
of `run.start`, with a `requestId`. The transcript shows the action's
`userMessage` as the user's turn. While a run is active, surfaces do not accept
actions. Steering in v0.7 lifts that.

_Catalogs._ A2UI's basic catalog covers text, media, layout, cards, tabs,
buttons and form inputs. An integrator can add or substitute a catalog of the
application's own components. That is the strongest reason to use A2UI in an
embedded assistant: the agent composes the application's own design system.
Every component and function in a catalog is a capability granted to the model,
and the documentation says so.

_Safety rules._ These are enforced in code and do not rely on the model:

- **Media.** The harness supplies its own implementations of the image, video
  and audio components. They load a remote URL only if its origin is on the
  allow-list, and otherwise show a placeholder that names the host.
- **Links.** `openUrl` runs only from a user gesture, as the specification
  requires. The harness also limits it to `http` and `https` and shows the
  destination before leaving.
- **Placement.** Surfaces render inside the transcript, in a frame marked as
  generated. A modal component stays inside the chat window.
- **Limits.** The host caps components per surface, data model size and A2UI
  messages per turn.
- **Actions.** An action is input to a run and nothing else. It cannot call a
  host tool directly.

_Not in the first cut._ The function-call messages that v1.0 of the
specification added between agent and renderer, and A2UI carried in MCP tool
results.

_Which models._ How reliably a model produces valid A2UI varies. The
compatibility table from v0.2 gains a column for it, measured with each
inference format the SDK supports.

**Feasibility result**

Measured with `@a2ui/agent` 0.3.0, `@a2ui/web_core` 0.17.0 and `@a2ui/react`
0.17.0, in Chrome 155. Sizes are minified, then gzipped.

| Question                                    | Result                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the agent SDK run without a DOM?       | Yes: in Node, in a worker, in a service worker, and in the service worker of the extension example under the extension's own content security policy. It uses neither `eval` nor `new Function`.                                                                                                              |
| What does it need for that?                 | The catalog as its JSON definition. The JavaScript catalog of `@a2ui/web_core` defines custom elements when it loads and fails in a worker with `HTMLElement is not defined`. The package does not export the definition, so `@pi-web-harness/a2ui` carries a copy, and a test holds it to the installed one. |
| What else?                                  | The SDK imports `fs` and `path` for features the harness does not use. A bundler has to replace them with nothing, as Vite does.                                                                                                                                                                              |
| What does it add to a host?                 | 758 kB, 204 kB gzipped: the SDK with both notations, its parser runtime, the part of `@a2ui/web_core` it uses, and zod. Leaving one notation out saves nothing, because both share the parser runtime.                                                                                                        |
| What does the renderer add to a page?       | 517 kB, 139 kB gzipped, without React                                                                                                                                                                                                                                                                         |
| Was the fallback on `@a2ui/web_core` taken? | No. Validation alone is 248 kB, 64 kB gzipped, but the prompt and the reading of the model's notation would have to be written here, and they are the parts that change with the specification. For a feature that is off by default, 140 kB less did not justify that.                                       |

In the examples: the extension's service worker goes from 620 kB (156 kB
gzipped) to 1,383 kB (361 kB), and its side panel from 285 kB (90 kB) to 816 kB
(234 kB). The web example's page with generated interface loads 1,419 kB
(409 kB), against 461 kB (147 kB) for the page without. `@pi-web-harness/chat/a2ui`
adds 144 kB gzipped to a page that imports it.

**What changed from the plan**

| Planned                                                                                 | Built                                                                                                                                                                                              | Why                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One message processor for the session. A later turn updates an earlier surface in place | One processor for each block. A block is checked and drawn on its own, and a later answer draws a new surface.                                                                                     | The SDK's compact notation writes a surface whole, and models reuse surface ids. Read against one state for the session, the second block with the same id is refused. This is what the SDK calls a chat, as opposed to a canvas. |
| The SDK's response stream splits the text, and a surface is drawn as it arrives         | The host finds the block's tags itself and compiles each complete block in one call. A surface appears when its block is complete.                                                                 | A stream cannot take back the messages it emitted before it found the block invalid. Compiling a block whole is what makes "an invalid block never reaches a client" true.                                                        |
| A block that fails validation becomes an error part                                     | It becomes nothing in the transcript and a message to the model. `ResponseFormatRun` has `rejected()` for it, and a run corrects at most twice.                                                    | The reader has no use for the error. The model does.                                                                                                                                                                              |
| `describeInput` returns what the model reads                                            | It returns that and what the transcript shows                                                                                                                                                      | The two differ: the model gets the action as data, the reader gets the surface's `userMessage`                                                                                                                                    |
| `close()` ends the run                                                                  | `close()` ends a text block. An answer has one before a tool call and one after.                                                                                                                   | A block cannot span a tool call                                                                                                                                                                                                   |
| The integrator passes catalogs at both ends                                             | Both ends default to the basic catalog. The host takes catalog definitions and teaches the model every component but media and `Icon` unless asked. The renderer takes extra catalogs as they are. | Media loads when it is drawn, and an icon needs a font the page may not have. What the model is not taught, it rarely writes, and the prompt is shorter.                                                                          |
| `openUrl` runs on a user gesture and shows the destination before leaving               | `openUrl` opens nothing. It shows the address beside a link, and the user presses the link or cancels.                                                                                             | The press on the link is the gesture, and the destination cannot be missed                                                                                                                                                        |
| A client without a renderer ignores `a2ui` parts                                        | It shows a line saying that an interface was left out                                                                                                                                              | A session made in one client and opened in another would otherwise show an answer with a hole in it                                                                                                                               |
| A renderer entry for the element build                                                  | `@pi-web-harness/chat/a2ui`, a chunk of its own built against the React the package carries                                                                                                        | As planned. The examples load it on demand.                                                                                                                                                                                       |
| The compatibility table gains a column for A2UI                                         | Not done                                                                                                                                                                                           | It needs runs with real keys, like the rest of that table                                                                                                                                                                         |

**Done when**

| Criterion                                                                                                    | State                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The feasibility result for `@a2ui/agent` in a page and in a service worker is recorded, with sizes           | Done, above                                                                                                                                                                                                |
| With A2UI off, no `@a2ui/*` module is in either example's bundle and the request to the model is as before   | Done. `scripts/check-bundle.mjs` looks for A2UI in every default page and in the service worker, and finds it in the builds that turn it on. A host test compares the request with and without the option. |
| With it on at both ends, the web example answers with a form, the user submits it, the model gets the action | Done. The browser test drives `examples/web/a2ui.html` against a scripted model and reads the next request.                                                                                                |
| With it on in the host only, a client without the renderer gets plain text                                   | Done, in the same test: the request carries no A2UI instructions                                                                                                                                           |
| A reloaded page and a reconnected extension panel show the same surfaces                                     | Done. The extension is built a second time with A2UI on, and the test reloads the panel and opens a second one.                                                                                            |
| An invalid block never reaches a client, and the model receives the validation error                         | Done, in host tests with a small format, in tests of the A2UI format, and in the browser                                                                                                                   |
| A surface cannot load media from an origin that is not allowed, and a test asserts it                        | Done. The browser test watches the network: the allowed image loads, and nothing is requested from the other host.                                                                                         |
| An action submitted twice produces one run                                                                   | Done. A host test sends one request three times, and the browser test double-clicks the button.                                                                                                            |

**Not verified**

- A real model. Every test uses a scripted one, so how often a model writes a
  valid block, and how well it reads the instructions, is not measured.
- The JSON notation in a browser. Unit tests cover it. The examples use the
  compact notation.
- Catalogs of an application's own. The option is passed through to the A2UI
  libraries, and nothing here tests one.
- Video and audio. They share the rule that images are tested with.
- A browser other than Chrome.

**Left for later milestones**

- Surfaces that a later turn updates, which needs a state for the session on
  both sides and a model that is told which surfaces exist.
- Drawing a surface while its block arrives.
- The function-call messages of A2UI 1.0, and A2UI in MCP tool results.
- Actions during a run, with steering in v0.7.
- The A2UI column of the compatibility table.

### v0.6 Tools and page integration

**Outcome.** An agent can act on the page the user is looking at, and asks
before it does anything that matters.

**Status.** Built. The design below is the plan as it was written. What was
built differs in several places, and the table after it says where and why.

**Scope**

1. Tool policy and an approval round trip
2. Tool bridge: tools that execute in a client context
3. Content scripts as tool providers
4. A tool pack for extensions
5. MCP over HTTP
6. Size limits for tool results

**Design**

_Policy and approvals._ A tool declares a policy of `auto`, `ask` or `deny`, and
the application can override it per call. For `ask`, the host pauses inside
`beforeToolCall`:

```ts
// Event, also reflected in the run so that a reconnecting client sees it
interface ApprovalRequested {
  kind: "approval.requested";
  approval: { id: string; runId: string; tool: string; args: unknown };
}

// Command
interface ApprovalResolve {
  type: "approval.resolve";
  approvalId: string;
  decision: "allow" | "deny";
  remember?: "session";
}
```

The chat app shows the request as a prompt in the transcript. Cancelling the
run resolves a pending approval as denied. If the owner disappears while
waiting, the run is interrupted like any other.

_Tool bridge._ A client can provide tools for as long as it is connected:

```ts
const stop = client.tools.provide([readSelection, fillField]);
```

The host wraps each provided tool as an `AgentTool` whose `execute` sends an
invocation to that connection and awaits the result. Abort is forwarded. A
dropped connection fails the call with a clear error. This needs one addition
to the transport: events addressed to a single connection.

_Content scripts._ A content script is the only context that can touch a page's
DOM, and also the least trusted context an extension has. It may provide tools.
It may not use the rest of the protocol, so it cannot list sessions or reach
provider settings. An extension that wants in-page UI embeds an extension page
in a frame, which is a full client with the extension's origin.

_Extension tool pack._ A separate package with ready-made tools, each stating
the permission it needs: read page text, read selection, capture the visible
tab, list and activate tabs.

_MCP._ MCP servers reachable over HTTP are exposed as tools through pi's MCP
package. They follow the same reachability rules as model endpoints.

_Result limits._ Tool output is capped before it enters history, with a marker
that says it was cut. Without a cap, one large page read can consume the context
window and the storage quota.

**Feasibility result for MCP.** pi's MCP package, `@earendil-works/pi-mcp`
1.8.0, was tried first. Its client and its HTTP transport use `fetch` only, and
they worked in Node against a test server. The package has one entry for all of
it, though, and that entry also exports a naming helper that imports
`node:crypto` and a transport that starts processes. A browser build with Vite
fails on the first. An application could get around it with a build alias, which
is not something to ask of every application. So `@pi-web-harness/mcp` has a client of
its own: about 250 lines on `fetch`, with what tools need and no more. That is
`initialize`, `tools/list` with its pages, `tools/call`, answers as JSON or as a
stream of events, the session header, and a new session when the server has
forgotten the old one.

**What changed from the plan**

| Plan                                                                   | Built                                                                                                                                                                                                           | Why                                                                                                                                                                                               |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A tool declares a policy, and the application can override it per call | As planned: `policy` on a tool and `toolPolicy(call)` on the host. Where neither says anything, a host tool runs and a tool that a client provides asks.                                                        | The code of a provided tool is not the host's                                                                                                                                                     |
| An `approval.requested` event, also reflected in the run               | No event of its own. The run carries `approvals`, and `run.updated` tells the clients.                                                                                                                          | A client that connects late reads the run and sees the question. A separate event would have to be replayed for it.                                                                               |
| An approval names its run                                              | It names its tool call: `{ id, toolCallId, tool, args }`                                                                                                                                                        | It lives on the run already. The call id ties it to the card in the transcript.                                                                                                                   |
| `remember: "session"`                                                  | Kept in the host's memory, for as long as the host lives                                                                                                                                                        | A yes should not outlive the page or the worker that was asked                                                                                                                                    |
| The transport gains events addressed to one connection                 | The transport is unchanged. `tool.invoke` and `tool.cancel` name a provider. The web adapter keeps them in the tab, and the extension adapter sends them to the connection that provided the tool.              | Addressing is the adapter's business. A client still has `request` and `subscribe`.                                                                                                               |
| A dropped connection fails the call                                    | The adapter withdraws a client's tools when its connection ends, and every call has a time limit, 60 seconds unless set. The host has no timer that watches clients.                                            | A sign of life sent every few seconds would keep an extension's service worker awake                                                                                                              |
| A content script connects and provides tools                           | It connects when the background invites it, which happens when a run starts, and only in the tab in front. The adapter can put the script into that tab itself: `contentTools: { inject }`.                     | It works with `activeTab` alone, so the extension needs no content script on every site, and the worker can sleep between runs. A tool that reads the page reads the page the user is looking at. |
| A tool pack for extensions                                             | `@pi-web-harness/extension-tools`: `readPageText` and `readSelection` for a content script, `captureVisibleTab`, `listTabs` and `activateTab` for the background. Each background tool lists its `permissions`. | As planned                                                                                                                                                                                        |
| MCP through pi's MCP package                                           | `@pi-web-harness/mcp` with a client of its own. Servers are given in code.                                                                                                                                      | See the feasibility result                                                                                                                                                                        |
| Tool output is capped before it enters history                         | `toolResultLimit`, 40 000 characters unless set, with a line that says what was cut                                                                                                                             | As planned                                                                                                                                                                                        |
| Not in the plan                                                        | `toolSources`: tools that are found at run time. The host asks for them when a run starts and waits a bounded time.                                                                                             | The tools of an MCP server are not known when the host is created, and a service worker has to register its host at once                                                                          |
| Not in the plan                                                        | The buttons of an approval work 400 ms after it appears, and the prompt does not take the focus                                                                                                                 | A click or a key that was meant for something else must not answer the question                                                                                                                   |

**Done when**

| Criterion                                                                                             | State                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The extension example summarizes a page through a content-script tool, after an approval prompt       | Done. In the browser test the script is put into the tab when the run starts, the panel asks, and the page is read only after the yes. The offline model's summary is a quotation of the page. |
| Denying an approval produces a tool error the model can react to, and the run continues               | Done. A host test reads the model's next request. Browser tests do it in a page and in the extension.                                                                                          |
| A content-script connection is refused for every command except tool provision, and a test asserts it | Done. An adapter test sends each kind of command over a content-script port. It also checks that no session event is sent there.                                                               |
| A provided tool whose client disconnects fails within a bounded time                                  | Done. Host tests cover a client that withdraws and one that never answers. An adapter test covers a closed port.                                                                               |

**Not verified**

- A real model, and a real MCP server. The tests use a scripted model and a
  fixture server that answers in JSON. An answer as a stream of events is
  covered by a unit test only.
- An MCP server on another origin than the page. The fixture is on the page's
  own origin, so no CORS rule was exercised.
- `captureVisibleTab`, `listTabs` and `activateTab` in a browser. Their tests
  use a stand-in for `chrome`.
- Putting the content script into a tab under `activeTab`, after a real press
  on the extension's icon. The browser test grants the host permission in its
  copy of the manifest instead.
- A browser other than Chrome.

**Left for later milestones**

- Tools for a host that runs in a worker. v0.7 uses the bridge for it.
- MCP servers that need OAuth, servers the user adds in the settings, and MCP
  resources and prompts.
- A question that outlives its host. Reloading the page interrupts the run.
- A page of what the user has allowed, and a yes that is kept across reloads.
- Pictures in a tool result. They reach the model. The transcript shows text.
- In a web application with several tabs, a tab's tools serve the runs of that
  tab only.

### v0.7 Host lifecycle and context

**Outcome.** Long work survives ordinary browser behaviour, and long sessions do
not hit the context limit.

**Status.** Built. The design below is the plan as it was written. What was
built differs in several places, and the table after it says where and why.

**Scope**

1. SharedWorker host for the web
2. Service worker lifetime management during runs
3. Resuming interrupted runs
4. Context budgeting and compaction
5. Steering and follow-up input
6. Image attachments

**Design**

_SharedWorker host._ `createWebHarness({ host: "shared-worker" })` places one
host in a SharedWorker for all tabs of the origin. The cross-tab relay and
cancel routing disappear, because there is one host. A run continues as long as
any tab is open. DOM tools reach the page through the tool bridge. The in-page
host remains the default and the fallback where SharedWorker is unavailable.

_Service worker lifetime._ Chrome stops an idle extension service worker after a
short period, and its rules for what counts as activity have changed across
versions. The plan is to measure first: long generations, slow first tokens, and
runs with no panel open. Then keep the worker alive only while a run is active,
and release it immediately after. If measurement shows that is not enough, an
offscreen document is the alternative host to evaluate.

_Resume._ `run.resume` starts a new run from the committed history of an
interrupted one. A tool call in the `unknown` state blocks resume until the user
says whether to retry it or record it as failed. This keeps the v0.1 guarantee
that the harness never repeats a side effect on its own.

_Context._ The host tracks token use from provider-reported usage. Before a
request it prunes through pi-agent-core's `transformContext`. Past a threshold
of the model's context window it compacts: older turns are summarized by the
model and replaced, in the model-facing history only, by a compaction entry. The
display history is never rewritten.

_Steering._ Input sent during a run is queued through pi-agent-core's steering
and follow-up queues instead of being rejected with `SESSION_BUSY`. This
covers A2UI actions too.

_Attachments._ This adds the `image` part and the `attachments` store that the
v0.3 plan had listed. Image parts are stored as Blobs and sent to models that
accept image input.

**The measurement.** `e2e/lifetime.mjs` loads the built extension example into
a browser it starts itself, sends the offline demo model a request that takes
it about 107 seconds to answer, closes the side panel, and disconnects from the
browser, because an attached debugger keeps a service worker alive. After 135
seconds it connects again and reads what the store holds. On Google Chrome
155.0.8059.40 on macOS:

| Keep-alive | The run     | The model had counted to | Which is                 |
| ---------- | ----------- | ------------------------ | ------------------------ |
| Off        | Interrupted | 360 of 1,200             | About 29 seconds of text |
| On         | Completed   | 1,200 of 1,200           | The whole 107 seconds    |

Without the keep-alive the worker was stopped about half a minute after the
panel closed, which is Chrome's idle limit, and the run was found interrupted.
Three measurements stopped at 358, 360 and 360. With it, the run completed
while no page was open and nothing was attached. The script fails if the run
with the keep-alive does not end within the 135 seconds. The demo model writes
from a timer and makes no network request, so this shows that the call every
20 seconds counts as activity. It does not show what a real streaming response
does by itself.

**What changed from the plan**

| Plan                                                                         | Built                                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createWebHarness({ host: "shared-worker" })`                                | Two entries of `@pi-web-harness/adapter-web`: `startSharedWorkerHost(options)` for the worker's script and `connectSharedWorker(worker)` for the page. The application creates the `SharedWorker`.                                                | The host's options hold functions, which cannot be sent to a worker. A bundler has to see the worker's script. And a page that only connects should not carry the agent runtime: the example's page is 96 kB gzipped against 159 kB. |
| The cross-tab relay disappears                                               | As planned. A page that closes is noticed through a Web Lock it held, since a port does not say so. Its tools are withdrawn and its tasks cancelled.                                                                                              | Without it a tool of a tab that is gone would be offered until a call to it timed out                                                                                                                                                |
| DOM tools reach the page through the tool bridge                             | As planned, and the bridge changed: two clients may provide a tool of the same name, and a run uses the tools of the client that started it (`toolProviders`). v0.6 refused the second.                                                           | Every tab of an application provides the tool that reads its own page                                                                                                                                                                |
| Measure, then keep the worker alive only while a run is active               | `onBusy` on the host, and `keepAlive` in `startExtensionHost`, on by default: a call to `chrome.runtime.getPlatformInfo()` every 20 seconds while a run or a task is in progress. An offscreen document was not needed.                           | The measurement above                                                                                                                                                                                                                |
| `run.resume` starts a new run from the committed history                     | As planned. The new run has `resumes` and no message of the user's. The model is told in a line of text that the run was interrupted.                                                                                                             |                                                                                                                                                                                                                                      |
| An `unknown` tool call blocks resume until the user decides                  | `decisions: Record<toolCallId, "retry" \| "fail">`, `DECISION_REQUIRED` without one. The decision is told to the model. With `"retry"` the model makes the call again, and it passes the tool policy like any call. The harness executes nothing. | "Record it as failed" and "retry it" both end with the model knowing, and only the model can make a call that fits what happened since                                                                                               |
| The host tracks token use from provider-reported usage                       | An estimate from the text: a quarter of a token for a character, one for a CJK character, 1 200 for an image                                                                                                                                      | The reported number comes after a request and describes the last one. After a summary it describes a history that is no longer sent. The reserve absorbs the error.                                                                  |
| Prune before a request, compact past a threshold                             | One step before every request: when the estimate is over the window less the reserve, the older part is summarized. Nothing is pruned separately.                                                                                                 | Tool results are capped when they enter the history (v0.6), which was what pruning was for                                                                                                                                           |
| Older turns are replaced, in the model-facing history, by a compaction entry | Nothing is replaced. The session record says from which entry the model reads and what summary stands before it. The transcript gets a `compaction` part.                                                                                         | Nothing has to be undone or migrated, and a later version can summarize differently                                                                                                                                                  |
| Input during a run is queued instead of rejected                             | As planned: `run.start` has `whenBusy`, with `"steer"` as the default, `"follow-up"` and `"reject"`. It answers with the id of the run that took the input.                                                                                       |                                                                                                                                                                                                                                      |
| Image parts are stored as Blobs                                              | As base64 text, in an `attachments` store of their own. The message and the history entry name the attachment. A client reads the content with `attachment.get`.                                                                                  | A model request takes base64, and an extension's port carries JSON. A Blob would be converted on every request. It costs a third more space.                                                                                         |
| Sent to models that accept image input                                       | A model that does not is refused before anything is recorded: `MODEL_INPUT_UNSUPPORTED`. Four image types, 8 images of 5 MiB unless `imageLimits` says otherwise.                                                                                 |                                                                                                                                                                                                                                      |
| Not in the plan                                                              | The chat reads the host's capabilities and offers what it can do: a composer that stays open during a run, images, the offer to continue                                                                                                          | The same chat is mounted on hosts of different versions                                                                                                                                                                              |

**Done when**

| Criterion                                                                                                 | State                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| With the SharedWorker host, closing the tab that started a run does not stop it while another tab is open | Done. In the browser test a run is started in one tab, given more input, and that tab is closed. The second tab sees the same run complete, with both inputs answered. An adapter test does the same over real message channels.                                      |
| A documented test shows how long an extension run survives with the panel closed, before and after        | Done, as a measurement: `e2e/lifetime.mjs`, with the result above. It is not part of the test run, because it takes minutes and measures the browser.                                                                                                                 |
| An interrupted run resumes, and an `unknown` tool call is never retried without a decision                | Done. Host tests: no decision is `DECISION_REQUIRED` with no model request and no tool run, `"retry"` and `"fail"` each reach the model, and the tool runs only when the model calls it again. Browser test: a reload while a tool call waits, then the chat's offer. |
| A session longer than the context window keeps working, and compaction is visible in the UI               | Done. Host tests: at the start of a run, in the middle of one, with a summary that fails, and turned off. Browser test: with the window set to 1 200 tokens the second message is summarized, the run completes, and the mark is on screen.                           |

**Not verified**

- A real model. Summaries, input during a run, a resumed run and images were
  tested with a scripted model and with the offline demo model. How well a
  given model summarizes, and what it does with input in the middle of its
  work, is not known.
- Keeping the service worker awake during a real streaming request, and for
  longer than the measured run. One Chrome version was measured.
- The estimate against a real tokenizer.
- A browser other than Chrome. MDN counts SharedWorker as present in every
  browser it tracks only since May 2026, and notes that support varies in
  part. The example's fallback to a host in the page was not run in a browser.
- That the worker notices a closed tab, in a browser. The browser test shows
  the run going on. The withdrawal of the closed tab's tools is tested with a
  stand-in for Web Locks.
- An A2UI action sent during a run.
- Large images. The tests use one pixel.
- A session with images that is continued on a model that reads none.

**Left for later**

- Input during a run from a tab that does not own it, with a host per tab.
- Counting with the numbers a provider reports, a command to summarize now,
  and showing how full the context is.
- Files other than images, images in tool results, and making a large image
  smaller before it is sent.
- A question to the user that outlives its host.
- An offscreen document as the extension's host, should the keep-alive prove
  insufficient for real streams.

### v1.0 Hardening and release

**Outcome.** Others can depend on it.

**Status.** Built, except for the four items marked open below. No release has
been published: publishing is a step someone takes by hand, and it has not been
taken.

**The plan, and where it stands**

| Plan                                                               | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A written compatibility policy for the SDK and for the protocol    | Done: [versioning.md](./versioning.md). The public API, the protocol and the stored data, with what a minor release may add. What it says about a newer host is tested.                                                                                                                                                                                                                                                                                                                                                        |
| Deprecated v1 paths are removed                                    | Done. `SessionPanel` and its style sheet are gone. `ProviderSettings` outside the chat has `provider-settings.css`. The code that converts older databases stays: it is not deprecated.                                                                                                                                                                                                                                                                                                                                        |
| Versioning with changesets, a changelog per package                | Done: one version for all twelve packages, which depend on each other by a caret range. `changeset status` plans 1.0.0 for each.                                                                                                                                                                                                                                                                                                                                                                                               |
| Publishing from CI with provenance                                 | Done: `.github/workflows/release.yml` published 1.0.0 on 2026-12-20 and 1.0.1 on 2026-12-22. It starts by hand only, checks everything, and publishes only when its `publish` input is set. It publishes through npm trusted publishing with no stored token, and the 1.0.1 archives carry a provenance statement. 1.0.0 has none, because the repository was private then. `@pi-web` was taken on npm, so the packages are published under `@pi-web-harness`, which the maintainer owns. See [RELEASING.md](../RELEASING.md). |
| An API reference generated from source                             | Done: [docs/api](./api), one file per package, 241 exports. `pnpm check:api` fails in CI when the build and the files differ.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Guides for React, for plain TypeScript and for an extension        | Done: [docs/guides](./guides/react.md), in both languages. Their code was written against the API reference. It is not compiled by a test.                                                                                                                                                                                                                                                                                                                                                                                     |
| A compatibility table for browsers and endpoints                   | Done for what is known: [compatibility.md](./compatibility.md). Endpoints as before. Browsers: what was run, what the code needs, and an assessment of Firefox and Safari.                                                                                                                                                                                                                                                                                                                                                     |
| A stable theming, part-renderer and embedding API for the chat app | Done by the policy: the options, the custom properties and the parts are public API, class names and test ids are not.                                                                                                                                                                                                                                                                                                                                                                                                         |
| A manual accessibility audit                                       | **Open.** The automated checks by axe-core stand. Nobody used the chat with a screen reader.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A visual regression suite                                          | **Open.** Screenshots differ between the macOS this is developed on and the Linux of CI, so a suite needs a decision on where its reference images are made.                                                                                                                                                                                                                                                                                                                                                                   |
| Firefox and Safari are assessed                                    | **Open for Safari.** Firefox was run after v1.0: every web check of the browser test in Firefox 159, and the extension in Manifest V2 and V3 through the chat inside a page. The extension's own pages were not driven there, because WebDriver BiDi cannot open them. Safari is assessed only: the web target uses nothing it lacks by MDN's data, and the extension target has not been ported to it.                                                                                                                        |
| Bundle size budgets per package enforced in CI                     | Done. Each package's built files have a gzip budget a little above their size, a tenth at most, in the bundle check.                                                                                                                                                                                                                                                                                                                                                                                                           |
| A benchmark for long sessions                                      | Done as a measurement: `e2e/bench-sessions.mjs`, with the result below.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A written threat model                                             | Done: [threat-model.md](./threat-model.md). Assets, who is trusted, each threat with its answer and with what is left.                                                                                                                                                                                                                                                                                                                                                                                                         |
| Guidance on CSP and Trusted Types for pages that hold keys         | Done, in the threat model, and tested: the strict pages of the browser test require Trusted Types. The chat needs no policy. Generated interface needs `lit-html`.                                                                                                                                                                                                                                                                                                                                                             |
| Secrets redacted from errors and logs                              | Already so since v0.2 for stored and shown errors. The one log line that carried a provider's error now goes the same way.                                                                                                                                                                                                                                                                                                                                                                                                     |
| A dependency audit                                                 | Done. The test runner's advisories are closed by its upgrade. **One is open:** `zod` 3, which the A2UI packages need. The host refuses an oversized block before it is validated. New versions wait a day before they can be installed.                                                                                                                                                                                                                                                                                        |
| A tracing hook the application can subscribe to                    | Done: `onTrace` on the host. Runs, model requests, tool calls, summaries and tasks, with times, outcomes and token counts, and no content.                                                                                                                                                                                                                                                                                                                                                                                     |
| No telemetry by default                                            | There is none at all                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Not in the plan**

- **A review of the v0.7 lifecycle code, and its fixes.** An independent read
  of that code found twelve defects: input lost with its host, input admitted
  twice, a failed write that left the model and the store apart, input after a
  stop, two inputs or two resumes at the same moment, a summary lost to a
  later failure, a summary requested after a stop, a call that was only asked
  about treated as possibly run, and three in the adapters and the client.
  Each has a test that fails on the code as it was. The
  [changelog](../CHANGELOG.md) lists them.
- **Packages checked as they are published.** `pnpm check:packages` packs
  every package, installs the archives outside the workspace, type-checks 23
  entry points there and loads 21 of them in Node. Two need a browser.
- **A newer host does not break an older client.** A message with a part of an
  unknown kind is accepted and drawn as far as it is known.
- **What the first application to move onto the harness needed.** A reading of
  it found three gaps, and each was closed after the plan above was done:
  - **A readable approval prompt.** The host says what a call does, what it
    acts on and what happens when it is allowed, for each call and with
    lookups if it needs them, and can leave out "allow in this chat" for one
    call. An application can draw the prompt itself, with the same 400 ms
    before it can be answered. A time limit, off by default, only answers no.
  - **The chat inside a web page.** An extension can let a content script be a
    client. That is off by default, and such a client is refused changes to
    providers, keys and the default model. The threat model says what the page
    can see of it.
  - **Firefox.** The extension adapter and its tool pack use `browser` where it
    exists, the host runs in Firefox's event page, and the example builds for
    Manifest V2 and V3. `pnpm test:firefox` runs a stock Firefox, and CI has a
    job for it.
- **A web example that is an application.** The web example is a tool site
  with the chat docked as its assistant, which acts on the tool in view and
  asks before it changes anything. The README shows it in pictures that
  `pnpm screenshots` retakes.
- **A live test.** `pnpm test:live` runs the host against a model the
  developer names in environment variables. It is not part of CI.
- **Reasoning levels.** A host default, a level for one run and one for one
  task, and a choice in the chat behind `features.thinking`. All off by
  default, and a model that does not reason is asked for none.

**The measurement**

`e2e/bench-sessions.mjs` fills a session of the web example by copying the
records of a real run in IndexedDB, then measures in a fresh page. Each number
is the median of three. Google Chrome 155.0.8059.40 on macOS, one machine:

| Messages in the session | Text    | Page load, short session | Page load, this session | Switch to it | Heap  | A run in a short session | A run in it |
| ----------------------- | ------- | ------------------------ | ----------------------- | ------------ | ----- | ------------------------ | ----------- |
| 1,008                   | 0.8 MB  | 56 ms                    | 58 ms                   | 57 ms        | 16 MB | 409 ms                   | 422 ms      |
| 10,000                  | 8 MB    | 71 ms                    | 61 ms                   | 111 ms       | 25 MB | 410 ms                   | 478 ms      |
| 50,000                  | 40.3 MB | 72 ms                    | 238 ms                  | 333 ms       | 57 MB | 426 ms                   | 656 ms      |

Opening a session costs in proportion to its size, because `session.get`
returns every message: about a third of a second for 50,000. Drawing does not,
because the transcript draws the latest messages only: 45 message elements
were on screen in every case. A run in the longest session took 230 ms longer
than in a short one. The demo model answers from memory, so these runs contain
no network time. Context was set so large that nothing was summarized, which
measures storage and drawing and not what a model would be sent.

**Not verified**

- Safari, and the extension's own pages in Firefox: its sidebar, its options
  page and the request for an endpoint's permission. The Firefox job in CI has
  not run yet.
- An approval card that an application draws through `mountChat`. It is
  type-checked, and the same card through React is drawn in the browser test.
- A real model beyond one OpenAI-compatible gateway, which `pnpm test:live`
  ran after v1.0. No hosted API was called directly, and no
  Anthropic-compatible endpoint was run.
- That the size limit before validation is enough against the open `zod`
  advisory. It was reasoned.
- The guides' code as a whole. Each call in them is in the API reference, and
  the examples in this repository, which are built and tested, do the same
  things.
- The SharedWorker page under Trusted Types in the test run. It was tried by
  hand: the page has to pass the worker's address through a policy of its own.

**Left for later**

- The first release, and with it the first real test of the policy.
- A screen reader pass and a visual regression suite.
- Safari in the browser test. For the extension target that is a port.
- Paging `session.get`, which is what the benchmark shows opening a very long
  session to cost.
- A limit on the tokens of a run, which an application has to build from
  `onTrace` today. The turns of a run have one, `maxTurns`, since the first
  consumer asked for it.
- An `@a2ui` release that moves to a patched `zod`.

## 4. Cross-cutting work

**Testing.** Each milestone extends the same two layers.

| Milestone | Adds                                                                                                                                                                                                                                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v0.2      | Fixture servers for OpenAI-style and Anthropic-style streaming, with switchable CORS. Probe classification. Extension permission flow.                                                                                                                                                                                                    |
| v0.3      | Migration tests from captured databases. Event loss and reordering. Write-count assertions.                                                                                                                                                                                                                                               |
| v0.4      | Mounting in a plain page, a React app and an extension panel. Style isolation in both directions. A strict CSP page. Accessibility checks.                                                                                                                                                                                                |
| v0.5      | A2UI off leaves bundles and requests unchanged. Validation of model output. Replay after reload. Media and link rules. Idempotent actions.                                                                                                                                                                                                |
| v0.6      | Policies and approvals. Tool bridge disconnects and time limits. Protocol restriction for content scripts. A fixture MCP server. MCP code and the content script in the bundle check.                                                                                                                                                     |
| v0.7      | A SharedWorker host over real message channels, with a stand-in for Web Locks. Closing the starting tab in a browser. Input during a run. Resume with and without decisions. Compaction at the start and in the middle of a run. Images from the request to the store and back. A lifetime measurement outside the test run.              |
| v1.0      | Every package packed, installed outside the workspace, type-checked and loaded. The public API against its written reference. A size budget per package. Trusted Types on the strict pages. A client that meets a part or an event of an unknown kind. A regression test for each defect of the review. A benchmark outside the test run. |

The extension case of the browser smoke test should run in CI. It needs a
browser build that can load an unpacked extension, which the CI job does not
have yet.

**Upstream.** pi is pinned to an exact version and moves quickly. Only
`runtime-host` and `model-pi-ai` import it. Upgrades are a dedicated change with
the contract tests as the gate. The A2UI libraries get the same treatment from
v0.5: an exact pin, and imports from the `a2ui` package only. MCP has no
upstream package: `mcp` carries its own client.

**Bundle size.** From the example builds, for reference:

| Artifact                                                                     | v0.1              | v0.2, direct model access | v0.3              | v0.4                                 | v0.5                                      | v0.6                                      | v0.7                                      | v1.0                                      |
| ---------------------------------------------------------------------------- | ----------------- | ------------------------- | ----------------- | ------------------------------------ | ----------------------------------------- | ----------------------------------------- | ----------------------------------------- | ----------------------------------------- |
| Web example, loaded with the page                                            | 342 kB, 107 kB gz | 401 kB, 126 kB gz         | 422 kB, 133 kB gz | 456 kB, 146 kB gz, in several chunks | 461 kB, 147 kB gz                         | 470 kB, 150 kB gz                         | 490 kB, 159 kB gz                         | 493 kB, 160 kB gz                         |
| Web example, OpenAI-compatible API chunk, loaded on first use                | 436 kB, 99 kB gz  | 421 kB, 94 kB gz          | 421 kB, 94 kB gz  | 421 kB, 94 kB gz                     | 421 kB, 94 kB gz                          | 421 kB, 94 kB gz                          | 421 kB, 94 kB gz                          | 421 kB, 94 kB gz                          |
| Web example, Anthropic-compatible API chunk, loaded on first use             | not included      | 218 kB, 59 kB gz          | 218 kB, 59 kB gz  | 218 kB, 59 kB gz                     | 218 kB, 59 kB gz                          | 218 kB, 59 kB gz                          | 218 kB, 59 kB gz                          | 218 kB, 59 kB gz                          |
| Web example, the page with generated interface                               |                   |                           |                   |                                      | 1,419 kB, 409 kB gz                       | 1,429 kB, 414 kB gz                       | 1,449 kB, 423 kB gz                       | 1,452 kB, 424 kB gz                       |
| Extension example, side panel page                                           | not measured      | not measured              | not measured      | 282 kB, 89 kB gz                     | 285 kB, 90 kB gz                          | 289 kB, 91 kB gz                          | 297 kB, 94 kB gz                          | 297 kB, 94 kB gz                          |
| Extension example, service worker                                            | 110 kB, 34 kB gz  | 600 kB, 149 kB gz         | 618 kB, 155 kB gz | 618 kB, 155 kB gz                    | 620 kB, 156 kB gz                         | 626 kB, 158 kB gz                         | 639 kB, 162 kB gz                         | 643 kB, 163 kB gz                         |
| Extension example built with generated interface: side panel, service worker |                   |                           |                   |                                      | 816 kB, 234 kB gz and 1,383 kB, 361 kB gz | 820 kB, 235 kB gz and 1,390 kB, 364 kB gz | 828 kB, 238 kB gz and 1,403 kB, 368 kB gz | 828 kB, 237 kB gz and 1,407 kB, 370 kB gz |
| `@pi-web-harness/chat`, first load, with React inside                        |                   |                           |                   | 271 kB, 85 kB gz                     | 275 kB, 86 kB gz                          | 278 kB, 87 kB gz                          | 285 kB, 89 kB gz                          | 285 kB, 89 kB gz                          |
| Chat app, on demand: reply formatting, highlighting, settings                |                   |                           |                   | 8 kB, 1.5 kB and 6 kB                | 8 kB, 1.5 kB and 6 kB                     | 8 kB, 1.5 kB and 6 kB                     | 8 kB, 1.5 kB and 6 kB                     | 8 kB, 1.5 kB and 6 kB                     |
| `@pi-web-harness/chat/a2ui`, only when imported                              |                   |                           |                   |                                      | 144 kB gz                                 | 144 kB gz                                 | 144 kB gz                                 | 144 kB gz                                 |
| Web example, the page with tools and MCP                                     |                   |                           |                   |                                      |                                           | 477 kB, 153 kB gz                         | 496 kB, 162 kB gz                         | 500 kB, 163 kB gz                         |
| Extension example, content script                                            |                   |                           |                   |                                      |                                           | 6 kB, 2.5 kB gz                           | 6 kB, 2.6 kB gz                           | 6 kB, 2.7 kB gz                           |
| Web example, the page whose host is in a SharedWorker                        |                   |                           |                   |                                      |                                           |                                           | 300 kB, 96 kB gz                          | 300 kB, 96 kB gz                          |
| Web example, that SharedWorker                                               |                   |                           |                   |                                      |                                           |                                           | 202 kB, 64 kB gz                          | 205 kB, 65 kB gz                          |

The web example's page grew in v0.4 by the chat app: the message catalog in two
languages, the session list and the transcript. Its Markdown renderer, code
highlighting and settings are not in that number. They load on first use.

Generated interface is the largest thing an application can switch on. None of
it is in a build that did not ask for it, and `scripts/check-bundle.mjs` holds
the examples to that.

Tools cost little. Approvals and the tool bridge added about 9 kB to the web
example's page, and the MCP client adds 7 kB to the one page that uses it. The
content script is held to 4 kB gzipped by the same check, because it is put
into other people's pages.

v0.7 added about 9 kB to a page that runs the host: summaries, images, input
during a run and going on after an interruption, with their part of the chat.
A page that only connects to a SharedWorker is a third smaller than one that
runs the host, 96 kB against 159 kB, because the agent runtime is in the
worker. The worker loads the code of an API on first use, as a page does. The
chat app's first load is at 89 kB of its 92 kB budget.

v1.0 added 3 kB to a page that runs the host, which is what the fixes to
input during a run and to recovery cost. Every package now has a budget of its
own in the same check: `runtime-host` is 30.7 kB of 32, `ui-react` 45.1 kB of
49.7, and `chat`, which carries React, 236.5 kB of 260.

The extension's service worker grew because it now carries the
OpenAI-compatible API. v0.1 shipped the demo model only.

An extension service worker cannot load chunks the way a page does, so its
bundle includes every API implementation it registers. Provider choice is
therefore a size decision in extensions. The same holds for A2UI: turning it on
in an extension adds its agent-side library to the worker.

## 5. Risks

| Risk                                                                         | Effect                                                             | Response                                                                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| An endpoint refuses browser origins                                          | The web target cannot reach that provider directly                 | Probe and say why. Document the `fetch` override. Recommend the extension target for unrestricted reach.       |
| A key is exposed by script injection on the web target                       | The user's key leaks                                               | State the limit of at-rest encryption. Publish CSP guidance. Offer passphrase mode.                            |
| Chrome stops the service worker mid-run                                      | Long extension runs are interrupted                                | Measure, manage lifetime, resume. All in v0.7.                                                                 |
| The browser evicts IndexedDB under pressure                                  | Sessions and keys are lost                                         | Request persistent storage. Offer export.                                                                      |
| pi changes its API                                                           | The host or the model binding breaks                               | Exact pin, two integration seams, contract tests                                                               |
| Provider SDKs grow the bundle                                                | Slow extension start                                               | Per-provider imports, sizes reported in CI                                                                     |
| Page content steers the agent into a harmful tool call                       | Unwanted side effects                                              | Approvals by default for tools with side effects. Policy does not depend on model behaviour.                   |
| Rendered model output is used to send data out or to imitate the application | Data leaves through an image URL, or the user trusts a fake prompt | Remote media and links follow an allow-list. Generated surfaces stay in a marked frame inside the chat window. |
| The chat app clashes with the application it is embedded in                  | Broken styles on either side, or a loosened CSP                    | Shadow root, container queries, no globals. Isolation and strict-CSP tests in CI.                              |
| The A2UI libraries are 0.x, and the agent-side one targets Node.js           | It may not run in a service worker, may be large, and may change   | Feasibility check first. Exact pin. One package imports them. Off by default.                                  |

## 6. Decisions needed

These are choices for the project owner. The plan works with any answer, but
each one shapes a milestone.

1. **Package scope.** Decided: `@pi-web` was taken on npm, so all twelve
   packages were renamed to the `@pi-web-harness` scope before the first
   release.
2. **Key storage default.** Transparent encryption with a key kept in the
   browser profile, or a passphrase the user enters each session. The first is
   easier, the second is stronger. The plan assumes the first, with the second
   as an option, and v0.2 was built that way.
3. **Chat app scope.** Whether Pi Web's session branching, session export and
   references to other sessions belong in the window before v1.0. The plan
   assumes they do not.
4. **Gateway mode.** Keep it as a supported, documented path next to direct
   access. The plan assumes yes, since it costs almost nothing in this design.
5. **Safari.** v1.0 was built and tested in Chrome, and Firefox became a target
   after it. Whether Safari becomes one for the web adapter, which needs a test
   run, and for the extension adapter, which needs a port.
6. **Other frameworks.** The custom element covers embedding in any framework.
   Whether native Vue or Svelte bindings over the hooks belong in this
   repository or stay with the community.
7. **Visual regression.** Where the reference images are made: on the Linux of
   CI, which a contributor on another system cannot reproduce, or per system.

Decided so far:

- **UI ambition.** The project ships a complete conversation window that
  applications embed, with headless hooks and components underneath it. This
  replaces the earlier question of one panel or a split.
- **A2UI.** Supported as an option the integrator turns on. It is off by
  default.
- **Order of v0.5 and v0.6.** A2UI comes before page tools.
- **Firefox.** A target for both adapters, from Firefox 128: `AbortSignal.any`
  needs 124, and the optional host permissions of Manifest V3 need 128. The
  extension builds for Manifest V2, which most Firefox extensions ship today,
  and for V3.

## 7. Non-goals

- **A server-side runtime.** pi already runs agents on servers and in terminals.
- **Hosting or relaying model traffic.** The project will not operate a proxy.
- **A standalone chat application.** The chat app is a part that applications
  embed. The project will not ship a hosted or installable app of its own, and
  the server-backed features of Pi Web stay out.
- **Syncing sessions across devices.** Export and import may come. A sync
  service will not.
- **Embeddings or vector search for memory.** Memory stays explicit and
  keyword-based until there is a clear local-first way to do more.
