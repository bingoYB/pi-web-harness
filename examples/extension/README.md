# Extension example

A Manifest V3 extension with a side-panel assistant that reads the active tab.

```sh
pnpm build:extension
```

Then, in Chrome or Edge 116 or newer:

1. Open the extensions page and turn on developer mode.
2. Choose **Load unpacked** and select `examples/extension/dist`.
3. Open an ordinary web page and click the extension icon. This opens the side
   panel and grants the extension access to that tab.
4. Send a message. The agent reads your selection, or the page text if nothing
   is selected.

| File                        | Shows                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `src/background.ts`         | Starting the host in the service worker, with a provider registry and a tool that uses `chrome.scripting` |
| `src/main.tsx`              | Connecting from the side panel and rendering `SessionPanel`                                               |
| `src/options.tsx`           | The options page: `ProviderSettings`, with a permission request for the endpoint                          |
| `public/manifest.json`      | The permissions: `sidePanel`, `activeTab`, `scripting`, and optional host access for endpoints            |
| `vite.config.ts`            | Building the two pages                                                                                    |
| `vite.background.config.ts` | Building the service worker as a single classic script                                                    |

## Models

Until you add a provider the example uses the offline demo model, so it makes no
network requests.

To use your own model, open **模型设置** in the side panel, which is the
extension's options page. Add an OpenAI-compatible endpoint and a key, then save.
Chrome asks whether the extension may access that host. Allow it, test the
connection, and pick the model in the side panel.

The model request is made by the service worker. With the host permission it is
not subject to CORS, so endpoints that refuse web pages work here. The example
supports OpenAI-compatible endpoints only: a service worker cannot load code on
demand, so each kind of endpoint it supports is in its bundle.

Browser pages such as `chrome://` URLs and the extension store cannot be read.

Part of [Pi Web Harness](../../README.md).
