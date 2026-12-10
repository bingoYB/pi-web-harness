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

| Command                | What it does                                               |
| ---------------------- | ---------------------------------------------------------- |
| `pnpm dev:web`         | Run the web example with hot reload                        |
| `pnpm build:extension` | Build the extension example into `examples/extension/dist` |
| `pnpm lint`            | Check formatting and lint rules with Biome                 |
| `pnpm format`          | Apply formatting and safe fixes                            |
| `pnpm typecheck`       | Type-check the whole workspace                             |
| `pnpm test`            | Run unit tests once                                        |
| `pnpm test:watch`      | Run unit tests in watch mode                               |
| `pnpm build`           | Build every package and example                            |
| `pnpm test:browser`    | Run the browser smoke test against the built examples      |
| `pnpm clean`           | Remove every `dist` directory                              |

The browser smoke test needs `pnpm build` first and an installed Chromium,
Chrome or Edge. Set `CHROMIUM_PATH` to choose the executable. Pass `--web-only`
to skip the extension case, which needs a browser that can load an unpacked
extension over the DevTools protocol.

## Layout

```text
packages/<name>/src/index.ts   Public API. Re-exports only.
packages/<name>/src/*.ts       Implementation, one concern per file.
packages/<name>/src/*.test.ts  Unit tests, next to what they test.
examples/<name>/               A runnable app that uses the packages as a consumer would.
e2e/                           Browser tests for the built examples.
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

## Pull requests

Keep a pull request to one concern. Say what changed and why, and how you
checked it. If behaviour, a public API or the protocol changed, update the docs
and add a line to [CHANGELOG.md](./CHANGELOG.md) in the same pull request.
