# Web example

A document assistant that runs entirely in the page. Edit the text on the left,
ask about it on the right, and the agent reads the document through a tool.

```sh
pnpm dev:web
```

Open the URL that Vite prints.

| File                   | Shows                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `src/main.tsx`         | Creating the harness with a provider registry, registering a tool, rendering the UI |
| `src/gateway-model.ts` | A pi-ai provider that fetches a short-lived token from the app's own backend        |

## Models

Until you add a provider the example uses the offline demo model, so it needs no
key.

**Your own provider.** Under the document, add a provider: a name, the base URL
of an OpenAI-compatible or Anthropic-compatible endpoint, and a key. Save and
test it. The test says why when it fails, for example that the endpoint does not
allow this origin. Then pick the model above the transcript, or set it as the
default. Requests go from the page straight to that endpoint. The key is stored
encrypted in this origin's IndexedDB.

For a local server, allow the page's origin first. With Ollama that is
`OLLAMA_ORIGINS=http://localhost:5173 ollama serve`, and the base URL is
`http://localhost:11434/v1`.

**Gateway mode.** Add `?model=<id>` to the URL. The page then expects its own
origin to serve:

- `POST /api/agent/token`, returning `{ "token": "..." }` for the signed-in user
- `POST /api/agent/v1/chat/completions`, an OpenAI-compatible streaming endpoint

In gateway mode the conversation and any tool result the model reads are sent to
that gateway.

## Things to try

- Reload the page. The session and its transcript are still there.
- Open the same session in two tabs. A run started in one shows up in the other.

Part of [Pi Web Harness](../../README.md).
