# Guide: a browser extension

**English** · [简体中文](./extension.zh-CN.md)

An agent in a Manifest V3 extension: the host in the service worker, the chat
in the side panel, the page read by a content script. Checked in Chrome only.

The other guides: [React](./react.md) and [plain TypeScript](./plain-typescript.md).
A complete extension is in [examples/extension](../../examples/extension).

## How the parts fit

| Part           | Runs                                   | May do                                                     |
| -------------- | -------------------------------------- | ---------------------------------------------------------- |
| Host           | In the service worker                  | Everything: the model loop, tools, storage, keys           |
| Client         | In the side panel, popup, options page | Everything the protocol offers                             |
| Content script | In a web page                          | Provide tools, and nothing else. Only if you turn that on. |

The service worker is the right place for the host. Model requests leave from
there, so with host permission they are not subject to CORS, and the keys are
in the extension's origin, where no web page can reach them.

## 1. Install

```bash
pnpm add @pi-web/adapter-webextension @pi-web/model-pi-ai @pi-web/persistence @pi-web/ui-react
```

Add `@pi-web/extension-tools` for ready-made tools that read a page or work
with tabs.

## 2. The manifest

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "116",
  "background": { "service_worker": "background.js" },
  "side_panel": { "default_path": "index.html" },
  "action": { "default_title": "Open the assistant" },
  "permissions": ["sidePanel", "activeTab", "scripting"],
  "optional_host_permissions": ["https://*/*", "http://*/*"]
}
```

- `optional_host_permissions` lets the extension ask for one endpoint's host
  when the user saves a provider. Nothing is granted at install.
- `activeTab` and `scripting` are for reading the page the user is on, after
  they clicked the extension's button. Leave them out if you do not read pages.
- No `content_scripts` entry and no host permission for web pages is needed.

## 3. The service worker

Start the host at the top level of the script, not inside a listener or after
an `await`, so that Chrome can wake the worker with a message for it.

```ts
// background.ts
import {
  hasEndpointPermission,
  startExtensionHost,
} from "@pi-web/adapter-webextension/background";
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";

const store = createIndexedDBStore("my-extension-agent");
startExtensionHost({
  store,
  models: createProviderRegistry({
    store,
    // A service worker cannot load code on demand: every kind listed is in its bundle.
    kinds: [openAICompatible],
    // Tells the connection test apart: no permission, or the endpoint is down.
    canReach: hasEndpointPermission,
  }),
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
```

Build the worker as one file. It cannot import chunks at run time.

## 4. The side panel

```tsx
// panel.tsx
import {
  connectExtensionClient,
  requestEndpointPermission,
} from "@pi-web/adapter-webextension/client";
import { Chat } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(
  <Chat
    client={connectExtensionClient()}
    // The kinds the service worker bundles.
    providerKinds={["openai-compatible"]}
    // Asks for access to the endpoint the user entered, and nothing wider.
    requestAccess={requestEndpointPermission}
  />,
);
```

Give the panel's root element a height (`height: 100vh`), because the chat
fills its parent. Without React, use `mountChat` from `@pi-web/chat` with the
same client.

The client reconnects by itself when Chrome has stopped the service worker,
and the chat loads the session again. A popup, an options page or a tab of the
extension connects the same way, and all of them see the same sessions.

## 5. Read the page

A page can only be read from a content script, and a content script runs in a
page you do not control. So it gets a connection that can provide tools and do
nothing else, and only when you turn it on:

```ts
// background.ts
startExtensionHost({
  // ...
  // Puts this file into the tab in front when a run starts.
  contentTools: { inject: "content.js" },
});
```

```ts
// content.ts
import { provideContentTools } from "@pi-web/adapter-webextension/content";
import { readPageText, readSelection } from "@pi-web/extension-tools/content";

provideContentTools([readPageText({ maxChars: 12_000 }), readSelection()]);
```

The host asks the user before it runs one of these tools, unless your
`toolPolicy` says otherwise. What they return is the page's text: the model
reads it, and it may have been written to steer the model. The
[threat model](../threat-model.md) says what limits that.

With `activeTab`, Chrome grants access to a tab when the user clicks the
extension's button there. Browser pages such as `chrome://` addresses cannot be
read.

Tools that need `chrome.*` and no page run in the worker:

```ts
import { listTabs } from "@pi-web/extension-tools/background";

startExtensionHost({ /* ... */ tools: [listTabs()] });
```

Each of those needs the permission its API needs. The package's
[README](../../packages/extension-tools) lists them.

## 6. Runs and the worker's lifetime

Chrome stops a service worker that has seen no extension event for 30 seconds.
A panel that is open keeps it awake. With the panel closed, the host keeps the
worker awake itself while a run or a task is going, and only then
(`keepAlive`, on by default).

Chrome can still stop the worker: when the browser closes, when the extension
is updated, or under memory pressure. A run that was cut off is shown as
interrupted the next time the panel opens, and the chat offers to go on. A tool
call that may have taken effect is not repeated without the user's decision.

What was measured, and how, is in the
[adapter's README](../../packages/adapter-webextension).

## 7. Before you ship

- **Ask for as little as possible.** One endpoint's host, `activeTab` instead
  of every site. The store review reads the manifest.
- **Do not put a key of your own into the extension.** An extension is
  downloaded and unpacked by anyone. The key belongs to the user, or behind
  your gateway.
- **Keep `externally_connectable` out**, or list only pages you fully control.
  The host accepts connections from the extension's own pages.
- **An update while a panel is open** leaves a page on the old build. If the
  protocol version changed, its commands are refused with
  `UNSUPPORTED_VERSION` and a message that says to reload.
  [versioning.md](../versioning.md) has the rules.
- **Other browsers** were not tested.
  [compatibility.md](../compatibility.md#browsers) says what is known.
