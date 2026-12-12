# Web example

A document assistant that runs entirely in the page. The page has content of
its own, a document you edit, and the assistant floats over it. The agent reads
the document through a tool.

```sh
pnpm dev:web
```

Open the URL that Vite prints, and open the assistant with the button in the
corner.

| Page            | File                   | Shows                                                                                          |
| --------------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| `/`             | `src/main.tsx`         | A React application that renders `Chat` as a floating window, on its own React                 |
| `/embed.html`   | `src/embed.ts`         | A page without a framework: `mountChat()`, an inline layout, theming, a tool card of its own   |
| `/element.html` | `src/element.ts`       | The same with the `<pi-web-chat>` custom element                                               |
| `/a2ui.html`    | `src/a2ui.tsx`         | Generated interface: A2UI turned on in the host and in the chat. The demo model writes a form  |
| `/tools.html`   | `src/tools.tsx`        | Tools that ask first: a host tool, a tool the page provides, and optionally an MCP server      |
| `/shared.html`  | `src/shared.tsx`       | The host in a SharedWorker, `src/agent-worker.ts`. The page holds a client and provides a tool |
| all pages       | `src/harness.ts`       | Creating the harness with a provider registry and registering a tool                           |
| `/?model=<id>`  | `src/gateway-model.ts` | A pi-ai provider that fetches a short-lived token from the app's own backend                   |

## Models

Until you add a provider the example uses the offline demo model, so it needs no
key.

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

**Gateway mode.** Add `?model=<id>` to the URL. The page then expects its own
origin to serve:

- `POST /api/agent/token`, returning `{ "token": "..." }` for the signed-in user
- `POST /api/agent/v1/chat/completions`, an OpenAI-compatible streaming endpoint

In gateway mode the conversation and any tool result the model reads are sent to
that gateway. The chat shows neither a model picker nor settings, because the
host has one fixed model.

## Generated interface

`/a2ui.html` is the only page that imports `@pi-web/a2ui`, so the other pages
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
page's own origin, through `@pi-web/mcp`. This is the only page that imports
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
- On `/`, attach an image with the button next to the model picker, or paste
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
- Open `/?context=1200` and send two long messages. The host pretends the model
  reads 1 200 tokens, summarizes the first part and marks the place in the
  transcript.

- Reload the page. The session and its transcript are still there.
- Open the same session in two tabs. A run started in one shows up in the other,
  and so does a session you rename or delete.
- Add a provider in one tab. The model picker in the other tab offers it at once.
- Open `/embed.html` and compare its tool card with the one on `/`. The page
  draws it itself.

Part of [Pi Web Harness](../../README.md).
