# @pi-web-harness/adapter-webextension

Runs the harness in a browser extension: the host in the background, clients
in extension pages and content scripts. The background is Chrome's service
worker, or Firefox's event page in Manifest V2 or V3. See [Firefox](#firefox).

In the background script, at the top level:

```ts
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

const host = startExtensionHost({
  model,
  streamFn,
  tools,
  tasks,
  databaseName: "my-extension-agent",
});

// The worker's own code uses the same SDK, without a port:
chrome.contextMenus.onClicked.addListener(async ({ pageUrl }) => {
  const { output } = await host.client.tasks.run("analyzeBookmark", {
    pageUrl,
  });
});
```

In a side panel, popup or options page:

```ts
import { connectExtensionClient } from "@pi-web-harness/adapter-webextension/client";

const client = connectExtensionClient();
// client.sessions, client.runs, client.tasks, client.providers, client.models, client.memory
client.disconnect();
```

## While the panel is closed

Chrome stops an extension's service worker after 30 seconds without an
extension event, and text arriving from a model is not such an event. Firefox
suspends an idle event page after 30 seconds too. A run that streams with no
page connected would be cut off. So while a run or a task is in progress, and
only then, the host calls an extension API every 20 seconds, which counts as
activity in both browsers. Measured on Chrome 155 with the offline demo model: a
run of 107 seconds with the panel closed was cut off after about 29 seconds
without this, and completed with it
([measurement](../../docs/roadmap.md#v07-host-lifecycle-and-context)). A real
streaming request was not measured. In Firefox 159 an event page with nothing
to do was suspended within 50 seconds, even with a content script's port open
or a response still streaming, and one that made the call every 20 seconds was
not. A run of a minute with no client connected completes in the Firefox
browser test, and was interrupted after about 31 seconds with `keepAlive:
false` ([details](../../docs/compatibility.md#firefox)).

`keepAlive: false` turns it off. `onBusy(busy)` tells your own code when the
host starts to have work and when it has none left.

## Tools from a content script

A page can only be read from a content script. Turn `contentTools` on and the
script may lend the host its tools:

```ts
// background.ts
startExtensionHost({
  // ...
  contentTools: { inject: "content.js" },
});
```

```ts
// content.ts, built as one classic script
import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";

provideContentTools([
  {
    name: "read_page_title",
    description: "Read the title of the page the user is looking at.",
    parameters: { type: "object", properties: {} },
    execute: () => document.title,
  },
]);
```

- The script connects when the background invites it, which happens when a run
  starts, and only in the tab in front. It never wakes the background by
  itself. The tools of other tabs are withdrawn at that moment.
- `inject` names a file of the extension. A tab that does not have the script
  yet gets it when a run starts, if the extension may access the tab. That
  needs the `scripting` permission and works with `activeTab`, so the manifest
  does not have to list every site. With `contentTools: true` the adapter
  injects nothing, and you declare the script under `content_scripts`.
- The script's connection is refused every command but `tools.provide` and
  `tools.result`, and receives no session and no setting. A content script runs
  in a process the page can influence, and this is all it can do with the host.
- The host asks the user before it runs one of these tools, unless your
  `toolPolicy` decides otherwise.

[`@pi-web-harness/extension-tools`](../extension-tools) has tools that read the page.

## The chat inside a web page

A content script can also be a client, to draw the chat in a panel inside the
page. Turn `contentClients` on, then connect from the script:

```ts
// background.ts
startExtensionHost({
  // ...
  contentClients: true,
});
```

```tsx
// page-chat.tsx, a content script
import { connectContentClient } from "@pi-web-harness/adapter-webextension/content";

const client = connectContentClient();
// Draw `Chat` or `mountChat` with it, inside a closed shadow root of your own.
// When the panel closes:
client.disconnect();
```

- It is the client an extension page gets, on a port of its own. The
  background refuses it what `refuse` lists, by default
  `CONTENT_CLIENT_REFUSED`: changing a provider, a key or the default model.
  `contentClients: { refuse: [] }` allows those, and you can add others.
- A dropped connection is opened again only while the page is visible, and
  never once the extension was updated or removed.
- The page can observe the chat in ways it cannot observe a side panel: the
  DOM of an open shadow root, every key through a listener in the capture
  phase, and, with a compromised renderer, everything the client may do. The
  [threat model](../../docs/threat-model.md#the-chat-inside-a-web-page) says
  what, and why an extension page in a frame is the more isolated choice.

## Reaching a model endpoint

The background makes the model request, and needs host permission for the
endpoint. With it the request is not subject to CORS. Declare the schemes in the
manifest, then ask for one host at a time:

```json
{ "optional_host_permissions": ["https://*/*", "http://*/*"] }
```

In Manifest V2 the same patterns go under `optional_permissions`.

```tsx
// An extension page, in the click that saves a provider
import { requestEndpointPermission } from "@pi-web-harness/adapter-webextension/client";

const granted = await requestEndpointPermission("https://llm.example.com/v1");
```

```ts
// The background
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

startExtensionHost({
  databaseName: "my-extension-agent",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

`requestEndpointPermission` asks for the endpoint's scheme and host, on any
port, because Chrome grants host access per host. Browsers allow the request
only from a user gesture, and Firefox only before the handler awaits anything:
make it the first thing the click does. The host hands its provider registry
`hasEndpointPermission` as `canReach`, so a connection test answers
`permission_required` when the grant is missing. Set `canReach` on the host to
decide otherwise.

| Entry point                                       | For                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `@pi-web-harness/adapter-webextension/background` | The background. Pulls in the runtime.                                     |
| `@pi-web-harness/adapter-webextension/client`     | Extension pages. No runtime in the bundle.                                |
| `@pi-web-harness/adapter-webextension/content`    | Content scripts: tools for the host, and a client for interface in a page |

There is no root entry: each context imports the one that is meant for it.

Behaviour worth knowing:

- The host accepts connections only from the extension's own pages. Content
  scripts are refused, unless `contentTools` or `contentClients` is on.
- The client reconnects with backoff when the background restarts. It then
  loads the sessions it follows again and announces its tools again by itself,
  through its transport's `onReconnect`.
- A request in flight when the port drops fails with `DISCONNECTED` and is not
  resent. Retry `runs.start` with the same `requestId` to stay idempotent.
- Each port has a connection of its own (`host.connect()`). When a page
  closes, its connection withdraws the tools it provided and cancels the tasks
  it was waiting for. Its runs go on.

## Firefox

The same entry points work in Firefox, in Manifest V2 and V3.

- The background is an event page, `background.scripts`, with
  `persistent: false` in Manifest V2. Start the host at its top level, as in
  Chrome.
- The adapter calls `browser` where it exists. In Manifest V2, Firefox's
  `chrome` takes callbacks and returns no promise.
- `scripting.executeScript`, which `contentTools.inject` uses, exists in
  Manifest V2 too, from Firefox 102.
- Optional hosts go under `optional_permissions` in Manifest V2, and under
  `optional_host_permissions` in V3, which Firefox reads from 128.
- The harness needs `AbortSignal.any`, in Firefox from 124.

The [extension guide](../../docs/guides/extension.md#8-firefox) has the
manifest and the sidebar, and
[compatibility.md](../../docs/compatibility.md#firefox) what was run.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
