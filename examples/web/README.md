# Web example

Pi 工具箱 (Pi Toolbox), a small tool site that runs entirely in the page, with
the whole chat docked beside the tools as an assistant. The assistant reads the
tool on screen without asking, and asks before it changes anything. Next to the
site are six integration pages, each of which shows one way to embed the chat.

```sh
pnpm dev:web
```

Open the URL that Vite prints. No key is needed: until you add a provider, an
offline demo model answers.

The pictures in the repository's README are of this site. After `pnpm build`,
`pnpm screenshots` retakes them at a fixed size, clock and time zone, so that a
change to the site shows up as a change to the pictures in `docs/images`.

## The tool site

`index.html` and `src/site/`. The route is in the hash, so the built site works
from any static server.

| Address        | Shows                                                                    |
| -------------- | ------------------------------------------------------------------------ |
| `/`            | An overview of the tools                                                 |
| `/#/json`      | JSON formatter: checks the text, says on which line and column it breaks |
| `/#/encode`    | Base64, Base64URL and URL encoding of UTF-8 text                         |
| `/#/regex`     | Regex tester: matches, numbered and named groups                         |
| `/#/markdown`  | Markdown preview, with the chat's own renderer                           |
| `/#/diff`      | Line diff of two texts                                                   |
| `/#/timestamp` | Unix seconds or milliseconds and dates, in a choice of time zones        |
| `/#/color`     | HEX, RGB and HSL, WCAG contrast against white and black, shades          |
| `/#/examples`  | The integration pages below, with their source files and address flags   |

The header switches the language (Chinese or English; the chat follows), the
theme (system, light or dark; the chat follows), and opens or closes the
assistant. Inputs are kept in `localStorage`, conversations in IndexedDB, in
the database `pi-web-toolbox-demo`.

### The assistant

The assistant is docked to the right of the tool rather than floating over it.
It changes the tool you are looking at, so the question it asks before a change,
the change itself and its result should all be on screen at once; a floating
window would cover the output. Below 1200 px the panel lies over the page, and
the button in the header opens and closes it. The floating layout is on
`/react.html`.

The page lends the host four tools with `client.tools.provide`
(`src/site/assistant.ts`):

| Tool        | Does                                                          | Asks first                                    |
| ----------- | ------------------------------------------------------------- | --------------------------------------------- |
| `read_tool` | Reads a tool's inputs, options and result, or lists the tools | No: it only reads                             |
| `open_tool` | Opens another tool                                            | Yes                                           |
| `set_input` | Replaces the text of an input                                 | Yes, every time; the page then offers an undo |
| `run_tool`  | Changes a tool's options, which runs it                       | Yes                                           |

The host's `toolPolicy` lets `read_tool` run and asks about the other three.
Its `approvalPrompt` says in the site's words what a call will do: which tool
and input, how many characters are replaced by how many, how the new text
starts, which options change, and that the page will switch to another tool. A
call that would fail, for an unknown tool, input or option, says so. What the
model wrote is shown as text. A replacement of text you typed is marked as
destructive and is never remembered for the rest of the chat.

The offline demo model of the site (`src/site/demo-model.ts`) is a script that
knows the phrases on the buttons under each tool. Each button sends its words
to the chat:

- "这段 JSON 哪里有错？" and the other questions read the tool and answer in
  Markdown, with the line of the error and a caret in a code block.
- "填入示例" reads the tool, then asks to replace each input with a sample.
  Say no, and nothing changes.
- "格式化成 4 个空格缩进" and "解码这段 Base64" ask to run a tool with other
  options.
- "打开颜色转换", or "open" with any tool's name, asks to open it.

With a provider of your own, ask anything: the model gets the same four tools.

### Files

| File                     | Contents                                                            |
| ------------------------ | ------------------------------------------------------------------- |
| `src/site/main.tsx`      | Starts the harness with the site's tool policy and approval prompts |
| `src/site/app.tsx`       | The layout: header, navigation, the page, the docked chat           |
| `src/site/assistant.ts`  | The page's tools, the tool policy and the approval prompts          |
| `src/site/demo-model.ts` | The scripted offline model                                          |
| `src/site/tools/`        | What each tool does, without React, with tests                      |
| `src/site/views/`        | The overview, a tool, the list of integration pages                 |
| `src/harness.ts`         | Creating the harness, shared by every page                          |

## Integration pages

Each page shows one way to embed the chat, with little code around it. The
browser tests run on these pages.

