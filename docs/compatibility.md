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

The web app column was the same in Firefox 159 on 2026-12-14, by
`pnpm test:firefox`. The extension column was not checked in Firefox: the
provider settings are an extension page, which the Firefox test cannot open.

One OpenAI-compatible endpoint was run with a real key on 2026-12-16, by
`pnpm test:live`: a gateway on the developer's machine in front of a hosted
model. Every scenario that endpoint allowed passed: the connection test, a
streamed run, approvals, tools a client provides, tasks in both output modes,
cancelling, input during a run, a summary, an image, a reasoning level on a run
and on a task (sent as `reasoning_effort`, and not sent to a model whose profile
does not say it reasons), and a run from a web page, which the gateway allowed
by CORS. The gateway streamed what the model thought only now and then, so a
thinking part is counted there, not required. The gateway ignored the output token limit
and accepted any key, so neither could be checked there. No hosted API was
called directly with a real key, and no Anthropic-compatible endpoint was run.
Those remain the open item of the v0.2 milestone. On 2026-12-17 the same
gateway also took an image and a reasoning level for a model that only its
model list described, with nothing marked by hand (see
[What a model list says](#what-a-model-list-says)).

On 2026-12-18 the same gateway was run as an `openai-responses` endpoint,
which it also serves. The same scenarios passed and the same three could not
be checked. A reasoning level went out as
`reasoning: { effort, summary: "auto" }`, and no reasoning field went out
without one. The `azure-openai` kind has not been run against an Azure
resource. Its unit tests check the address it builds, the `api-key` header and
the deployment it names.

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

Ollama was run on 2026-12-18 by `pnpm test:live`, from Node rather than a page,
with `qwen2.5:0.5b-instruct`: half a billion parameters, the size a small-model
mode is for. What the harness does passed: the connection test with and
without a model, the model list, a streamed run, a task in both output modes,
a wrong model id, compaction and the trace events. Ollama does not check keys.
What failed was the model's part: it did not call a tool it was asked to use,
did not follow input during a run, and did not give three tags in the asked
form, even when told what was wrong, by the caller or by the host's retry.
Ollama answers a reasoning level for a model that does not reason with
HTTP 400, so mark a model as reasoning only when it does. Its model list says
nothing of reasoning or images, so a model nobody marked is sent no level and
no image.

LM Studio and llama.cpp are not checked yet. What is known from their
documentation:

| Server    | What the web target needs                                                           |
| --------- | ----------------------------------------------------------------------------------- |
| Ollama    | The application's origin in `OLLAMA_ORIGINS`. Base URL `http://localhost:11434/v1`. |
| LM Studio | CORS turned on in the server settings. Base URL `http://localhost:1234/v1`.         |
| llama.cpp | The server allows every origin by default. Base URL `http://localhost:8080/v1`.     |

A page served over HTTPS may call `http://localhost`, but not a plain HTTP
address elsewhere on the network. Browsers block that as mixed content.

## What a model list says

Checked on 2026-12-17. Neither API defines more of a model list entry than its
id, so a listing that says more puts it in fields of its own. When the models
are listed (a connection test without a model, or `client.models.list` with
`refresh`), the registry reads these fields and keeps the result with the
list. What a provider's profile sets for a model wins, field by field, and so
does what the user marks in the settings. Nothing said leaves the default: a
context window of 128,000 tokens, an output limit of 4,096, text only, no
reasoning.

| Listing                                                         | Checked against                 | Context window                       | Output limit                         | Reads images                                                             | Reasons                                                                 |
| --------------------------------------------------------------- | ------------------------------- | ------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| OpenAI, Ollama, a LiteLLM proxy's `/v1/models`                  | Documentation                   | Not said                             | Not said                             | Not said                                                                 | Not said                                                                |
| OpenRouter, `/api/v1/models`                                    | The live listing, without a key | `context_length`                     | `top_provider.max_completion_tokens` | `architecture.input_modalities` has `image`                              | `supported_parameters` has `reasoning` or `reasoning_effort`            |
| Anthropic, `/v1/models`                                         | The API reference               | `max_input_tokens`                   | `max_tokens`                         | `capabilities.image_input.supported`                                     | `capabilities.thinking.supported`                                       |
| Groq                                                            | The API reference               | `context_window`                     | `max_completion_tokens`              | Not said                                                                 | Not said                                                                |
| Mistral                                                         | Its client library's source     | `max_context_length`                 | Not said                             | `capabilities.vision`                                                    | `capabilities.reasoning`                                                |
| vLLM                                                            | Its server's source             | `max_model_len`                      | Not said                             | Not said                                                                 | Not said                                                                |
| A gateway with LiteLLM's field names, in front of hosted models | Its live listing, with a key    | `context_length`, `max_input_tokens` | `max_output_tokens`                  | `input_modalities` has `image`, `supports_vision`, `capabilities.vision` | `supports_reasoning`, `capabilities.reasoning`, `capabilities.thinking` |

Where an entry has more than one of these, the first present decides, in this
order:

- Window: `context_length`, `context_window`, `max_context_length`,
  `max_model_len`, `max_input_tokens`.
- Output limit: `top_provider.max_completion_tokens`, `max_completion_tokens`,
  `max_output_tokens`, then `max_tokens`, in an Anthropic-compatible listing
  only. In LiteLLM's model data `max_tokens` is a legacy field that may hold the
  input limit.
- Images: a list of input kinds (`architecture.input_modalities`,
  `input_modalities`), then `supports_vision`, `capabilities.vision`,
  `capabilities.image_input`.
- Reasoning: `supported_parameters`, `supports_reasoning`,
  `capabilities.reasoning`, `capabilities.thinking`.

A limit that is not a positive whole number, or a flag that is not `true` or
`false`, counts as not said. Unit tests read a fixture of each shape
(`test/fixtures/model-listings.ts`).

What stays unknown:

- A LiteLLM proxy keeps its model data in `/model/info`, Ollama in `/api/show`
  and LM Studio in `/api/v0/models`. The registry asks only the listing, so
  their models take the defaults until the user marks them.
- The gateway's entries do not always agree with themselves: on 2026-12-17, 60
  of its 873 entries listed `image` among their input kinds while
  `capabilities.vision` said `false`. The list of kinds is read first. Which
  one is right was not checked model by model.
- A list stored by an earlier version holds only the window and the output
  limit. Listing the models again reads the rest.
- Pi-ai sends an Anthropic-compatible model its output limit as `max_tokens`
  on every request, less where the context window leaves less room. A listed
  limit, such as 128,000, is therefore what such a request asks for. An
  OpenAI-compatible request names no limit unless a task does.

## Browsers

Chrome and Firefox were run. Safari and Chromium builds other than Chrome were
not.

| Browser                        | Web app                                                     | Extension                                                                                                |
| ------------------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Chrome 155 on macOS            | The whole browser test, on 2026-12-13                       | The whole browser test, on 2026-12-13                                                                    |
| Chrome stable on Linux, in CI  | The web half of the browser test, on every change           | Not run. The CI browser cannot load an unpacked extension.                                               |
| Firefox 159 on macOS           | Every check of the web half of the browser test, 2026-12-14 | Manifest V2 and V3: the chat inside a page, and a run of a minute with no client, 2026-12-14. See below. |
| Firefox on Linux, in CI        | The Firefox job, written and not yet run                    | The same job                                                                                             |
| Edge and other Chromium builds | Not run                                                     | Not run                                                                                                  |
| Safari                         | Not run                                                     | Not run                                                                                                  |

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

### Firefox

Run on 2026-12-14 with Firefox 159.0.1 on macOS, by `pnpm test:firefox`
(`e2e/firefox-smoke.mjs`). Playwright 1.65 drives a stock Firefox over
WebDriver BiDi, and the test installs the extension as a temporary add-on over
Firefox's remote debugging protocol.

**Web app.** Every check of the web half of the Chrome browser test passed,
with the same fixtures: a tool run and the transcript after a reload, the
gateway, a provider added and tested, the connection test's reasons (401, 404,
CORS, unreachable, 429, wrong API, CSP), the page without a framework, the
custom element, style isolation, the strictest Content Security Policy,
generated interface, approvals, a tool of the page and of an MCP server, an
interrupted run, images, compaction, the SharedWorker host, the keyboard,
following the output, and the accessibility audit. So the two ways of telling
a refused request apart, which were only seen in Chrome before, work in
Firefox too.

Four things in the test differ from the Chrome run. They are about the test
driver and the headless browser, not the harness:

- Playwright's `fill`, and `keyboard.type` for characters that are not on the
  keyboard, set a field's value from script after React's value tracker has
  seen it, so React never hears of it. The test sets the value once more past
  the tracker and sends `input` again. Typing on a keyboard is not affected.
- A route handler gets no request body over BiDi. The test copies a page's
  same-origin POST body into a header, where the handler reads it.
- Tab past the page's last control, which on the example's page is in the
  chat's shadow root, takes the focus out of the page. Headless, the page does
  not get it back: keys still arrive, and no button acts on them. The keyboard
  check runs on the same page with a button after the chat.
- Headless Firefox follows the system's dark appearance, so the test asks for
  the light one, whose colours the checks compare.

**Extension.** The example's Firefox builds, `dist-firefox-mv2` (an event page,
`persistent: false`) and `dist-firefox-mv3` (background scripts), each in a
Firefox of its own:

