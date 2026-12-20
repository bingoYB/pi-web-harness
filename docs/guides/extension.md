# Guide: a browser extension

**English** · [简体中文](./extension.zh-CN.md)

An agent in a browser extension: the host in the background, the chat in the
side panel, the page read by a content script. Written for Chrome's Manifest V3
and checked there. The same code runs in Firefox, in Manifest V2 or V3, with
the manifest of [section 8](#8-firefox).

The other guides: [React](./react.md) and [plain TypeScript](./plain-typescript.md).
A complete extension is in [examples/extension](../../examples/extension).

## How the parts fit

| Part           | Runs                                   | May do                                                         |
| -------------- | -------------------------------------- | -------------------------------------------------------------- |
| Host           | In the service worker                  | Everything: the model loop, tools, storage, keys               |
| Client         | In the side panel, popup, options page | Everything the protocol offers                                 |
| Content script | In a web page                          | Provide tools, and nothing else. Only if you turn that on.     |
| Page chat      | A content script that draws the chat   | Everything a client may, but settings. Only if you turn it on. |

The service worker is the right place for the host. Model requests leave from
there, so with host permission they are not subject to CORS, and the keys are
in the extension's origin, where no web page can reach them.

## 1. Install

```bash
pnpm add @pi-web-harness/adapter-webextension @pi-web-harness/model-pi-ai @pi-web-harness/ui-react
```

Add `@pi-web-harness/extension-tools` for ready-made tools that read a page or work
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
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

startExtensionHost({
  databaseName: "my-extension-agent",
  models: createProviderRegistry({
    // A service worker cannot load code on demand: every kind listed is in its bundle.
    kinds: [openAICompatible],
  }),
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
```

The registry keeps providers and keys in the host's database. The host checks
the extension's host permissions for it, so a failed connection test tells a
missing permission apart from an endpoint that is down.

Build the worker as one file. It cannot import chunks at run time.

## 4. The side panel

```tsx
// panel.tsx
import {
  connectExtensionClient,
  requestEndpointPermission,
} from "@pi-web-harness/adapter-webextension/client";
import { Chat } from "@pi-web-harness/ui-react";
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(
  <Chat
    client={connectExtensionClient()}
    // Asks for access to the endpoint the user entered, and nothing wider.
    requestAccess={requestEndpointPermission}
  />,
);
```

The settings offer the kinds the service worker's registry was given, and
`providerKinds` offers fewer. Give the panel's root element a height
(`height: 100vh`), because the chat fills its parent. Without React, use `mountChat` from `@pi-web-harness/chat` with the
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
import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";
import {
  readPageText,
  readSelection,
} from "@pi-web-harness/extension-tools/content";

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
import { listTabs } from "@pi-web-harness/extension-tools/background";

startExtensionHost({ /* ... */ tools: [listTabs()] });
```

Each of those needs the permission its API needs. The package's
[README](../../packages/extension-tools) lists them.

## 6. The chat inside a web page

An assistant can also sit inside the page the user is on, in a panel the
extension draws there. A content script draws it, and connects as a client of
the host once you allow that:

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
import { Chat } from "@pi-web-harness/ui-react";
import { createRoot } from "react-dom/client";

const host = document.createElement("my-extension-chat");
// Closed: the page's scripts get no shadowRoot to read the conversation from.
const shadow = host.attachShadow({ mode: "closed" });
// What the user types does not set off the site's own shortcuts.
for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"])
  host.addEventListener(type, (event) => event.stopPropagation());
const container = document.createElement("div");
shadow.append(container);
document.documentElement.append(host);

const client = connectContentClient();
const root = createRoot(container);
root.render(
  <Chat
    client={client}
    layout="floating"
    defaultOpen
    // Providers and keys are changed on the options page.
    features={{ settings: false }}
  />,
);
// When the panel closes: root.unmount(), client.disconnect(), host.remove().
```

Without React, `mountChat(container, { client, layout: "floating" })` from
`@pi-web-harness/chat` does the same. With WXT, `createShadowRootUi` takes
`mode: "closed"` and `isolateEvents`, and `Chat` goes into its container.

- **The same client as a page**, except that the background refuses what
  `refuse` lists. By default that is `CONTENT_CLIENT_REFUSED`: a change to a
  provider, a key or the default model. So hide the chat's settings and keep
  them on the options page. `contentClients: { refuse: [] }` allows them, and
  you can add commands of your own to the list.
- **Only while it is open.** A connected client wakes the worker each time it
  goes to sleep. Create it when the panel opens and disconnect it when it
  closes. It reconnects only while the page is visible, and stops for good
  when the extension is updated: the page has to be reloaded.
- **One classic file.** Build the script with React inside, like the tools
  script, and define `process.env.NODE_ENV` in a library build. Put it into
  the tab on demand with `scripting.executeScript` from a context menu or a
  command, which grant `activeTab`, or declare it under `content_scripts`.
- **Page tools.** Runs it starts get them as the side panel's do: with
  `contentTools` on, the background invites the tab in front, which is this
  one. The script can also provide tools itself with `client.tools.provide`.
- **The page can see some of it.** A listener the page adds in the capture
  phase receives every key the user types in the chat. The page can cover the
  panel and change its colours through custom properties. The page's Content
  Security Policy does not apply to it, so it protects nothing either. A page
  that compromises its renderer can use the client: read the sessions, run the
  agent, answer its questions. The
  [threat model](../threat-model.md#the-chat-inside-a-web-page) has the
  details, and the more isolated alternative: an extension page in a frame.

## 7. Runs and the background's lifetime

Chrome stops a service worker that has seen no extension event for 30 seconds.
A panel that is open keeps it awake. With the panel closed, the host keeps the
worker awake itself while a run or a task is going, and only then
(`keepAlive`, on by default).

Chrome can still stop the worker: when the browser closes, when the extension
is updated, or under memory pressure. A run that was cut off is shown as
interrupted the next time the panel opens, and the chat offers to go on. A tool
call that may have taken effect is not repeated without the user's decision.

Firefox suspends an idle event page after 30 seconds too, and neither an open
port nor a response that is still streaming counts as activity there. The same
keep-alive holds it while the host has work.

What was measured, and how, is in the
[adapter's README](../../packages/adapter-webextension).

## 8. Firefox

The same scripts and pages run in Firefox. The manifest differs, and the
background is an event page instead of a service worker. For Manifest V2,
which most Firefox extensions ship:

```json
{
  "manifest_version": 2,
  "background": { "scripts": ["background.js"], "persistent": false },
  "browser_action": { "default_title": "Open the assistant" },
  "sidebar_action": {
    "default_title": "Open the assistant",
    "default_panel": "index.html"
  },
  "permissions": ["activeTab", "scripting"],
  "optional_permissions": ["https://*/*", "http://*/*"],
  "browser_specific_settings": {
    "gecko": { "id": "assistant@example.com", "strict_min_version": "128.0" }
  }
}
```

For Manifest V3, use `"background": { "scripts": ["background.js"] }`,
`action` in place of `browser_action`, and `optional_host_permissions` in place
of the patterns under `optional_permissions`.

- **The background is the same file.** Build it as one classic script, as for
  Chrome, and start the host at its top level.
- **`browser`, not `chrome`.** In Manifest V2, Firefox's `chrome` takes
  callbacks and returns no promise. `browser` returns promises in both
  versions. The adapter and `@pi-web-harness/extension-tools` use `browser` where it
  exists; do the same in your own background code:
  `const ext = globalThis.browser ?? chrome`.
- **A sidebar for the side panel.** `sidebar_action` shows the same page.
  There is no `chrome.sidePanel`, so open the sidebar from the toolbar button,
  which is a user action, as Firefox requires:

  ```ts
  // `browserAction` in Manifest V2, `action` in V3.
  (ext.action ?? ext.browserAction).onClicked.addListener(() =>
    browser.sidebarAction.toggle(),
  );
  ```

- **Asking for an endpoint's host.** Firefox honours the click only until the
  handler first awaits something, so `requestEndpointPermission` has to be the
  first thing the click does. `ProviderSettings` and `Chat` call it that way.
- **Host permissions in Manifest V3** are granted at install from Firefox 127,
  and the user can take them back in the add-ons manager. Asking per endpoint,
  and the host's check of its permissions, work the same in both versions.
- **`scripting.executeScript`** exists in Manifest V2 too, from Firefox 102,
  so `contentTools: { inject }` needs no other call.
- **The version floor.** The harness needs `AbortSignal.any`, in Firefox from
  124, and `optional_host_permissions` is read from 128. The example asks for
  128, which is also an extended support release.
- **A content-script client** and the chat inside a page work as in Chrome,
  under the same conditions of section 6.

The example builds both: `examples/extension/dist-firefox-mv2` and
`dist-firefox-mv3`. Load either in `about:debugging`, This Firefox, Load
Temporary Add-on. What the browser test checks in Firefox, and what it cannot
reach, is in [compatibility.md](../compatibility.md#firefox).

## 9. Before you ship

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
- **Other browsers.** Chrome and Firefox were tested, Safari and other
  Chromium builds were not.
  [compatibility.md](../compatibility.md#browsers) says what is known.
