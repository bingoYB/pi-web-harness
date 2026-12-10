# @pi-web/adapter-webextension

Runs the harness in a Manifest V3 extension: the host in the service worker,
clients in extension pages.

In the service worker, at the top level:

```ts
import { startExtensionHost } from "@pi-web/adapter-webextension/background";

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
import { connectExtensionClient } from "@pi-web/adapter-webextension/client";

const client = connectExtensionClient();
// client.sessions, client.runs, client.tasks, client.providers, client.models, client.memory
client.disconnect();
```

## Reaching a model endpoint

The service worker makes the model request, and needs host permission for the
endpoint. With it the request is not subject to CORS. Declare the schemes in the
manifest, then ask for one host at a time:

```json
{ "optional_host_permissions": ["https://*/*", "http://*/*"] }
```

```tsx
// An extension page, in the click that saves a provider
import { requestEndpointPermission } from "@pi-web/adapter-webextension/client";

const granted = await requestEndpointPermission("https://llm.example.com/v1");
```

```ts
// The service worker
import {
  hasEndpointPermission,
  startExtensionHost,
} from "@pi-web/adapter-webextension/background";

startExtensionHost({
  store,
  models: createProviderRegistry({
    store,
    kinds: [openAICompatible],
    canReach: hasEndpointPermission,
  }),
});
```

`requestEndpointPermission` asks for the endpoint's scheme and host, on any
port, because Chrome grants host access per host. Chrome only allows the request
from a user gesture. With `canReach` set, a connection test answers
`permission_required` when the grant is missing.

| Entry point                               | For                                        |
| ----------------------------------------- | ------------------------------------------ |
| `@pi-web/adapter-webextension/background` | The service worker. Pulls in the runtime.  |
| `@pi-web/adapter-webextension/client`     | Extension pages. No runtime in the bundle. |

Behaviour worth knowing:

- The host accepts connections only from the extension's own pages. Content
  scripts are refused.
- The client reconnects with backoff when the worker restarts, then reloads the
  sessions it is subscribed to.
- A request in flight when the port drops fails with `DISCONNECTED` and is not
  resent. Retry `runs.start` with the same `requestId` to stay idempotent.
- When a page closes, the host cancels the tasks that page was waiting for.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