- The chat inside a web page, as a content-script client of the event page, on
  a page under the strictest policy: a run that read the page through a tool
  put into the tab with `scripting.executeScript`, after an approval; the
  session after a reload; keys kept from the page's bubbling listeners; no
  policy violation.
- A run of a minute, the demo model counting to 1,200, with the chat closed and
  no client connected. It completed: the host's keep-alive held the event page
  past its 30 seconds of idle time. The same run with the keep-alive off, in a
  one-off control outside the test, was interrupted at 621, about 31 seconds
  in.

BiDi cannot open a `moz-extension:` page, so the sidebar, the options page and
the provider settings were not run in Firefox. They are the same pages as in
Chrome, but `permissions.request` from them, and the toolbar button that opens
the sidebar, were not seen working there.

**How long an event page lives.** Measured on 2026-12-14 in Firefox 159 with a
probe extension of its own: a Manifest V2 event page, woken by a message from a
content script, then left alone.

| What the background did                              | After                                   |
| ---------------------------------------------------- | --------------------------------------- |
| Nothing                                              | Suspended within 50 seconds             |
| `browser.runtime.getPlatformInfo()` every 20 seconds | Still the same page after 75 seconds    |
| Nothing, with a content script's port open           | Suspended within 50 seconds             |
| Read a response that sent a chunk every 5 seconds    | Suspended within 50 seconds, stream cut |

