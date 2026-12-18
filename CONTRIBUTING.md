# Contributing

## Setup

You need Node.js 22.19 or newer and pnpm 11. The repository pins the pnpm version
in `package.json`, so Corepack will pick the right one.

```sh
pnpm install
pnpm check
```

`pnpm check` runs everything CI runs: lint, typecheck, unit tests and build.

## Commands

| Command                | What it does                                                               |
| ---------------------- | -------------------------------------------------------------------------- |
| `pnpm dev:web`         | Run the web example, the tool site and its integration pages, hot reloaded |
| `pnpm build:extension` | Build the extension example into `examples/extension/dist`                 |
| `pnpm screenshots`     | Retake the README pictures in `docs/images` from the build                 |
| `pnpm lint`            | Check formatting and lint rules with Biome                                 |
| `pnpm format`          | Apply formatting and safe fixes                                            |
| `pnpm typecheck`       | Type-check the whole workspace                                             |
| `pnpm test`            | Run unit tests once                                                        |
| `pnpm test:watch`      | Run unit tests in watch mode                                               |
| `pnpm build`           | Build every package and example                                            |
| `pnpm test:browser`    | Run the browser smoke test against the built examples                      |
| `pnpm test:firefox`    | Run the web checks and the extension's Firefox builds in Firefox           |
| `pnpm test:live`       | Run the harness against a real model that you name. Costs tokens           |
| `pnpm check`           | Lint, type-check, test, build, and check the bundles and the API reference |
| `pnpm check:packages`  | Pack every package and use the archives outside the workspace              |
| `pnpm docs:api`        | Write `docs/api` again from the build                                      |
| `pnpm changeset`       | Describe a change for the next release                                     |
| `pnpm clean`           | Remove every `dist` directory                                              |

The browser smoke test needs `pnpm build` first and an installed Chromium,
Chrome or Edge. Set `CHROMIUM_PATH` to choose the executable. Pass `--web-only`
to skip the extension case, which needs a browser that can load an unpacked
extension over the DevTools protocol.

The Firefox test needs `pnpm build` first and an installed Firefox. Set
`FIREFOX_PATH` to choose the executable. Playwright drives it over WebDriver
BiDi, which cannot open an extension's own pages, so the extension is checked
through the chat inside a page. `e2e/firefox-driver.mjs` says what the test
does differently from the Chrome one, and why.

### Against a real model

Every other test uses the offline demo model or a mock endpoint.
`pnpm test:live` runs the host in Node against a model you name, with the
built packages (`pnpm build:packages` first) and IndexedDB from
fake-indexeddb. It checks connection tests, streaming, tool approvals,
client tools, tasks, cancelling, steering, compaction, tracing, errors,
images, reasoning levels, and what the endpoint's model list says the model
reads and whether it reasons, and prints one PASS, FAIL or SKIP line for each.
It reads:

| Variable       | What it is                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `AI_ENDPOINT`  | The base URL: up to `/v1` for an OpenAI endpoint of either API, the host for an Anthropic one, the resource's endpoint for Azure |
| `AI_MODEL`     | The model id the endpoint knows. For Azure, a deployment name.                                                                   |
| `AI_KEY`       | The API key. Leave it unset for an endpoint that needs none                                                                      |
| `AI_KIND`      | `openai-compatible` (default), `anthropic-compatible`, `openai-responses` or `azure-openai`                                      |
| `AI_IMAGES`    | `0` skips the image checks, for a model that reads only text                                                                     |
| `AI_REASONING` | `0` skips the reasoning checks, for a model that does not reason                                                                 |

Without `AI_ENDPOINT` and `AI_MODEL` it prints that it skipped and exits 0.
It costs tokens: about 37 short model requests, and it prints how many it made
and how many tokens the provider reported. That is why neither `pnpm check`
nor CI runs it, and CI has no key to run it with. The key goes to the harness
through `credential.set` only, and the script prints `***` wherever the key's
value would appear. `pnpm test:live --browser` also runs one chat and one
allowed page tool call in the web example's tools page, in Chrome with a
temporary profile, which shows whether the endpoint allows CORS.

## Layout

```text
packages/<name>/src/index.ts   Public API. Re-exports only.
packages/<name>/src/*.ts       Implementation, one concern per file.
packages/<name>/src/*.test.ts  Unit tests, next to what they test.
examples/<name>/               A runnable app that uses the packages as a consumer would.
e2e/                           Browser tests for the built examples, and the live model test.
docs/                          Architecture and roadmap.
```

## Rules that keep the design intact

Read [docs/architecture.md](./docs/architecture.md) before changing a package
boundary. In short:

- `protocol` depends on nothing.
- `client` and `ui-react` never import `runtime-host` or `persistence`.
- Only `runtime-host` imports `pi-agent-core`. Only `model-pi-ai` imports `pi-ai`.
- Adapters assemble. Agent logic belongs in `runtime-host`.
- Anything that crosses the client and host boundary is validated on arrival.

A change to the protocol, to the storage schema or to run ownership needs a test
that would fail without it, and an update to the architecture document.

## Code style

Biome formats and lints. Run `pnpm format` before committing.

- Code, comments and documentation are in English.
- Use `.js` extensions in relative imports, so the emitted ESM resolves anywhere.
- Import workspace packages by name, in tests too.
- A comment explains why. The code already says what.

## Dependencies

Shared versions live in the `catalog` section of `pnpm-workspace.yaml`. The pi
packages are pinned to an exact version there. Upgrading them is its own change.

A version must have been public for a day before it can be installed
(`minimumReleaseAge` in the same file). If an install is refused for that
reason, use the release before it. Do not add an exception.

## Pull requests

Keep a pull request to one concern. Say what changed and why, and how you
checked it. If behaviour, a public API or the protocol changed, update the docs
and add a line to [CHANGELOG.md](./CHANGELOG.md) in the same pull request.

A change to what a package exports shows up in [docs/api](./docs/api): run
`pnpm build:packages && pnpm docs:api` and commit the result, or CI fails.
[docs/versioning.md](./docs/versioning.md) says which changes are breaking. A
change that users of the packages will notice also needs a changeset
(`pnpm changeset`), which becomes the version and the package changelogs at
the next release.
