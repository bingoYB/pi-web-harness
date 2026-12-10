# Changelog

Notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions will follow
[Semantic Versioning](https://semver.org/) once packages are published. Until
then, anything may change between minor versions.

## Unreleased

### Changed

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
  and are now named `@pi-web/example-web` and `@pi-web/example-extension`.
- Browser smoke tests moved from `scripts/` to `e2e/`. The test now finds an
  installed Chromium, Chrome or Edge on Linux, macOS and Windows when
  `CHROMIUM_PATH` is not set.
- Package sources are split into one module per concern behind an unchanged
  public API.
- Shared dependency versions moved to the pnpm catalog.

### Added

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
