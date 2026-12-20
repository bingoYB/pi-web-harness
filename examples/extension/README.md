# Extension example

An extension with a side-panel assistant that reads the active tab, and the
same assistant inside the page. One build for Chrome's Manifest V3, and two for
Firefox, in Manifest V2 and V3.

```sh
pnpm build:extension
```

Then, in Chrome or Edge 116 or newer:

1. Open the extensions page and turn on developer mode.
2. Choose **Load unpacked** and select `examples/extension/dist`.
3. Open an ordinary web page and click the extension icon. This opens the side
   panel and grants the extension access to that tab.
4. Send a message. The panel asks whether the assistant may use
   `read_page_text`. Allow it, and the agent reads the page.
5. Right-click the page and choose **在网页中打开助手**, or press Alt+Shift+A.
   The same chat opens inside the page, with the same sessions.

| File                                          | Shows                                                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/background.ts`                           | Starting the host in the background, with a provider registry and `contentTools`                |
| `src/content.ts`                              | The content script: two tools that read the page, and nothing else                              |
| `src/page-chat.tsx`                           | The chat inside the page: a content script that is a client, in a closed shadow root            |
| `src/main.tsx`                                | Connecting from the side panel and filling it with `Chat`, with labels of its own               |
| `src/options.tsx`                             | The options page: `ProviderSettings`, with a permission request for the endpoint                |
| `public/manifest.json`                        | The permissions: `sidePanel`, `activeTab`, `scripting`, `contextMenus`, optional endpoint hosts |
| `vite.config.ts`                              | Building the two pages                                                                          |
| `vite.background.config.ts`                   | Building the background as a single classic script, for Chrome and Firefox                      |
| `vite.content.config.ts`                      | Building the content script as a single classic script                                          |
| `vite.page-chat.config.ts`                    | Building the page chat as a single classic script, with React inside                            |
| `firefox.mjs`                                 | The Firefox builds: the same files with a Firefox manifest, Manifest V2 and V3                  |
| `src/a2ui-host.on.ts`, `src/a2ui-panel.on.ts` | The two halves of generated interface, swapped in by `--mode a2ui`                              |

## In Firefox

The build also writes `dist-firefox-mv2` and `dist-firefox-mv3`: the same
scripts and pages, with a manifest that `firefox.mjs` makes from the Chrome
one. In Firefox 128 or newer:

1. Open `about:debugging`, then **This Firefox**.
2. Choose **Load Temporary Add-on** and select
   `examples/extension/dist-firefox-mv2/manifest.json`, or the one in
   `dist-firefox-mv3`.
3. Click the extension's toolbar button. The assistant opens in the sidebar,
   Firefox's counterpart of the side panel.

The rest works as in Chrome: the context menu entry and Alt+Shift+A put the
chat into the page, and a run goes on with the sidebar closed. What differs in
the manifest:

| Chrome                                      | Firefox, Manifest V2                                     | Firefox, Manifest V3                |
| ------------------------------------------- | -------------------------------------------------------- | ----------------------------------- |
| `background.service_worker`                 | `background.scripts`, `persistent: false`: an event page | `background.scripts`: an event page |
| `side_panel` and the `sidePanel` permission | `sidebar_action`                                         | `sidebar_action`                    |
| `action`                                    | `browser_action`                                         | `action`                            |
| `optional_host_permissions`                 | The same patterns under `optional_permissions`           | `optional_host_permissions`         |
| `minimum_chrome_version`                    | `browser_specific_settings.gecko`, 128 or newer          | The same                            |

`src/background.ts` uses `browser` where it exists, because Firefox's `chrome`
returns no promises in Manifest V2, and toggles the sidebar from the toolbar
button, because Firefox has no `chrome.sidePanel`. `pnpm test:firefox` runs
both builds; [compatibility.md](../../docs/compatibility.md#firefox) says what
it reaches and what it cannot.

## Reading the page

The manifest lists no content script and asks for no site. When a run starts,
the background puts `content.js` into the tab in front, which `activeTab`
allows once you have clicked the extension's icon on that tab. The script then
offers `read_page_text` and `read_selection`, and the panel asks before either
runs. The script's connection can provide tools and do nothing else: it cannot
list sessions or read provider settings.

## The chat inside the page

The context menu entry and the shortcut put `page-chat.js` into the tab, which
`activeTab` allows for that tab. It draws the floating chat in a closed shadow
root, so the page's scripts cannot read the conversation from the DOM, and it
stops keyboard and input events at its element, so the site's own shortcuts do
not fire while you type. Choosing the entry again, or closing the chat, takes
it off the page and disconnects it.

It is a client of the background, which allows that with
`contentClients: true`. It sees the same sessions as the side panel and asks
the same questions, but it cannot change providers or keys: that is done on
the options page, so the chat in the page shows no settings. A page can still
observe some of it, such as the keys typed into it from a listener of its own.
The [threat model](../../docs/threat-model.md#the-chat-inside-a-web-page) says
what.

## With the panel closed

Send "慢慢数到 600" and close the side panel. The offline demo model counts for
a little under a minute, in the background, with no page connected. Open the
panel again and the run has completed. Chrome would have stopped the idle
worker on the way, and Firefox would have suspended the idle event page: the
adapter keeps it awake while a run is going, and only then.

`node e2e/lifetime.mjs`, from the repository's root after `pnpm build`, measures
it without and with that, in a browser nothing is attached to. It takes about
five minutes.

## Generated interface

The default build has no A2UI code. To try the extension with it:

```sh
pnpm --filter @pi-web-harness/example-extension build:a2ui
```

Load `examples/extension/dist-a2ui` the same way. The service worker then
checks what the model writes, and the side panel draws it. The offline demo
model answers with a form. The service worker is about twice as large in this
build, because a worker carries everything it registers.

## Models

Until you add a provider the example uses the offline demo model, so it makes no
network requests.

To use your own model, open the settings with the gear in the side panel's
header, or open the extension's options page. Both show the same form. Add an
OpenAI-compatible endpoint and a key, then save. Chrome asks whether the
extension may access that host. Allow it, test the connection, and pick the
model next to the send button. A panel that is already open offers the new
model at once, because the service worker tells every page about the change.

The model request is made by the service worker. With the host permission it is
not subject to CORS, so endpoints that refuse web pages work here. The example
supports OpenAI-compatible endpoints only: a service worker cannot load code on
demand, so each kind of endpoint it supports is in its bundle.

Browser pages such as `chrome://` URLs and the extension store cannot be read.

Part of [Pi Web Harness](../../README.md).