| Page            | File                   | Shows                                                                                                   |
| --------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `/react.html`   | `src/react.tsx`        | A React application that renders `Chat` as a floating window, on its own React. A tool reads a document |
| `/embed.html`   | `src/embed.ts`         | A page without a framework: `mountChat()`, an inline layout, theming, a tool card of its own            |
| `/element.html` | `src/element.ts`       | The same with the `<pi-web-chat>` custom element                                                        |
| `/a2ui.html`    | `src/a2ui.tsx`         | Generated interface: A2UI turned on in the host and in the chat. The demo model writes a form           |
| `/tools.html`   | `src/tools.tsx`        | Tools that ask first: a host tool, a tool the page provides, and optionally an MCP server               |
| `/shared.html`  | `src/shared.tsx`       | The host in a SharedWorker, `src/agent-worker.ts`. The page holds a client and provides a tool          |
| `?model=<id>`   | `src/gateway-model.ts` | A pi-ai provider that fetches a short-lived token from the app's own backend                            |

## Models

Until you add a provider every page uses an offline demo model, so none needs a
key. On the integration pages it calls the page's tool and quotes the result.

**Your own provider.** Open the settings with the gear in the assistant's
header and add a provider: a name, the base URL of an OpenAI-compatible or
Anthropic-compatible endpoint, and a key. Save and test it. The test says why
when it fails, for example that the endpoint does not allow this origin. Then go
back and pick the model next to the send button, or set it as the default.
Requests go from the page straight to that endpoint. The key is stored encrypted
in this origin's IndexedDB.

For a local server, allow the page's origin first. With Ollama that is
`OLLAMA_ORIGINS=http://localhost:5173 ollama serve`, and the base URL is
`http://localhost:11434/v1`.

**Gateway mode.** Add `?model=<id>` to the URL of any page. The page then expects its own
origin to serve:

- `POST /api/agent/token`, returning `{ "token": "..." }` for the signed-in user
- `POST /api/agent/v1/chat/completions`, an OpenAI-compatible streaming endpoint

In gateway mode the conversation and any tool result the model reads are sent to
that gateway. The chat shows neither a model picker nor settings, because the
host has one fixed model.

## Generated interface

`/a2ui.html` is the only page that imports `@pi-web-harness/a2ui`, so the other pages
carry none of its code. Send any message: the offline demo model answers with a
form, and what you submit comes back as the next answer. With a provider of
your own, ask for something that needs several values.

| Address                   | Shows                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `/a2ui.html`              | The defaults: no media components, no origin allowed                                  |
| `/a2ui.html?media=1`      | The model may use images, video and audio, and they load from this origin only        |
| `/a2ui.html?renderer=off` | A chat without the renderer. The host is not asked for interface and answers in text. |
| `/embed.html?a2ui=1`      | The same with `mountChat`, both halves loaded on demand                               |

## Tools that ask first

On `/tools.html` every tool call waits for your answer. Send any message: the
offline demo model calls `read_document`, and the chat asks whether it may.
Choose "don't allow" and the model gets a tool error and answers that. Choose
"allow in this chat" and it is not asked again until you reload.

The page also lends the host a tool of its own with `client.tools.provide`:
`highlight_text` marks a passage of the document on the page. The demo model
never calls it. A model of your own does when you ask it to highlight
something.

`/tools.html?mcp=/path` adds the tools of an MCP server at that path of the
page's own origin, through `@pi-web-harness/mcp`. This is the only page that imports
that package.

## A run that outlives its tab

On `/shared.html` the host runs in a SharedWorker, one for every tab of the
page. Send "慢慢数" and the offline demo model counts for about ten seconds.
Open the page in a second tab, close the first, and the run goes on to its end.
On the other pages a run belongs to its tab and is interrupted when the tab
closes.

The worker has no page, so the tool that reads the document is provided by the
page. Each tab provides its own, and a run uses the one of the tab that started
it. Where the browser has no SharedWorker, the page runs the host itself with
the same options.

## Things to try

- Send a second message while the assistant is still writing. The run takes it,
  and answers it when it gets there.
- On `/react.html`, attach an image with the button next to the model picker, or paste
  one. The offline demo model accepts it and ignores it. A model of your own
  that reads images describes it.
- On `/tools.html`, send a message and reload the page while the question is
  open. The run is interrupted, and the chat offers to go on. The tool call
  that was waiting is shown as not carried out: nothing ran, so there is
  nothing to decide.
- On `/tools.html?slow=60000`, send a message, allow the tool, and open
  `/tools.html` while it runs. Nobody knows whether that call took effect, so
  the chat asks whether to run it again or to treat it as failed, and goes on
  only after the answer.
- Open `/react.html?context=1200` and send two long messages. The host pretends the model
  reads 1 200 tokens, summarizes the first part and marks the place in the
  transcript.

- Reload the page. The session and its transcript are still there.
- Open the same session in two tabs. A run started in one shows up in the other,
  and so does a session you rename or delete.
- Add a provider in one tab. The model picker in the other tab offers it at once.
- Open `/embed.html` and compare its tool card with the one on `/react.html`.
  The page draws it itself.

Part of [Pi Web Harness](../../README.md).
