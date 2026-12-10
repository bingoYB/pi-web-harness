# Changelog

Notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions will follow
[Semantic Versioning](https://semver.org/) once packages are published. Until
then, anything may change between minor versions.

## Unreleased

### Changed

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