So in Firefox, as in Chrome, a run is held by the keep-alive and by nothing
else. Playwright's BiDi connection did not keep the page alive: the first row
is the control.

**What Firefox needs that Chrome does not.** The adapter and
`@pi-web-harness/extension-tools` call `browser` where it exists: in Manifest V2,
Firefox's `chrome` takes callbacks and returns no promise. Everything else is
in the extension's own code and manifest, and the
[extension guide](./guides/extension.md#8-firefox) lists it: an event page, a
sidebar for the side panel, Manifest V2's keys, and a version floor.
`AbortSignal.any` is in Firefox from 124, and `optional_host_permissions` from
128; the example asks for 128. Only 159 was run.

### Safari: an assessment, not a result

Nothing below was run. It is read from the table above and from MDN's
extension documentation, and it is here so that the gap is known, not to claim
support.

**Web app.** The packages use nothing outside the table, so by the dates a
current Safari has what the host and the chat need. What is most likely to
differ:

- How a refused request looks to the page. The connection test tells
  `blocked_by_cors` from `unreachable` by a second request made without CORS,
  and `blocked_by_csp` by the browser's policy-violation event. Both are
  standard behaviour, seen working in Chrome and Firefox.
- Safari removes script-writable storage of a site the user has not used for
  seven days, according to WebKit's published tracking-prevention policy.
  Sessions and sealed keys are such storage.
- `SharedWorker` in mobile browsers, which is why the example falls back.

**Extension.** Safari supports `background.service_worker`, according to MDN,
and `scripting.executeScript`. An extension for Safari is packaged inside an
app, which this repository does not build.

The example's manifest asks for Chrome 116 or later. It was run on 155.

## Checking an endpoint yourself

Add the provider in the example and press the test button. The result names the
reason when it fails, and `provider.test` returns the same thing to your own
code. To add a row to this page, record the endpoint, the target, the browser
and its version, the date, and which of the three kinds of evidence you have.
