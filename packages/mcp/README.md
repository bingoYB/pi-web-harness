# @pi-web-harness/mcp

MCP servers as tools for [Pi Web Harness](../../README.md), over HTTP. It runs
wherever the host runs: a page, or an extension's service worker.

```ts
import { createMcpTools } from "@pi-web-harness/mcp";

const mcp = createMcpTools({
  servers: [
    {
      name: "docs",
      url: "https://mcp.example.com/mcp",
      headers: { authorization: `Bearer ${token}` },
    },
  ],
});

const { client } = createWebHarness({
  // ...
  toolSources: [mcp],
});
```

A server is connected when the first run starts, not before. Each of its tools
is offered to the model as `<server>_<tool>`, and each call asks the user first.

## Options

| Option                   | Meaning                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `servers[].name`         | 1 to 32 letters, digits, `_` or `-`. It starts the name of every tool of the server.    |
| `servers[].url`          | The server's Streamable HTTP endpoint, `https://` or `http://`                          |
| `servers[].headers`      | Sent with every request, for example a token. They stay in the host.                    |
| `servers[].policy`       | `"ask"` (default), `"auto"` or `"deny"`, or a function of the tool's name               |
| `canReach(url)`          | Whether the host may call a URL. In an extension, pass `hasEndpointPermission`.         |
| `fetch`                  | In place of the global `fetch`                                                          |
| `requestTimeoutMs`       | How long one request may take. Default 30 000.                                          |
| `listTtlMs`              | For how long a server's list of tools is used before it is asked again. Default 60 000. |
| `onError(server, error)` | Called when a server cannot be used                                                     |

`mcp.status()` says how each server is doing: `idle`, `connected`, `failed` or
`unreachable`, with the number of tools and the reason. `mcp.dispose()` ends the
sessions.

## Reaching a server

- **In a page** the request is subject to CORS. The server must allow the
  page's origin, allow the request headers `content-type`, `mcp-session-id` and
  `mcp-protocol-version` and any header you add, and expose `Mcp-Session-Id`.
- **In an extension** the service worker makes the request and needs host
  permission for the server, as for a model endpoint. With `canReach` a missing
  permission is reported as `unreachable` instead of as a network failure.
- A server that is down, slow or not allowed adds no tools to the run. The run
  starts with the others, after `toolSourceTimeoutMs` at the latest.

## What to know before you add a server

- The descriptions of a server's tools and the results of its calls are read by
  the model. A server can try to steer it. Add servers you trust with that.
- Every tool asks before it runs unless you set `policy`. What a server says
  about its own tools, such as a read-only hint, is not used to decide.
- A tool's label is its display name, as the specification orders it: `title`,
  then the title among its annotations, then the tool's name here. The approval prompt
  shows the label as its title, next to the tool's name. It is the server's
  text, shown as text. Use the host's `approvalPrompt` to say it in your words.
- A token in `headers` is in your code. Do not ship your own token to other
  people's browsers. No protocol command returns it, and a redirect is not
  followed, so it is not carried to another host.

## The client

The package has its own MCP client, on `fetch` and nothing else: `initialize`,
`tools/list` with its pages, `tools/call`, answers as JSON or as a stream of
events, the session header, and a new session when the server forgot the old
one. It opens no standing stream, so it does not keep a service worker awake.

Not supported: resources, prompts, sampling, elicitation, sign-in with OAuth,
and servers over stdio. A picture or a binary resource in a result is named in
the text and left out. An answer larger than 4 MB is refused.

Part of [Pi Web Harness](../../README.md).
