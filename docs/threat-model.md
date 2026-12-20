# Threat model

**English** · [简体中文](./threat-model.zh-CN.md)

What Pi Web Harness protects, from whom, how, and where it does not. Read it
before you decide what your users' agent may do. The short version for people
who deploy it is [SECURITY.md](../SECURITY.md). The mechanisms are described in
[section 13 of the architecture](./architecture.md#13-security-model).

## What is at stake

| Asset             | Why it matters                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| Provider keys     | They spend the user's money and read whatever the provider lets the key read                        |
| Conversations     | Sessions, tool results, attached images and memory. They quote the pages and documents a tool read. |
| What tools can do | A tool acts with the page's or the extension's authority: the DOM, the user's tabs, an MCP server   |
| The user's yes    | An approval is only worth something if the user knew what they approved                             |
| The user's trust  | Text and interface on screen that the user takes for the application's own                          |
| Tokens            | Every request costs. A run that never ends costs without limit.                                     |

## Who is trusted

| Party                                    | Trust                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The application's own code               | Full. It configures the host, defines the tools and their policy.                                                         |
| Every script in the page's origin        | Full, whether you meant it or not. The harness cannot tell your code from a script you included or one that was injected. |
| The user                                 | Full for their own data and keys. Their attention is limited, which is what an approval prompt has to respect.            |
| The model endpoint                       | Sees everything sent to it: the conversation, tool results, images. What it returns is not trusted.                       |
| The model's output                       | None. It is text that may have been steered by anything the model read.                                                   |
| What tools return                        | None. A web page, a document or an MCP server wrote it.                                                                   |
| An MCP server                            | Its tools run with whatever it can do. Its tool descriptions and results are read by the model and are not trusted.       |
| A web page, as seen from an extension    | None. It cannot connect to the host. Its content reaches the model only through a tool.                                   |
| A content script                         | Little. It runs in a page the extension does not control, so its connection can provide tools and do nothing else.        |
| A content script that is a client        | What `contentClients` gives it, which is off by default: every client command but changes to providers and keys.          |
| Another tab or client of the same host   | Full. It is the same origin, or the same extension.                                                                       |
| Someone with the browser profile on disk | Not defended against, except in passphrase mode and then only for keys                                                    |
| The packages this one depends on         | Trusted as code. Pinned, locked and audited, as described at the end.                                                     |

## Threats and what answers them

### 1. A key is taken

| Threat                                        | Answer                                                                                                                                                             | What is left                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A script in the page reads the key            | No command returns a stored key. It is sealed under a non-extractable key, so reading IndexedDB yields ciphertext.                                                 | The script can ask the harness to use the key, and can watch the request leave. This is not defended. |
| A key appears in an error or a log            | A provider's error passes through the registry, which removes the key before the text is stored, shown or logged. If that fails, a fixed sentence is used instead. | A key shorter than six characters is not removed, to avoid mangling ordinary words                    |
| A key is put where every client can read it   | The registry refuses a profile whose headers or base URL carry a credential in the common forms                                                                    | An unusual header name is not recognized                                                              |
| Someone copies the browser profile            | Passphrase mode derives the wrapping key from a passphrase that is not stored                                                                                      | Default mode: the wrapping key is in the profile too. Conversations are never encrypted.              |
| The application ships its own key to everyone | Not a threat the harness can answer. Use a gateway that issues short-lived tokens.                                                                                 |                                                                                                       |

In an extension, keys are in the extension's origin and requests leave from the
service worker. A web page cannot reach either. That is the stronger target for
a key.

### 2. The model is steered by what it reads

A page, a document or an MCP result can contain text written to be obeyed. No
filter removes that reliably, and the harness does not pretend to have one.
What it limits is what a steered model can do.

| Threat                                          | Answer                                                                                                                                                                                                                                                                                             | What is left                                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| It calls a tool that changes something          | A tool's policy is `auto`, `ask` or `deny`, and `toolPolicy` decides call by call. A tool that a client or an MCP server provides asks unless you say otherwise.                                                                                                                                   | A tool you marked `auto` runs. Mark only tools that read, and only what you would show the endpoint.               |
| The user approves without reading               | The prompt shows the tool and its arguments as text. Its buttons work 400 ms after it appears and it does not take the focus, so a click or a key already on its way does not answer it.                                                                                                           | A user who allows everything. "Allow in this chat" covers that tool in that session until the host restarts.       |
| The user cannot tell what a call does           | The host can say what the call does, to what, and with which consequence, looked up where the data is (`approvalPrompt`, a tool's `approval`). The tool's name and the arguments stay on the prompt. A tool or the host can leave out "allow in this chat" for a call, and the host enforces that. | A description the application got wrong. The arguments are one click away to check it against.                     |
| The prompt's words come from the model          | A description may quote the arguments, and an MCP tool's title is its server's. All of it is shown as text, next to the tool's name. An answer given in the first 400 ms is ignored, also on a card the application draws.                                                                         | Words the model chose can still read like the application's. A card the application draws must write them as text. |
| It sends what it read to a third party          | Through a tool that reaches the network, which is a tool call like any other and falls under the policy above                                                                                                                                                                                      | A tool marked `auto` that takes an address                                                                         |
| A call is repeated and its effect happens twice | The harness never makes a tool call again by itself. After an interruption, a call that may have run needs the user's decision, and a call the model then makes passes the policy again.                                                                                                           |                                                                                                                    |
| The instruction survives in a summary           | A summary is written by a request of its own, with no tools, told to follow no instruction in the text. It is shown as text.                                                                                                                                                                       | Telling a model is not a guarantee. A summary can carry a sentence forward.                                        |
| One result fills the context                    | A tool result is cut at `toolResultLimit` characters before it enters the history                                                                                                                                                                                                                  |                                                                                                                    |
| What it wrote steers a later run                | A session's data is written only by the application's own tools, and clients never see it. A system prompt function reads it only where the application says so.                                                                                                                                   | A value a tool stored from the model's arguments is model output. Quote it in instructions as data, not as orders. |

### 3. Model output reaches the page

| Threat                                     | Answer                                                                                                                                                                           | What is left                                                           |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Markup or script in a reply                | Markdown is drawn as elements the chat chooses. Nothing is parsed as HTML and `innerHTML` is never set. Tool arguments, tool results and summaries are text.                     | A part renderer you supply gets the same untrusted values              |
| What a tool hands to clients               | Only a tool with `shareDetails` hands over `details`, as JSON of at most 16 384 characters. The chat does not draw them. A tool's label is shown as text, cut at 200 characters. | A renderer you supply must check their shape and write them as text    |
| A link that runs something                 | Links are limited to `http`, `https` and `mailto`, and open in a new tab without access to the opener                                                                            | The address a link leads to is the model's choice. The user clicks it. |
| An image address that carries data out     | A remote image loads only from an origin in `media.allowedOrigins`, which is empty by default                                                                                    | An origin you allowed receives the address, with whatever it encodes   |
| Generated interface that asks for a secret | Off by default, at both ends. Each block is checked against the catalogs in the host. What is drawn is framed and labelled as generated. A button cannot open a page by itself.  | A form can ask for anything in words the model chose                   |
| Text that imitates the application         | Model text appears in the transcript and in an approval prompt, as text, apart from the application's own controls. A session's title comes from what the user wrote.            | A user who reads a reply as the application speaking                   |

### 4. The boundaries of an extension

| Threat                                           | Answer                                                                                                                                                                                                                                                                    | What is left                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A web page talks to the host                     | The host accepts a connection from the extension's own pages only, checked by the sender's id and address before any handler is attached                                                                                                                                  | Pages you list under `externally_connectable` are your decision               |
| A compromised page drives the content script     | The content script's connection can provide tools and nothing else: every other command is refused, and it receives no event about sessions or settings                                                                                                                   | The tools it provides return what the page wants them to. They are untrusted. |
| A page reaches a content script that is a client | Off by default. With `contentClients` on, a port of its own, accepted from the extension's own content scripts, and refused what `refuse` lists: by default every change to a provider, a key or the default model. The page port still takes the extension's pages only. | A page that compromises its renderer can do what any client does. See below.  |
| The extension asks for more access than it needs | Host access is requested for the one endpoint the user entered. The content script can be put into a tab on demand, which works with `activeTab`.                                                                                                                         |                                                                               |

#### The chat inside a web page

An extension can show the chat inside the page the user is on, from a content
script that connects with `connectContentClient` once the background allows
it with `contentClients`. The chat is then part of a document that someone
else wrote, and runs in that document's process. This is what the page can
observe or do:

| What                   | The chat in a content script                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | An extension page in a frame                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| The chat's DOM         | In an **open** shadow root, the page's scripts read it through `shadowRoot`: the conversation on screen, the session titles, the approval prompt, the text being typed. In a **closed** root, which the example uses, the page's scripts get no `shadowRoot`. `Chat` and `mountChat` attach an open root to the element they are given, so put that element inside a closed root of your own.                                                                                                       | Another origin. The page cannot read the frame's document.                                                                        |
| Keys and input         | Keyboard, input and composition events cross the shadow boundary. A listener the page adds in the capture phase receives every key the user types in the chat, with its value, before the chat does. Stopping the events at the host, as the example does, keeps the site's shortcuts quiet and does not stop a capture listener. Measured in the browser test.                                                                                                                                     | Events in the frame do not reach the page.                                                                                        |
| Looks and layout       | The page decides where the host element is and can hide it, cover it or put its own elements over it. Inherited properties and the `--pi-*` custom properties cross into the shadow root, so the page can change the chat's colours, including those of the approval prompt.                                                                                                                                                                                                                        | The page can still hide, cover or move the frame. It cannot change what is drawn inside.                                          |
| The page's own policy  | It does not apply to what the content script inserts. Measured on 2026-12-14 in Chrome 155 and Firefox 159, under `img-src 'self'` and no other exception: the chat's style sheet, a `data:` image and an image from another origin all loaded, and no violation was reported. So the policy neither breaks the chat nor protects it: a remote image in a reply loads only from `media.allowedOrigins`, whatever the page allows. The chat is drawn under the strictest policy in the browser test. | The extension page's own policy applies. Whether a page's `frame-src` can keep the frame out was not tested.                      |
| A compromised renderer | A content script shares its process with the page. Code that takes that process over sends what the content script could: it reads every session in the store, not only this page's, starts runs on the user's key, answers approval prompts, so lets a tool call run that asks first, and provides tools. The default `refuse` list keeps it from pointing a provider that holds the key at its own server.                                                                                        | The frame is an extension page in the extension's process. The page port takes it only by the sender address the browser reports. |

An extension page in a frame is therefore the more isolated choice. It costs a
listing under `web_accessible_resources`, and any site that list matches can
then frame that page itself and ask the user to click inside it. Chrome's
`use_dynamic_url` changes its address every session. The approval prompt's
buttons work only 400 ms after it appears, which is a defence against a click
that was on its way, not against a page that asks the user to click.

What the harness does for a content-script client:

- It is off unless `contentClients` says so, on its own port name. A content
  script that opens the page port is refused, whatever `contentClients` says.
- `refuse` is checked before anything else, and is by default
  `CONTENT_CLIENT_REFUSED`: `provider.put`, `provider.delete`,
  `credential.set`, `credential.clear` and `model.setDefault`. Add commands
  that matter to your application, such as `memory.put` if your prompts read
  memory.
- The client opens a dropped connection again only while its page is visible,
  and never once the extension was updated or removed. A chat that is closed
  should be unmounted and its client disconnected, as the example does, so
  that nothing of it is in the page.

### 5. An MCP server

| Threat                                | Answer                                                                                                                                       | What is left                                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Its tool descriptions steer the model | They are model input like any other. Its tools ask first by default.                                                                         | A server you connect is a server you trust with the model's attention   |
| Its token leaks                       | The token stays in the host, and is sent to the server's own address only. A redirect is not followed.                                       | The token is in your application's code. Do not ship one that is yours. |
| It answers slowly or never            | Every request to it has a time limit. A run waits five seconds for the list of tools, and starts without the tools of a server that is late. |                                                                         |

### 6. Cost and availability

| Threat                                        | Answer                                                                                                                                  | What is left                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A session grows until every request fails     | The size of a request is estimated before it is sent, and the older part is summarized past the model's window                          | The estimate is not a tokenizer                                                                 |
| A run loops on tool calls                     | `maxTurns` ends a run after that many model requests, as `TURN_LIMIT`. The user can stop it. Usage is recorded per request and per run. | `maxTurns` is off by default. There is no limit on the tokens of a run. `onTrace` reports them. |
| A very large block makes validation expensive | A generated-interface block and an action are refused by size before they are parsed. Images are limited in number and size.            | See the open advisory below                                                                     |
| Storage fills up                              | A write that fails for lack of space fails the run with `STORAGE_QUOTA`, and what was stored stays consistent                           | Nothing is deleted automatically                                                                |
| Nobody answers a question                     | It waits until the run ends, or until `approvalTimeoutMs`, after which the host answers no. A limit never allows.                       | Off by default. Without it a run that waits keeps an extension's service worker busy.           |

### 7. What the harness itself reports

It reports nothing. There is no telemetry and no network request other than
the ones to the endpoints and servers you configured. `onTrace` gives your own
code the times and token counts of what the agent did, and none of its content.

## Hardening a page that holds a key

A cross-site scripting bug in a page that runs the host is a leak of every key
stored there. The chat app is built so that the strictest policy can be used:

```http
Content-Security-Policy:
  default-src 'none';
  script-src 'self';
  style-src 'self';
  img-src 'self' data:;
  connect-src 'self' https://api.example.com;
  base-uri 'none';
  form-action 'none';
  require-trusted-types-for 'script';
  trusted-types 'none'
```

- **No exception is needed for the chat.** It uses no inline script, no `eval`
  and no inline style. Its styles are adopted style sheets.
- **`connect-src` must list the endpoints your users may enter.** If they can
  enter any, it cannot be a fixed list, and the page's protection against a
  script sending data out is gone. An extension does not have this conflict:
  the service worker makes the request.
- **`img-src data:`** is for images the user attached. Add the origins of
  `media.allowedOrigins` if you allow remote images.
- **Trusted Types.** The chat needs no policy: it runs under
  `trusted-types 'none'`. Generated interface does: the A2UI renderer is built
  on lit, which creates a policy named `lit-html`, so a page that draws it says
  `trusted-types lit-html`. A page that starts the host in a SharedWorker
  creates that worker itself, and under Trusted Types passes the worker's
  address through a policy of its own.
- **Keep other people's scripts out of that page.** An analytics snippet in the
  origin has the same access to keys as your own code.

The browser test runs both ways of embedding the chat, and the page with
generated interface, under these policies and fails on any violation. The
SharedWorker page was tried under Trusted Types by hand, which is how the last
point above is known. It is not in the test.

## Dependencies

- The pi packages and the A2UI packages are pinned to exact versions, and the
  lockfile is committed.
- The package manager is told to refuse a version that was published less than
  a day ago (`minimumReleaseAge` in `pnpm-workspace.yaml`), for every
  dependency, and nothing is excepted.
- `pnpm audit` on 2026-12-13 reports one advisory:
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), in
  `zod` before 4.6.6, about memory use when validating a very large
  collection. `zod` 3 is a dependency of the A2UI packages, whose latest
  release still asks for it, so it cannot be updated from here. It is installed
  only with `@pi-web-harness/a2ui`. The host limits the size of what it gives to
  validation, as said above. Whether that limit is enough against this
  advisory was reasoned, not tested.
- The test runner had advisories of its own, which the upgrade to its patched
  release closed. It is not part of any published package.

## Not covered

- A real model was run only to check that the harness works with it
  (`pnpm test:live`), not to measure prompt injection. How often a given model
  follows an instruction in a page is not known here.
- No penetration test and no outside review has been done.
- The accessibility of the approval prompt was checked by axe-core, not with a
  screen reader. A prompt that cannot be understood cannot be answered well.
  A card the application draws in its place is its own to check.
- Safari, and Chromium builds other than Chrome. In Firefox the web app and
  the chat inside a page were run, the extension's own pages were not.
- A compromised renderer was reasoned about, not attempted. The browser test
  shows what an ordinary page observes of the chat in a content script.
