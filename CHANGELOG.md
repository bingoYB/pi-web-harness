# Changelog

Notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The packages follow
[Semantic Versioning](https://semver.org/) from 1.0.0 on, and the protocol and
the stored data follow the policy in [docs/versioning.md](./docs/versioning.md).

## 1.0.1 - 2026-12-22

### Changed

- The packages are published through npm trusted publishing and carry a
  provenance statement, which 1.0.0 lacks. The code is the same as in 1.0.0.

## 1.0.0 - 2026-12-20

### Removed

- The root entry of `@pi-web-harness/adapter-webextension`, because it repeated
  `/client`. Import from there:
  `import { connectExtensionClient } from "@pi-web-harness/adapter-webextension"` →
  `import { connectExtensionClient } from "@pi-web-harness/adapter-webextension/client"`,
  and the same for `requestEndpointPermission`.
- `EndpointKind` from `@pi-web-harness/ui-react`, because `@pi-web-harness/model-pi-ai`
  exports another thing by that name. Use `Exclude<ProviderKind, "builtin">`
  from `@pi-web-harness/protocol`.
- `chatStyles`, `modelKey`, `parseModelKey`, `usageText`, `applyToSessions`
  and `invalidateModels` from `@pi-web-harness/ui-react`. They were internal and
  documented nowhere. `Chat`, `chatRoot` and `adoptChatStyles` apply the
  chat's styles, and a model reference is `{ providerId, modelId }`.
- `StopProviding.announce`, because the client announces its tools again by
  itself when its transport reports a reconnect. A transport of your own that
  reconnects implements `onReconnect`, or uses `connectWire` and calls
  `reconnected()` once the channel is open again: `stop.announce()` →
  `wire.reconnected()`.

- `SessionPanel` and `@pi-web-harness/ui-react/styles.css`, as announced. `Chat`
  replaces the panel. A `ProviderSettings` placed outside the chat takes its
  styles from `@pi-web-harness/ui-react/provider-settings.css`.

### Fixed

- Tools that a client offered while its connection to a SharedWorker or an
  extension's background was closing stayed with the host, and a call to one
  waited until it timed out. They are withdrawn.

- The transcript stays at its end while it follows the conversation and
  something grows after it was drawn, such as Markdown that loads on demand or
  an image. It stopped a few lines short before.
- The transcript stopped following when an answer grew between a move to its
  end and the scroll event of that move, which a slow machine makes likely.
  Only a move up stops it now.
- The "Jump to the latest message" button took the focus with it when pressed
  from the keyboard. The focus stays in the transcript.
- A tool call that waited for the user's answer said "Running" in the chat,
  because the host marks a call as started before it asks. While the approval
  prompt asks about it, the call says "Waiting for your answer" (label
  `tool.waiting`). Once it is answered, it shows its status again. Nothing
  stored changes.
- Input that a run took but the model had not read yet was lost when the host
  went away. It is stored with the session and is part of the history when the
  run is continued.
- A tool call that was still waiting for the user's answer when its host went
  away was marked `unknown`, and the user was asked whether to repeat a call
  that never ran. It is now `failed`, as not carried out, and going on asks
  nothing about it.
- The same input sent twice at the same moment, during a run, was given to the
  model twice.
- Input whose write failed could leave a run that the model had been given the
  input for and the store had not. The model gets the input, the caller gets
  the error, and sending again returns the same run.
- Input sent after a run was told to stop was handed to that run and lost. It
  starts a run of its own.
- Two inputs sent to an idle session at the same moment: one of them failed
  with `SESSION_BUSY`. The run that was admitted first takes the other.
- `run.resume` sent twice at the same moment, before the run was found
  interrupted, could start two runs.
- A summary that could not be made replaced the earlier summary with nothing,
  so the model lost what the earlier one said. The earlier summary stays, with
  a note that a later part is missing.
- A run that was told to stop still asked the model for a summary.
- `client.tools.provide(...).active` was always `true`, so a client that
  provided and withdrew tools more than sixteen times sent `run.start`
  commands the host refused.
- In an extension, input for a session that was already running disconnected
  the content script the run was using.
- A page whose host is in a SharedWorker could offer its tools before the
  worker was able to tell that the page had gone.

### Changed

- Every package is renamed to the `@pi-web-harness` scope, because `@pi-web` was
  taken on npm: `@pi-web/client` → `@pi-web-harness/client`, and the same for
  the other eleven. Nothing was ever published under `@pi-web`.
- A provider registry keeps its data in the store of the host it is given to,
  and asks that host whether an endpoint can be reached. So an application
  names its database once, on the adapter, and creates no store of its own.
  `createProviderRegistry`'s `store` is optional, and a registry given its own
  `store` or `canReach` keeps them. A registry used before it has a store
  rejects with `INVALID_OPTIONS`. A registry without a store of its own throws
  `INVALID_OPTIONS` when a second host with another store is given it, because
  its keys and the sessions would end up in two databases. Code that passes
  the store to both still works. To make it shorter, drop `store` from
  `createProviderRegistry` and give the adapter `databaseName` alone:
  `createWebHarness({ store, models: createProviderRegistry({ store, kinds }) })`
  → `createWebHarness({ databaseName: "my-app", models: createProviderRegistry({ kinds }) })`.
  `@pi-web-harness/persistence` is then needed only by an application that creates a
  store itself.
- `startExtensionHost` gives its provider registry `hasEndpointPermission` as
  `canReach`, unless the application sets `canReach` on the host. Drop
  `canReach: hasEndpointPermission` from `createProviderRegistry` in the
  background.
- `createWebHarness` is synchronous and returns a `WebHarness`
  (`{ client, dispose }`), because it awaited nothing, and a promise forced a
  React application into an effect or a top-level `await`. A missing
  `navigator.locks` (`WEB_LOCKS_REQUIRED`) and options the host refuses
  (`INVALID_OPTIONS`) are thrown instead of rejected. Remove the `await`:
  `const { client } = await createWebHarness(options)` →
  `const { client } = createWebHarness(options)`. A `.then` on the result
  fails, and a `.catch` no longer sees the errors: call it in a `try`.
- The adapters' types are declared. `WebHarnessOptions`,
  `SharedWorkerHostOptions` and `ExtensionHostOptions` are `RuntimeOptions`
  with the adapter's own options. `startSharedWorkerHost` returns a
  `SharedWorkerHost` and `startExtensionHost` an `ExtensionHost`, and
  `connectSharedWorker`, `connectExtensionClient` and `connectContentClient`
  return `HarnessClient & { disconnect(): void }`. Nothing changes at run
  time.
- `HarnessClient` is a declared interface in `@pi-web-harness/client`, and
  `createClient(transport)` returns it. Editors, type errors and the API
  reference show the name instead of the whole object. Nothing to do.
- The chat's settings offer the kinds of endpoint the host reports in
  `hello`, so an application no longer repeats its registry's `kinds`.
  `providerKinds` on `Chat`, `mountChat` and `<pi-web-chat>`, and `kinds` on
  `ProviderSettings`, default to them, and to `openai-compatible` and
  `anthropic-compatible` on a host that does not report any. Remove one that
  repeats the registry's `kinds`, and pass one only to offer fewer. Their type
  is `Exclude<ProviderKind, "builtin">[]`.
- `RuntimeHost` is an interface and has `connect()` (see Added). Code that
  calls a host is unaffected. An object of your own typed as `RuntimeHost`,
  such as a test double, needs a `connect` member.
- The SharedWorker and extension adapters take one `host.connect()` for each
  port, and use the protocol's wire, so the rules of a client behind a channel
  and the handling of its messages are each written once. The messages keep
  their shapes. A request's `id` is a counter of the wire instead of a random
  id, which a host never read.
- The option that replaces interface labels is `labels`, not `messages`, on
  `Chat`, `ChatView`, `mountChat` and the `options` of `<pi-web-chat>`, because
  `messages` read as the conversation. The types are `Labels` and `LabelKey`,
  not `Messages` and `MessageKey`. Keys and texts are unchanged. Migrate:
  `<Chat messages={{ "chat.title": "…" }}>` →
  `<Chat labels={{ "chat.title": "…" }}>`; `mountChat(el, { messages })` →
  `mountChat(el, { labels })`; `Partial<Messages>` → `Partial<Labels>`.
- `useChat` takes options, `useChat(client, sessionId, { onSession, a2ui })`,
  because five arguments in a row were hard to read, and it reads from the
  host whether a run takes input, so `steering` is gone. `send` and `resume`
  take options too. Migrate:
  `useChat(client, id, setId, a2ui, { steering })` →
  `useChat(client, id, { onSession: setId, a2ui })`;
  `send(text, model, images, level)` →
  `send(text, { model, images, thinkingLevel: level })`;
  `resume(decisions, model, level)` →
  `resume(decisions, { model, thinkingLevel: level })`.
- The hooks of one client share one `hello`. `useHostInfo` answers at once in
  a component that mounts after the host answered, and asks again after a
  `hello` that failed.

- The bundle check no longer has size budgets. It reports the chat's first
  load, each part that loads on demand, the content script and each package,
  gzipped, and still fails on code where nobody asked for it, such as A2UI,
  MCP or the agent runtime, and on a second React.
- `ProviderKind` is an open union, as `docs/versioning.md` now lists: a client
  accepts a provider of a kind it does not know, and the settings show such a
  kind by its id. A host still refuses a kind it was not given.
- The chat has a plainer, softer look, like most chat apps: neutral greys and
  a blue accent; the user's messages in accent bubbles on the right and the
  assistant's in grey bubbles on the left, with the steps of one answer kept
  together; a tool call as one quiet line that opens; the composer in one
  rounded box with round send and stop buttons; an empty conversation's note
  and suggestions in the middle; and the question before a tool call as a
  card with its title inside, pale red when the call is destructive. Every
  colour default changed, and the radius is 8px (it was 10px).
  `--pi-color-user` is now the fill of the user's messages, and their text is
  the new `--pi-color-on-user`: a page that set `--pi-color-user` to a light
  colour sets `--pi-color-on-user` as well. The standalone
  `provider-settings.css` reads the same tokens, and the web example uses the
  same palette. The chat's first load is 92.8 kB gzip.
- `HostTool` is a pi `AgentTool` whose `execute` takes an optional fifth
  argument. Every `AgentTool` is still a `HostTool`, and a `HostTool` is still
  an `AgentTool`.
- A client accepts a run that failed with an error code it does not know, as
  `docs/versioning.md` says of `RunErrorCode`. It refused such a run before.
  The transcript shows the general "The run failed." for such a code, with
  the host's own message, where it would have shown the message key.
- A model taken from an endpoint's model list is no longer always text only,
  without reasoning and with an output limit of 4,096: what the list says
  applies (see Added). Two consequences follow from a larger listed output
  limit. An Anthropic-compatible request asks for it as `max_tokens`, as
  pi-ai does for its own catalog, less where the context window leaves less
  room. And the host keeps up to a quarter of the context window free for the
  reply before it summarizes, where it kept 4,096 tokens.
- `@pi-web-harness/mcp` labels a tool by its display name in the order the MCP
  specification gives: `title`, then `annotations.title`, then the tool's name
  as the host knows it, `<server>_<tool>`.
- A run that was told to stop ends as `cancelled`, also when the provider
  answered the stopped request with an error.
- A client accepts a message with a part of a kind it does not know, and a
  failed connection test with a reason it does not know, so that a newer host
  can add either. `Part` and `ProbeFailure` are open unions: see
  `docs/versioning.md`.
- The packages depend on each other by a caret range instead of the exact
  version.

- `run.start` for a session that is running no longer fails with
  `SESSION_BUSY` at the host that owns the run. The run takes the input, and
  the command returns that run's id. `whenBusy: "reject"` restores the old
  behaviour.
- Two clients may provide a tool of the same name. `tools.provide` no longer
  refuses a name another client has taken, only the name of one of the host's
  own tools. A run uses the tools of the client that started it.
- A long session is summarized for the model once it no longer fits the
  model's context window. This is on by default. `compaction: false` on the
  host turns it off.
- The IndexedDB database is at version 4, with a store for attachments. An
  older database is converted when it is opened, and a build from before this
  change cannot open the converted database.
- `Part` has two more kinds, `image` and `compaction`. A client that draws
  parts has two more cases.
- An extension's service worker stays awake while a run or a task is in
  progress. `keepAlive: false` on `startExtensionHost` turns that off.
- `createDemoModel`'s `reply` may return `{ text, tokensPerSecond }`.
- `Store` implementations need `attachment` and `putAttachment` in their
  session transactions, and `remove` deletes a session's attachments.

- The extension example reads the page through a content script that is put
  into the tab when a run starts, and asks before it does. Its `read_document`
  tool, which ran a script from the background, is gone.
- `HarnessEvent` includes `tool.invoke` and `tool.cancel`. They carry a
  `providerId` and no `sessionId`, and are meant for one client.
- `HostTool` is an `AgentTool` with an optional `policy`.
- Both examples use the chat app. The web example floats it over the document,
  and the extension's side panel is filled with it. Provider settings are a
  page of the chat. The extension keeps its options page as well.
- `ProviderSettings` takes its labels from the label catalog. Outside a
  `Chat` they are Chinese as before, until a `TextContext` says otherwise.
- `@pi-web-harness/ui-react` has `react-dom` as a peer dependency.
- `HarnessEvent` includes `{ kind: "providers.changed" }`, which has neither a
  `sessionId` nor a `taskId`. Code that tells events apart by those two fields
  has a third case to handle.
- The protocol is at version 2. Every command carries `v: 2`, and a command of
  another version fails with `UNSUPPORTED_VERSION`. Version 1 was never
  published, so nothing keeps it working.
- A `Message` has `id`, `parts`, `createdAt` and optional `runId`, `model` and
  `usage` in place of `text`. A part is text, thinking, a tool call with its
  arguments and state, or a tool result.
- A session reports changes as small events instead of whole snapshots:
  `message.added`, `message.delta`, `message.updated`, `run.updated`,
  `session.updated` and `session.deleted`. `client.sessions.subscribe` applies
  them and calls its listener with `{ session, event }` instead of
  `{ snapshot }`.
- `ClientTransport.subscribe` delivers a `HarnessEvent`, which is a session
  event or the progress of a task.
- `Session` gains `title`, `createdAt` and `updatedAt`. `Run` gains `startedAt`,
  `endedAt`, `model` and `usage`, and its `error` is `{ code, message }` instead
  of a string. Tool calls gain the state `pending`.
- `session.list` returns `{ sessions, nextCursor }` with summaries that have no
  messages, newest first, and takes `limit` and `cursor`.
- The model history grows with every finished message. A run that fails or is
  cancelled keeps the turns it completed, and the next run sends them. A tool
  call left without a result is closed with one that says so.
- A streamed reply is written when it is complete and once a second on the way,
  not on every piece of text.
- `Store` changes for sessions: `get` and `update` give way to `read` and
  `write`, which are transactions over a session's records, and to `findRun`.
  `list` is paged. A custom store must be rewritten.
- The IndexedDB database is at version 3, with one record per session, message,
  history entry, run and admission record. A v0.1 or v0.2 database is converted
  when it is opened. A build from before this change cannot open the converted
  database.
- The `BroadcastChannel` between tabs is named `pi-web/v2/<databaseName>`. A tab
  left open on an older build no longer exchanges events with newer tabs.
  Reload it.
- Admission records are forgotten after seven days.
- `useSession` returns `{ session, deleted, error }`.
- A host takes either `models` or `model` with `streamFn`. Both are optional in
  the type, and a host given neither or both throws `INVALID_OPTIONS`.
- `Store` gains `name`, `providers`, `credentials` and `settings`. A custom
  store must add them.
- The extension example's service worker carries the OpenAI-compatible API and
  is larger for it.
- Example apps moved from `apps/` to `examples/web` and `examples/extension`,
  and are now named `@pi-web-harness/example-web` and `@pi-web-harness/example-extension`.
- Browser smoke tests moved from `scripts/` to `e2e/`. The test now finds an
  installed Chromium, Chrome or Edge on Linux, macOS and Windows when
  `CHROMIUM_PATH` is not set.
- Package sources are split into one module per concern behind an unchanged
  public API.
- Shared dependency versions moved to the pnpm catalog.
- The web example opens on a tool site, Pi 工具箱: seven tools that run in the
  page, in Chinese or English, light or dark, with the whole chat docked beside
  them as an assistant. It reads the tool on screen without asking and asks,
  in the site's words, before it changes anything, and the page can undo what
  it changed. The React page with a document and a floating chat moved from
  `/` to `/react.html`. It and the other five pages are listed as integration
  examples at `/#/examples`.

### Added

- `HostInfo.providerKinds`: the kinds of endpoint a user may add at a host. A
  provider registry lists them as `providerKinds`, the kind of each entry of
  its `kinds` in order, then `"builtin"` when `builtins` has one, and `hello`
  reports them. A host with a fixed model or a resolver that is no registry,
  and a host from before this field, leave it out. The protocol version stays
  2.
- `RuntimeHost.connect()` in `@pi-web-harness/runtime-host` returns a
  `HostConnection`: the host as one client behind a channel sees it. A tool
  invocation reaches only the connection that provides the tool, a task's
  progress only the connection that waits for it, and every other event every
  connection. Tools of a provider that another connection provides are
  refused with `FORBIDDEN`. `close()` withdraws its tools, cancels the tasks
  it waits for and stops its events. Its runs go on.
- `serveWire` and `connectWire` in `@pi-web-harness/protocol`, with `WireMessage`,
  `WireServer` and `WireTransport`: both ends of the message wire the adapters
  use, for a host behind anything else that carries messages, such as a
  WebSocket or an iframe. `docs/architecture.md` has a sample. The messages
  are those of protocol 2, so builds of different releases still talk.
- `ClientTransport.onReconnect?(listener)`. After a reconnect, a client over a
  transport that has it loads each session it follows again, hands it to that
  session's listeners and to those of `client.subscribe` as a `snapshot`
  event, and announces the tools it provides again. It sends no other command
  again: a request in flight at the loss rejects with `DISCONNECTED`. A
  `snapshot` event is made by the client and never sent by a host.
- `HostEnvironment`, `ModelResolver.attach` and `RuntimeOptions.canReach` in
  `@pi-web-harness/runtime-host`: a host hands its resolver its store and its reach
  check once, when it is created.
- The types `WebHarness`, `SharedWorkerHost` and `ExtensionHost`, and in
  `@pi-web-harness/ui-react` and `@pi-web-harness/chat` the types `Labels` and `LabelKey`.

- A task can be retried. With `retries` in what `prepare` returns, a result
  that is refused is not the end: the host asks the model again, in the same
  conversation, and tells it what was wrong. A submission the result tool
  refused tells the model itself. Otherwise a user message does, written by
  `retryPrompt(reason)` when the task gives one, for example in the user's
  language. Each retry may make as many requests as the first attempt. The
  result's `requests` and `usage` count every attempt.
- `parse` in what `prepare` returns reads a reply that is not JSON, such as
  one tag per line, and throws to refuse it. With an `outputSchema` as well,
  what it returns is checked against the schema.
- `outputMode` in what `prepare` returns, for one invocation in place of the
  definition's.
- `styles` on `Chat`, `ChatView`, `mountChat` and the `pi-web-chat` element:
  the application's own CSS, such as Tailwind's, for what `slots` and
  `renderers` draw. Each piece of that content is drawn in a shadow root of
  its own that holds these sheets, so they style it and not the chat, and the
  chat's rules do not reach it. `::part()` from the page no longer reaches
  into it. Without `styles` nothing changes.
- `@pi-web-harness/chat` exports the `ChatStyles` and `ChatTokens` types.
- The live test retries a task in the host with the task's own check.
- Two more endpoint kinds. `openAIResponses`, from
  `@pi-web-harness/model-pi-ai/openai-responses`, speaks OpenAI's Responses API: a
  reasoning model's reasoning comes back sealed and goes with the next step of
  a run, which Chat Completions drops, and models offered only there can be
  used. `azureOpenAI`, from `@pi-web-harness/model-pi-ai/azure-openai`, speaks the
  Responses API of an Azure OpenAI resource: the base URL is the resource's
  endpoint, the key goes in the `api-key` header, and a model id is a
  deployment name, which the user enters because Azure does not list
  deployments. Neither stores the conversation with the provider. Without a
  thinking level neither sends a reasoning field, as with the compatible kinds.
  The settings name both kinds, and say for Azure that the models are
  deployments. A host offers them by passing them in `kinds`, and the chat
  offers what the host does. The web example offers all four kinds. `pnpm test:live`
  takes them as `AI_KIND`.
- Design tokens for the chat. The `tokens` option of `Chat`, `ChatView` and
  `mountChat`, typed as `ChatTokens`, sets colours, type, radius, spacing and
  sizes from code, and `tokenStyle` turns tokens into custom properties for an
  element of the application's own. Each token is also a `--pi-*` custom
  property, as before. New ones: `colorHover`, `colorAccentSoft`,
  `colorOnUser`, `colorAssistant` (`transparent` draws the assistant's
  messages without a bubble), `colorDangerSoft`, `lineHeight`, `radiusSmall`,
  `radiusLarge`, `space` (the unit of every gap and padding), `shadow`,
  `sidebarWidth`, `windowWidth` and `windowHeight`. Colours that are mixed
  from others follow them, so one accent recolours the user's messages, the
  selected session and the focus glow.
- A host tool knows which session and run called it: its `execute` gets a
  fifth argument, `{ sessionId, runId, data }`. `data` holds the application's
  own JSON values for the session under keys it chooses, such as the filters
  of a search and what it already showed, with `get(key)` and `set(key,
  value)`. It is kept on the session record, in the same store, up to 64 KiB of
  JSON, and deleted with the session. Only the tools of a running run can
  change it. Clients never see it: it is not in the protocol. A tool that a
  task calls gets no context. `runtime-host` exports `ToolContext`,
  `SessionData` and `RunInfo`, and `SessionRecord` has an optional `data`.
- A tool can hand clients a structured value: with `shareDetails: true` on a
  `HostTool`, the `details` of its results reach clients as `details` on the
  `tool-result` part, as JSON, up to 16 384 characters, next to the text the
  model read. It is untrusted. React renderers get it as `result.details`, and
  so do `mountChat`'s DOM renderers. The chat app does not draw it.
- A host tool's `label` reaches clients as `label` on the `tool-call` part,
  when it is not the tool's name, cut at 200 characters. The transcript's tool
  card shows it, with the name as its title.
- `RuntimeOptions.systemPrompt` may be a function of the run: it gets the
  session, the run id and the session's data when a run starts, and may be
  async. When it throws, `run.start` fails and nothing is recorded.
- `RuntimeOptions.temperature`, sent with every model request of a run.
- `RuntimeOptions.maxTurns`, the most model requests one run may make. A run
  that reaches it while the model would be asked again ends as `failed`, with
  the new run error code `TURN_LIMIT`. Off by default. Both catalogs have the
  label `error.TURN_LIMIT`.
- What an endpoint's model list says about a model is read: its context
  window, its output limit, whether it reads images and whether it reasons.
  The registry reads the fields that OpenRouter, Anthropic, Groq, Mistral,
  vLLM and gateways with LiteLLM's field names use;
  [`docs/compatibility.md`](./docs/compatibility.md#what-a-model-list-says)
  has the table and which fields stay unknown. So a model picked from such a
  list takes images and can be asked to reason without editing its profile.
  What the profile sets still wins, field by field, and a model the list says
  nothing about keeps the defaults. A list stored by an earlier version holds
  only the limits until the models are listed again.
- The provider settings can mark a model as one that reads images or that
  reasons, and set its output limit, for a model the user typed or one the
  endpoint lists. A listed model the user describes joins the provider's
  profile. Six new labels in both catalogs: `providers.details`,
  `providers.detailsModel`, `providers.images`, `providers.reasoning`,
  `providers.maxTokens` and `providers.detailsHint`.
- Slots for an application's own content in the chat, so that it can keep
  features of its own assistant. `slots.emptyState` replaces the note of an
  empty conversation, `slots.afterAnswer` draws below each answer once its run
  has ended, and `slots.headerActions` sits in the header before the chat's own
  buttons. They take data, never markup: the header and the empty
  conversation get `{ sessionId, status, waiting, send }`, and the slot below
  an answer gets the answer, the messages of its turn with the tool results,
  whether it is the latest, and `send`. An answer's slot is drawn again only
  when those changed. `suggestions` adds buttons to an empty conversation,
  each of which sends its `text`, or its label, as the user's message, or calls
  its `onSelect`. In React each slot is a component, given to `Chat`. With
  `mountChat` and `<pi-web-chat>` it is a function that fills an element, like
  a renderer, and a control in it keeps the focus when it is drawn again.
  `@pi-web-harness/ui-react` exports `ChatSlots`, `SlotProps`, `AnswerSlotProps`,
  `ChatSuggestion` and `ChatState`, and `@pi-web-harness/chat` exports `DomSlots`.
  The slots and suggestions add 1.0 kB gzipped to the chat's first load, now
  91.3 kB of the 92 kB budget, which stays where it was.
- What the chat is doing, for a launcher of the application's own.
  `onStateChange` is called with `{ sessionId, status, waiting }`, and
  `<pi-web-chat>` sends the same as the `pi-state-change` event. The corner
  button of the floating layout is also the part `launcher-busy` while a run is
  going and `launcher-waiting` while a tool waits for the user's answer, and
  `features.launcher: false` leaves it out.
- The web example uses the slots. The embed page shows a note and two
  suggestions in an empty conversation, how much of the document each answer
  read, and a header button that asks for a summary. The tool site suggests
  questions, names the tools each answer used with links to them, and has a
  button in the chat's header that closes the panel. The browser checks click
  the suggestions, read the slots, check that an earlier answer's slot is not
  drawn again, that a header button keeps the focus, and the element's state
  events.
- Screenshots in `README.md` and `README.zh-CN.md`, in each one's language,
  and `pnpm screenshots`, which retakes them from the built web example with
  the offline demo model, at a fixed size, clock and time zone, as WebP.
  `@pi-web-harness/ui-react`'s README shows the chat on its own: an empty
  conversation, an answer, the question before a tool, the dark theme, the
  chat restyled with custom properties, and the settings.
- Browser checks of the example tool site: the tools the page provides, the
  question before each change, a no that changes nothing, the undo, a reload,
  the settings, theme and language, the keyboard, axe on the whole page in
  both themes, and the site under a policy with no exception. Unit tests of
  its tools run with the packages' tests.
- A model can be asked to reason: `thinkingLevel`, one of pi's levels from
  `"off"` to `"max"`. `RuntimeOptions.thinkingLevel` is the default for runs,
  `thinkingLevel` on `run.start` and `run.resume` (and on `client.runs.start`
  and `resume`) sets it for one run, and `TaskRequest.thinkingLevel` for one
  task, which does not take the host's. Off by default: with no level, or
  `"off"`, the request is what it was. A model whose info says
  `reasoning: false` is asked for none, and that is no error. An
  OpenAI-compatible endpoint is sent `reasoning_effort`, and an
  Anthropic-compatible one a `thinking` budget. Section 8.5 of
  `docs/architecture.md` has the table for each kind. `hello` lists the
  capability `thinking`, and the protocol exports `ThinkingLevel` and
  `isThinkingLevel`.
- `features.thinking` for `Chat` and `mountChat`, off by default: a choice next
  to the model of the host's default, off, low, medium or high, shown for a
  model that reasons. `useChat`'s `send` and `resume` take a `thinkingLevel`,
  `Composer` takes `thinking` and `onThinking`, and both catalogs have six new
  labels.
- A readable approval prompt. The host can say what a call does, what it acts
  on and what happens when it is allowed: `HostTool.approval` for one tool and
  `RuntimeOptions.approvalPrompt` for every tool, including those of MCP
  servers and those a client provides. Either is an `ApprovalPrompt`, or a
  function of the call that may look things up and may be async. A tool's
  `label` is the title when nothing else is said. `Approval` carries the
  result as `title`, `target` and `description`, all optional, and the chat
  shows them as text, with the tool's name and the arguments one click away.
- `destructive: true` on a prompt makes the yes look like it.
- `remember: false` on a prompt leaves out "allow in this chat" for that call.
  The host enforces it: it takes `remember: "session"` as a yes to that call
  alone, and asks about such a call even when the tool was allowed for the
  session before.
- `approvalTimeoutMs`: the host answers no when nobody answers in time, and the
  model reads that nobody did. Off by default. `Approval.expiresAt` says when,
  and the chat shows it.
- `renderers.approval` for `Chat` and `mountChat`: the application draws the
  question with its own card. It gets `armed` and `decide`, and an answer given
  in the first 400 milliseconds is ignored, as on the default card.
  `ApprovalProps` is exported from `@pi-web-harness/ui-react` and `@pi-web-harness/chat`.
- `waiting` on `ToolProps`: true while the call waits for the user's answer to
  its approval prompt, so that a tool card of `renderers.toolCall` or
  `renderers.tools`, in `Chat` and in `mountChat`, can say so instead of that
  it runs.
- A content script can be a client of the extension host, to draw the chat
  inside a web page: `contentClients` on `startExtensionHost`, off by default,
  and `connectContentClient` from `@pi-web-harness/adapter-webextension/content`. It is
  refused the commands in `refuse`, by default `CONTENT_CLIENT_REFUSED`: every
  change to a provider, a key or the default model. It reconnects only while
  its page is visible, and stops once the extension was updated or removed.
  The threat model and `SECURITY.md` say what a page can observe of it, and
  name an extension page in a frame as the more isolated choice. The extension
  example draws the chat in the page from its context menu or a shortcut, and
  the browser test runs it under a strict Content Security Policy.
- Firefox, for extensions in Manifest V2 and V3 and for the web app.
  `@pi-web-harness/adapter-webextension` and `@pi-web-harness/extension-tools` call `browser`
  where it exists, because Firefox's `chrome` returns no promises in Manifest
  V2, and the host runs in Firefox's event page as in Chrome's service worker.
  The keep-alive holds an event page too: Firefox suspends one after 30 idle
  seconds even with a port open or a response streaming, as measured. The
  extension example builds `dist-firefox-mv2` and `dist-firefox-mv3`, with a
  sidebar for the side panel. `pnpm test:firefox` runs every web check of the
  browser test in a stock Firefox over WebDriver BiDi, and both extension
  builds through the chat inside a page, with a run of a minute that no client
  watches. CI has a Firefox job. The extension guide, the compatibility page
  and the READMEs say what differs and what was run.
- `pnpm test:live`: the harness against a real model named by `AI_ENDPOINT`,
  `AI_MODEL` and `AI_KEY`, with a PASS, FAIL or SKIP line for each of
  connection tests, streaming, approvals, client tools, tasks, cancelling,
  steering, compaction, tracing, errors, images and reasoning levels
  (`AI_REASONING=0` skips those), and the requests and tokens it cost. `--browser` adds a chat and a page tool call in Chrome. It
  skips without the variables, and neither `pnpm check` nor CI runs it.
- `onTrace` on the host: the times, outcomes and token counts of runs, model
  requests, tool calls, summaries and tasks, for the application's own
  tracing. No content, and nothing is sent anywhere by the harness.
- A versioning and compatibility policy for the packages, the protocol and the
  stored data, in `docs/versioning.md`.
- A threat model, with a Content Security Policy and Trusted Types for pages
  that hold keys, in `docs/threat-model.md`. The browser test requires Trusted
  Types on its strict pages.
- Guides for a React application, for plain TypeScript and for an extension, in
  `docs/guides`.
- An API reference generated from the build, in `docs/api`. `pnpm check:api`
  fails when the public API and the reference differ.
- `pnpm check:packages` packs every package, installs the archives into a
  project outside the workspace, type-checks every entry point there and loads
  it in Node.
- A size budget for every package, checked with the bundle check.
- A release pipeline: changesets with one version for all packages, and a
  workflow that publishes only when it is started by hand with `publish` set.
  It has not been run. See `RELEASING.md`.
- A benchmark for long sessions, `e2e/bench-sessions.mjs`.
- What is known about browsers other than Chrome, in `docs/compatibility.md`.
- A license file in every package.
- `?slow=<ms>` in the web example makes its tool slow, to try an interrupted
  tool call.

- The host in a SharedWorker for web applications:
  `startSharedWorkerHost(options)` from `@pi-web-harness/adapter-web/shared-worker` in
  the worker's script, and `connectSharedWorker(worker)` from
  `@pi-web-harness/adapter-web/shared-worker-client` in the page. A run goes on while
  any tab of the application is open.
- Input during a run. `run.start` has `whenBusy`: `"steer"`, the default,
  hands the input to the run before the model's next request, `"follow-up"`
  once the run would end, and `"reject"` fails as before.
- `run.resume` and `client.runs.resume({ sessionId, decisions })`: go on after
  an interrupted run, in a new run that carries `resumes`. A tool call whose
  outcome is unknown needs a decision, `"retry"` or `"fail"`, or the command
  fails with `DECISION_REQUIRED`. The harness never repeats such a call itself.
- Context budgeting and compaction: the `compaction` option of the host, with
  `contextWindow`, `reserveTokens` and `keepRecentTokens`, and the
  `compaction` part that marks the place in the transcript.
- Images with an input: `images` on `run.start`, the `image` part,
  `attachment.get` and `client.attachments.get`, the `imageLimits` option, and
  the errors `MODEL_INPUT_UNSUPPORTED`, `ATTACHMENT_TOO_LARGE` and
  `ATTACHMENT_NOT_FOUND`.
- `onBusy` on the host, which says when work starts and when none is left.
- `toolProviders` on `run.start` and `run.resume`, filled in by the SDK.
- In the chat: the composer stays open during a run on a host that takes
  input then, images can be chosen or pasted, an interrupted run can be
  continued, and a summarized conversation shows where. `ResumeRun`,
  `readImage` and `DraftImage` are exported, and `Chat` has
  `features.attachments`.
- The capabilities `steering`, `resume`, `compaction` and `images` in `hello`.
- The web example has `/shared.html`, and `?context=<tokens>` to see a
  conversation being summarized. `e2e/lifetime.mjs` measures how long a run in
  the extension's service worker survives a closed side panel.

- Tool policy and approvals. A tool can say `policy: "auto"`, `"ask"` or
  `"deny"`, and the host's `toolPolicy(call)` decides call by call before
  that. For `"ask"` the run waits: it carries `approvals`, and
  `client.approvals.resolve(id, "allow" | "deny", { remember: "session" })`
  answers. A no reaches the model as a tool error and the run goes on. A
  cancel answers no.
- `Approvals` in `@pi-web-harness/ui-react`, shown by `Chat` above the composer, and
  `approvals` and `decide` from `useChat`. Its buttons work a moment after it
  appears, and it does not take the focus.
- Tools a client provides: `client.tools.provide([...])` lends the host tools
  that run in the client, for as long as it is connected. The host asks the
  user before it runs one unless the policy says otherwise, passes an abort on,
  and fails a call when the client leaves or does not answer in time
  (`providedToolTimeoutMs`, 60 seconds).
- Content scripts as tool providers in `@pi-web-harness/adapter-webextension`:
  `contentTools` on the host, and `provideContentTools` from the new
  `/content` entry. The script connects when a run starts, for the tab in
  front, and its port is refused every command but tool provision. With
  `contentTools: { inject }` the adapter puts the script into the tab itself,
  which works with `activeTab`.
- `@pi-web-harness/extension-tools`: `readPageText` and `readSelection` for a content
  script, `captureVisibleTab`, `listTabs` and `activateTab` for the
  background, each with the permissions it needs.
- `@pi-web-harness/mcp`: `createMcpTools` turns MCP servers that are reachable over
  HTTP into tools, with a client of its own on `fetch`.
- `toolSources` on the host: tools that are found at run time, asked for when
  a run starts and waited for a bounded time (`toolSourceTimeoutMs`).
- `toolResultLimit`: the text one tool result may add to the conversation,
  40 000 characters unless set. What is over is cut, with a line that says so.
- Protocol: `Run.approvals`, the commands `approval.resolve`, `tools.provide`
  and `tools.result`, the events `tool.invoke` and `tool.cancel`, the error
  codes `APPROVAL_NOT_FOUND`, `INVALID_TOOL` and `FORBIDDEN`, and the
  capabilities `approvals` and `provided-tools` in `hello`.
- Examples: `tools.html` in the web example, with a tool that asks, a tool the
  page provides and an optional MCP server.

- Generated interface through [A2UI](https://a2ui.org), opt-in at both ends.
  `createA2uiFormat()` of the new `@pi-web-harness/a2ui/host` goes into the host's
  `responseFormats`: the model learns to write interface blocks, and the host
  checks each block against the catalogs before any client sees it. A block
  that is not valid is dropped and the model is told why, at most twice a run.
  `createA2uiRenderer()` of `@pi-web-harness/a2ui/react` goes to `Chat` as `a2ui` and
  draws the surfaces in the transcript. `@pi-web-harness/chat/a2ui` is the same
  renderer for `mountChat` and the element. What the user presses on a surface
  is the input of the next run. Media loads only from origins the application
  allows, and a link is shown for the user to open, never opened. With neither
  end turned on, no A2UI code is in a bundle and the request to the model is
  unchanged.
- `responseFormats` in the host options, with `ResponseFormat` and
  `ResponseFormatRun`: a general seam for answers that are more than text. The
  host does not import A2UI.
- Protocol: the part `{ type: "a2ui", messages }`, `a2ui` capabilities on
  `run.start`, a structured `run.start` input `{ kind: "a2ui.action", message }`
  (types `RunInput`, `StructuredInput`, `A2uiCapabilities`), `a2ui` in the
  answer to `hello`, and the error code `INVALID_INPUT`.
- `useChat` takes the client's A2UI capabilities and sends structured input.
  `Transcript` takes `a2ui`, `interactive` and `onAction`. `@pi-web-harness/ui-react`
  exports `Markdown`, `imageSource`, `safeLink` and the `A2uiRenderer` types.
- `createDemoModel({ reply })` lets an application give the offline demo model
  an answer of its own.
- `examples/web/a2ui.html`, and `pnpm --filter @pi-web-harness/example-extension
  build:a2ui` for the extension with generated interface in `dist-a2ui`.
- The status element of the chat carries the id of the run in `data-run`.
- A chat app to embed. `Chat` in `@pi-web-harness/ui-react` is a complete conversation
  window: a list of sessions with search, rename and delete, a transcript with
  streaming Markdown, code blocks, thinking, tool calls and usage, a composer
  with a model picker, and provider settings. It has an inline and a floating
  layout, light and dark themes, and labels in English and Simplified Chinese
  that an application can replace.
- `@pi-web-harness/chat`, a new package for applications that are not written in React:
  `mountChat(element, options)` and the `<pi-web-chat>` custom element. It
  carries its own React.
- The chat renders into a shadow root. Page styles do not change it and it adds
  none to the page. Colours, type and radius are set through `--pi-*` custom
  properties, and `::part()` reaches the launcher, window, header, sidebar,
  transcript and composer.
- A registry of part renderers: an application draws text, thinking, every tool
  call, or the calls of one tool by name. A renderer is a React component, or
  with `mountChat` a function that fills an element.
- Model output is drawn as text and never as markup. Markdown is parsed into a
  tree, raw HTML stays text, links are limited to `http`, `https` and `mailto`
  and open in a new tab, and a remote image loads only from an origin in
  `media.allowedOrigins`.
- The hooks `useSessions`, `useChat` and `useHostInfo`, and the parts
  `Transcript`, `Composer` and `SessionList`.
- The event `providers.changed`. The host sends it when a provider, a key or
  the default model changes. The web adapter passes it to other tabs and the
  extension worker to every page, so settings and model pickers update at once.
- `client.subscribe(listener)`, which delivers every event of the host.
- Two more pages in the web example, `embed.html` and `element.html`, that
  embed the chat without a framework.
- Browser tests for the chat app: style isolation in both directions, a strict
  Content Security Policy, use with the keyboard alone, an accessibility check
  by axe-core in both themes, and a transcript that follows output.
- `pnpm check:bundle`, run in CI: a size budget for the first load of
  `@pi-web-harness/chat`, and a check that the React example has one copy of React.
- `session.rename` and `session.delete`, as `client.sessions.rename` and
  `client.sessions.delete`. A session is named after its first input until it
  is renamed.
- `hello`, as `client.hello()`: the protocol versions and capabilities of a
  host.
- Token usage on each assistant message and summed on its run.
- `applyEvent(session, event)` in the client package, the reducer behind
  `sessions.subscribe`. A client that misses an event loads the session again
  by itself.
- Progress for tasks. `client.tasks.run(task, input, { onProgress })` reports
  the reply as it is written and the tools as they run.
- `storage.usage` and `storage.persist`, as `client.storage`. A write the
  browser refuses for lack of space fails with `STORAGE_QUOTA`, and a run in
  which that happens ends `failed` with that code.
- The `ErrorCode` type, which lists every code a `HarnessError` can carry.
- `SessionPanel` shows thinking, tool calls with their arguments and state,
  tool results and token usage, lists sessions by title, and can rename and
  delete them.
- Direct model access. `createProviderRegistry` lets users add
  OpenAI-compatible and Anthropic-compatible endpoints at run time, with
  built-in pi-ai providers as an option. Pass it to a host as `models`. The
  protocol gains `provider.list`, `provider.put`, `provider.delete`,
  `provider.test`, `credential.set`, `credential.clear`, `model.list`,
  `model.default` and `model.setDefault`, and the client gains `providers` and
  `models`.
- A credential vault. Keys are encrypted at rest under a non-extractable key,
  written under a Web Lock, and returned by no command. A passphrase mode
  derives the key instead of storing it.
- `provider.test`, a connection test that names the reason for a failure:
  missing extension permission, CORS, Content Security Policy, unreachable,
  rejected key, unknown model, rate limit or a wrong API.
- `run.start` takes an optional `model`, and a session records the model of its
  last run. A task's `prepare` may return a reference to one of the user's
  models.
- `requestEndpointPermission` and `hasEndpointPermission` for extensions, which
  ask for and check host access to one endpoint.
- `useProviders`, `useModels`, a `ProviderSettings` component and a model picker
  in `SessionPanel`. Both examples use them, and the extension example has an
  options page.
- Ordered schema migrations in the IndexedDB store. A v0.1 database opens with
  its data intact.
- An endpoint compatibility page.
- Tasks: single-purpose model calls with a fixed prompt, typed input and a
  result checked against a JSON Schema, in one model request or a tool loop.
  Define them with `defineTask`, register them through the `tasks` host option,
  and call them with `client.tasks.run`, `bind` and `list`. The protocol gains
  `task.list`, `task.run` and `task.cancel`.
- `startExtensionHost` returns a `client` for code that runs in the service
  worker itself.
- MIT license.
- Biome for formatting and linting, with `pnpm lint`, `pnpm format` and
  `pnpm check`.
- A CI workflow for lint, typecheck, unit tests, build and the web smoke test.
- Architecture and roadmap documents, a contributing guide, a security policy,
  and a README for every package and example.
- An English README, with the Chinese version kept as `README.zh-CN.md`.
- Chinese translations of the architecture and roadmap documents.
- A target design for an embeddable chat app and opt-in A2UI support, in the
  architecture and roadmap documents. Later roadmap milestones are renumbered.

## 0.1.0 - 2026-12-10

### Added

- Runtime host built on pi-agent-core, with idempotent run admission, one owner
  per run through Web Locks, cancellation and recovery of interrupted runs.
- Web adapter with cross-tab events and cancel routing over `BroadcastChannel`.
- Manifest V3 extension adapter with a service worker host and a reconnecting
  page client.
- IndexedDB and in-memory stores for sessions and explicit long-term memory.
- pi-ai model binding and an offline demo model.
- React `useSession` hook and `SessionPanel` component.
- Web and extension example apps, unit tests and a browser smoke test.
