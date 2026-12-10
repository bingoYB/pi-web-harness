# @pi-web/adapter-web

Runs the harness inside a web page.

```ts
import { createWebHarness } from "@pi-web/adapter-web";

const harness = await createWebHarness({
  model,
  streamFn,
  tools,
  tasks,
  databaseName: "my-app-agent",
});

harness.client; // sessions, runs, tasks, providers, models, memory
await harness.dispose();
```

To let users add their own providers, pass a `store` and a provider registry as
`models` instead of `model` and `streamFn`:

```ts
const store = createIndexedDBStore("my-app-agent");
const harness = await createWebHarness({
  store,
  models: createProviderRegistry({ store, kinds: [openAICompatible] }),
});
```

`databaseName` defaults to the name of `store` when one is passed.

`createWebHarness` builds a runtime host in the page over an IndexedDB store.
Tabs that use the same `databaseName` coordinate with each other:

- Each tab sees the runs of the others through `BroadcastChannel`.
- A run is owned by the tab that started it. Cancelling from another tab is
  routed to the owner.
- If the owning tab closes, the run is reported as `interrupted`.

It needs a secure context with Web Locks, and throws `WEB_LOCKS_REQUIRED`
otherwise.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
