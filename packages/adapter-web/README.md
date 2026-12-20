# @pi-web-harness/adapter-web

Runs the harness inside a web page.

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";

const harness = createWebHarness({
  model,
  streamFn,
  tools,
  tasks,
  databaseName: "my-app-agent",
});

harness.client; // sessions, runs, tasks, providers, models, memory
await harness.dispose();
```

To let users add their own providers, pass a provider registry as `models`
instead of `model` and `streamFn`. It keeps its data in the same database as
the sessions:

```ts
const harness = createWebHarness({
  databaseName: "my-app-agent",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

`createWebHarness` builds a runtime host in the page over an IndexedDB store,
and returns at once. Pass a `store` to use one you created; `databaseName` then
defaults to its name.
Tabs that use the same `databaseName` coordinate with each other:

- Each tab sees the runs of the others through `BroadcastChannel`.
- A run is owned by the tab that started it. Cancelling from another tab is
  routed to the owner.
- If the owning tab closes, the run is reported as `interrupted`.

It needs a secure context with Web Locks, and throws `WEB_LOCKS_REQUIRED`
otherwise. Options the host refuses throw `INVALID_OPTIONS`.

## The host in a SharedWorker

A run of `createWebHarness` belongs to its tab and ends with it. To let a run
go on while any tab of the application is open, run the host in a SharedWorker.
There is then one host for every tab, and a page holds only a client.

The worker's script:

```ts
import { startSharedWorkerHost } from "@pi-web-harness/adapter-web/shared-worker";

startSharedWorkerHost({
  databaseName: "my-app-agent",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

The page:

```ts
import { connectSharedWorker } from "@pi-web-harness/adapter-web/shared-worker-client";

const client = connectSharedWorker(
  new SharedWorker(new URL("./agent-worker.ts", import.meta.url), {
    type: "module",
  }),
);
client.disconnect(); // runs go on in the worker
```

The client is the same SDK as everywhere else. The page creates the worker
itself, so that the bundler sees the worker's script, and the page's bundle
carries no agent runtime. Each page's port has a connection of its own to the
host (`host.connect()`), over the protocol's wire.

- **Tools.** A worker has no page. A tool that needs one is provided by a page,
  with `client.tools.provide`. Every tab can provide a tool of the same name: a
  run uses the tool of the tab that started it.
- **A closed tab.** A port does not say when its page is gone, so each page
  holds a Web Lock that the worker waits for. When the lock is released the
  worker closes that page's connection, which withdraws its tools and cancels
  its tasks. Its runs go on.
  Without Web Locks a vanished page's tools stay until a call to one times out.
- **What only a page can do.** `client.storage.persist()` asks the browser from
  the page, because a worker cannot.
- **Fallback.** Where `SharedWorker` does not exist, as in Chrome for Android,
  use `createWebHarness` in the page with the same options. The
  [web example](../../examples/web/src/shared.tsx) does that.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
