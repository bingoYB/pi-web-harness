# Endpoint compatibility

**English** · [简体中文](./compatibility.zh-CN.md)

Whether an agent in a browser can call a model endpoint directly depends on the
endpoint, on the target and on the day. This page records what was checked, how,
and when. Read the dates.

The rules behind the results are in
[section 8.4 of the architecture](./architecture.md#84-reaching-an-endpoint).

## How to read this

There are two targets, and they differ:

- **Web app.** The page calls the endpoint, so the endpoint must answer CORS for
  the page's origin and for every header the client library sends. An endpoint
  that does not is out of reach unless the application has a relay.
- **Extension.** The service worker calls the endpoint. With host permission the
  request is not subject to CORS, so an endpoint that refuses web pages still
  works.

A result here is one of three kinds of evidence, from strongest to weakest:

| Evidence   | Meaning                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| Completion | A run that used a tool completed against the endpoint                                                                      |
| Probe      | `provider.test` passed, with a model or by listing models                                                                  |
| Preflight  | The endpoint's answer to a CORS preflight would let a browser send the request. No key was used and nothing was generated. |

A passed preflight says a browser would be allowed to send the request. It does
not prove that a completion works. A failed preflight is stronger: the web
target cannot reach that endpoint directly.

## Checked with a completion

Checked on 2026-12-10 with Chrome 155, by the browser smoke test
(`pnpm test:browser`).

| Endpoint                                             | Web app                                | Extension                        |
| ---------------------------------------------------- | -------------------------------------- | -------------------------------- |
| Local OpenAI-compatible fixture with CORS headers    | Completion                             | Completion                       |
| Local OpenAI-compatible fixture without CORS headers | Refused, reported as `blocked_by_cors` | Completion, with host permission |

No hosted endpoint has been checked with a real key yet. That run is the open
item of the v0.2 milestone.

## Hosted endpoints: CORS preflight only

Checked on 2026-12-10 from one network location, without a key. Each endpoint
was sent the preflight a browser sends for the request the client library makes:
`POST`, with `authorization` or `x-api-key`, `content-type` and the library's
own `x-stainless-*` headers. The extension target does not depend on any of
this.

| Endpoint                         | Base URL                                                  | Kind                 | Web app, preflight                                             |
| -------------------------------- | --------------------------------------------------------- | -------------------- | -------------------------------------------------------------- |
| OpenAI                           | `https://api.openai.com/v1`                               | OpenAI-compatible    | Passed                                                         |
| Anthropic                        | `https://api.anthropic.com`                               | Anthropic-compatible | Passed                                                         |
| OpenRouter                       | `https://openrouter.ai/api/v1`                            | OpenAI-compatible    | Passed                                                         |
| DeepSeek                         | `https://api.deepseek.com`                                | OpenAI-compatible    | Passed                                                         |
| Groq                             | `https://api.groq.com/openai/v1`                          | OpenAI-compatible    | Passed                                                         |
| Together                         | `https://api.together.xyz/v1`                             | OpenAI-compatible    | Passed                                                         |
| Alibaba DashScope                | `https://dashscope.aliyuncs.com/compatible-mode/v1`       | OpenAI-compatible    | Passed                                                         |
| Volcengine Ark                   | `https://ark.cn-beijing.volces.com/api/v3`                | OpenAI-compatible    | Passed                                                         |
| xAI                              | `https://api.x.ai/v1`                                     | OpenAI-compatible    | Passes as Chrome reads `*`, see the note                       |
| SiliconFlow                      | `https://api.siliconflow.cn/v1`                           | OpenAI-compatible    | Passes as Chrome reads `*`, see the note                       |
| Mistral                          | `https://api.mistral.ai/v1`                               | OpenAI-compatible    | Failed. The library's `x-stainless-*` headers are not allowed. |
| Google Gemini, OpenAI-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` | OpenAI-compatible    | Failed. The preflight is answered with 403.                    |
| Fireworks                        | `https://api.fireworks.ai/inference/v1`                   | OpenAI-compatible    | Failed. No `Access-Control-Allow-Origin`.                      |
| Moonshot                         | `https://api.moonshot.cn/v1`                              | OpenAI-compatible    | Failed. No `Access-Control-Allow-Origin`.                      |
| Zhipu                            | `https://open.bigmodel.cn/api/paas/v4`                    | OpenAI-compatible    | Failed. No `Access-Control-Allow-Origin`.                      |

**Note on xAI and SiliconFlow.** Both answer `Access-Control-Allow-Headers: *`.
The Fetch standard says that `*` does not cover `Authorization`. Chrome 155
accepts it anyway. That was checked against a local server that answers the
same way, not against these two hosts. A browser that applies the rule would
refuse them.

**Note on Mistral.** The endpoint allows a fixed list of headers. The OpenAI
client library that pi-ai uses adds its own, and the harness has no switch for
removing them yet. That switch is listed in the roadmap.

## Local servers

Not checked yet. What is known from their documentation:

| Server    | What the web target needs                                                           |
| --------- | ----------------------------------------------------------------------------------- |
| Ollama    | The application's origin in `OLLAMA_ORIGINS`. Base URL `http://localhost:11434/v1`. |
| LM Studio | CORS turned on in the server settings. Base URL `http://localhost:1234/v1`.         |
| llama.cpp | The server allows every origin by default. Base URL `http://localhost:8080/v1`.     |

A page served over HTTPS may call `http://localhost`, but not a plain HTTP
address elsewhere on the network. Browsers block that as mixed content.

## Browsers

Everything in this repository was run in Chrome, and in no other browser.

| Browser                        | Web app                                           | Extension                                                  |
| ------------------------------ | ------------------------------------------------- | ---------------------------------------------------------- |
| Chrome 155 on macOS            | The whole browser test, on 2026-12-13             | The whole browser test, on 2026-12-13                      |
| Chrome stable on Linux, in CI  | The web half of the browser test, on every change | Not run. The CI browser cannot load an unpacked extension. |
| Edge and other Chromium builds | Not run                                           | Not run                                                    |
| Firefox                        | Not run                                           | Not run. It would need changes, see below.                 |
| Safari                         | Not run                                           | Not run                                                    |

### What the code needs from a browser

The dates are MDN's Baseline dates, read on 2026-12-13: the month from which
MDN counts a feature as present in all the browsers it tracks.

| Feature                    | Used for                                                          | Where it is missing                                                                    | In all tracked browsers since                       |
| -------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `AbortSignal.any`          | Time limits on model, MCP and tool requests                       | Required. This is the newest feature the host cannot do without.                       | March 2024                                          |
| IndexedDB and Web Crypto   | Sessions, settings and sealed keys                                | Required by the default store. Another `Store` can be passed.                          | Long before the others                              |
| `BroadcastChannel`         | Tabs that share a database see each other's events                | Required by `createWebHarness`                                                         | March 2022                                          |
| Web Locks                  | One run per session across tabs. A worker noticing a closed page. | Only the one tab is covered. Tested with the feature hidden.                           | March 2022                                          |
| Constructable style sheets | The chat's styles, with no exception in a Content Security Policy | A `style` element is used, which a strict policy admits only with the page's `nonce`   | March 2023                                          |
| Shadow DOM                 | The chat app                                                      | Required by the chat app. The hooks work without it.                                   | Long before the others                              |
| `SharedWorker`             | A host that outlives the tab that started a run                   | Optional. Run the host in the page, as the example does where there is no such worker. | May 2026, and MDN notes that support varies in part |

### Firefox and Safari: an assessment, not a result

Nothing below was run. It is read from the table above and from MDN's
extension documentation, and it is here so that the gap is known, not to claim
support.

**Web app.** The packages use nothing outside the table, so by the dates a
current Firefox or Safari has what the host and the chat need. What is most
likely to differ:

- How a refused request looks to the page. The connection test tells
  `blocked_by_cors` from `unreachable` by a second request made without CORS,
  and `blocked_by_csp` by the browser's policy-violation event. Both are
  standard behaviour, and both were only seen working in Chrome.
- Safari removes script-writable storage of a site the user has not used for
  seven days, according to WebKit's published tracking-prevention policy.
  Sessions and sealed keys are such storage.
- `SharedWorker` in mobile browsers, which is why the example falls back.

**Extension.** This target is Chrome only today.

- Firefox does not support `background.service_worker`, according to MDN: a
  Manifest V3 extension there has background scripts in an event page.
  `startExtensionHost` does not ask what kind of context it is in, but it was
  never started in one of those.
- The example opens in Chrome's side panel (`side_panel`, `chrome.sidePanel`).
  Firefox has a different key for a sidebar, `sidebar_action`.
- Safari supports `background.service_worker`, according to MDN. An extension
  for Safari is packaged inside an app, which this repository does not build.
- `scripting.executeScript`, which puts the content script into a tab, is
  documented for Firefox 101 and later and for Safari.

The example's manifest asks for Chrome 116 or later. It was run on 155.

## Checking an endpoint yourself

Add the provider in the example and press the test button. The result names the
reason when it fails, and `provider.test` returns the same thing to your own
code. To add a row to this page, record the endpoint, the target, the browser
and its version, the date, and which of the three kinds of evidence you have.
