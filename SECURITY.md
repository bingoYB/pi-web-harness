# Security

## Reporting a vulnerability

Please report security issues privately through GitHub: open the repository's
**Security** tab and choose **Report a vulnerability**. Do not open a public
issue for a suspected vulnerability.

Include what you found, how to reproduce it and which target it affects: web
application, browser extension or both.

## What you should know before deploying

Pi Web Harness runs an agent in the browser and calls a model endpoint from
there. That has consequences worth stating plainly.

**A key the browser can use is a key the page can use.** When a web page calls a
model endpoint directly, the credential is within reach of every script running
in that page's origin. Direct access is appropriate when the key belongs to the
person using the application. Never ship a key that belongs to you or your
organization to other people's browsers. Use a gateway that issues short-lived
tokens instead.

**Stored keys are encrypted, and that has limits.** The provider registry seals
each key in IndexedDB under a non-extractable wrapping key, and no SDK call
returns a stored key. This keeps keys out of storage inspectors and out of
anything that exports the database. It does not protect a key from script
running in the same origin, which can ask the harness to use it. It does not
protect a key from someone who can read the browser profile, because the
wrapping key is stored there too. Passphrase mode addresses the second and not
the first.

**Protect the page that holds the key.** Use a strict Content Security Policy,
keep third-party scripts out of that page, and treat a cross-site scripting bug
there as a credential leak. A strict `connect-src` must still allow the
endpoints your users enter. The chat app needs no exception in such a policy,
and runs with Trusted Types required. The policy to start from is in the
[threat model](./docs/threat-model.md#hardening-a-page-that-holds-a-key).

**Extensions isolate better than pages.** In an extension the host runs in the
service worker, and only the extension's own pages can connect to it. Web pages
cannot, and content scripts cannot unless the extension says so. Keys live in
the extension's origin, and the extension asks for host access to one endpoint
at a time.

**Conversations at rest are not encrypted.** Sessions, memory and provider
profiles are stored in IndexedDB under the page's or the extension's origin.
A session includes the arguments and results of its tool calls, which may quote
the pages a tool read. Anyone with access to the browser profile can read them.
Deleting a session removes its records from that database.

**Request headers in a profile are not secret.** Every client of the host can
read a provider profile. Store a key as the provider's credential, never in a
header or in the base URL. The registry refuses the common cases.

**The chat app shows model output as text, never as markup.** A reply, a tool
argument and a tool result are untrusted: a model wrote them, or a web page a
tool read. The chat app draws Markdown from elements it chooses and never sets
`innerHTML`, so raw HTML in a reply is shown as text. Links are limited to
`http`, `https` and `mailto` and open in a new tab. A remote image loads only
from an origin the application listed in `media.allowedOrigins`, because
loading an image address sends whatever the address contains to its server. A
part renderer that an application supplies receives the same untrusted values
and has to treat them the same way.

**Generated interface is model output too, and it is off by default.** With
A2UI turned on, the model describes forms and buttons, and the model may have
read a page that tries to steer it. The host checks every block against the
catalogs and drops what is not valid, so a client never draws it. What is drawn
sits in the transcript in a frame labelled as generated. Its images, video and
audio load only from origins in the renderer's `media.allowedOrigins`, and by
default the model is not taught those components at all. A button cannot open a
page: `openUrl` shows the address, limited to `http` and `https`, and the user
opens it or not. Pressing a button does one thing, which is to start a run with
that action as its input. A surface can still ask the user for anything, in
words the model chose. Do not turn generated interface on where a user would
take such a request for the application's own. Each catalog you add, and each
component and function in it, is a capability you give the model.

**The chat app needs no exception in your Content Security Policy.** It uses no
inline script, no `eval` and no inline style, and runs under
`script-src 'self'; style-src 'self'`. To draw the images a user attached it
needs `img-src data:`.

**An interrupted tool call is never repeated for the user.** A tool that was
running when its host disappeared may or may not have taken effect. The harness
marks it `unknown` and does not run it again. Going on after the interruption
needs the user's decision for each such call, and a call the model then makes
passes the tool policy like any other.

**A summary is model output.** When a session outgrows the model's context
window, the model summarizes its first part, and reads the summary from then
on. The summary is written from whatever the session contained, including text
that tools returned from pages. The model is told to follow no instruction in
it. That is a request, not a guarantee, and it is one more reason to ask before
a tool that changes anything. The chat shows a summary as text.

**Attached images are stored unencrypted, like the conversation.** An input
takes PNG, JPEG, GIF and WebP, and the host limits their number and size. They
are stored in IndexedDB with the session, sent to the model's endpoint with
every request until they are summarized away, and deleted with the session.

**A SharedWorker host serves every tab of the origin.** Each page of the origin
is a full client of it, as it is of a host in the page. Nothing changes about
who can reach a key: script in the origin can.

**Tool input comes from the model, and model input can come from a page.** Text
that a tool reads from a web page, or gets from an MCP server, may try to
instruct the agent. Give a tool that changes anything `policy: "ask"`, or decide
in `toolPolicy`, so that the user sees the call and its arguments before it
runs. That does not depend on the model behaving well. A tool that a client
provides and a tool of an MCP server ask by default. `"auto"` is for tools that
only read, and for servers you run yourself. A tool also checks its own
arguments before it acts on them: a schema says what the model should write,
not what it wrote.

**Tell the user what a call does, and let them check it.** Describe a call
with `approvalPrompt` on the host, or `approval` on a tool: what it does, what
it acts on, what happens. The host can look up what the model's ids point at,
which the chat cannot. The description may quote what the model wrote, so the
chat shows it as text, next to the tool's name and the arguments. A card you
draw with `renderers.approval` must do the same, and must not take the focus.
For a call that should be asked about every time, say `remember: false`: the
host then never allows that tool for the rest of the chat from that answer.
`approvalTimeoutMs` makes the host answer no when nobody answers in time. It
never allows.

**A content script can provide tools and nothing else.** It runs in a process
that the page can influence, so the extension host treats it as the least
trusted part of the extension. It is refused unless `contentTools` is on. Its
connection is then refused every command but tool provision, receives no
session and no setting, and is opened only when the background invites it. What
its tools return is page content.

**The chat inside a web page is part of that page.** With `contentClients` on,
a content script can be a client and show the chat in the page. That is off by
default, and even then a content script may not change a provider, a key or the
default model unless the extension allows it. Know what it costs before you
turn it on. The page's scripts can read an open shadow root, so put the chat
in a closed one. A listener the page adds in the capture phase receives every
key the user types in the chat. The page decides where the chat is and can
cover it, and its custom properties reach into it. The page's Content Security
Policy does not apply to the chat, so it protects nothing there. And a page
that compromises its renderer can do what the content script can: read every
session, run the agent on the user's key and answer its approval prompts. An
extension page in a frame is the more isolated choice. The
[threat model](./docs/threat-model.md#the-chat-inside-a-web-page) compares
the two.

**An MCP server is someone else's code, speaking to your model.** The
descriptions of its tools and the results of its calls are read by the model.
Its token is set in your code, stays in the host, is returned by no command and
is not carried over a redirect. Do not ship your own token to other people's
browsers, for the same reason as a provider key.

**The harness reports nothing.** It has no telemetry, and makes no request
other than to the endpoints and servers you configured. The `onTrace` hook
gives your own code times, outcomes and token counts, and no content.

**One advisory is open in a dependency.** `zod` 3, which the A2UI packages
need, has an advisory about memory use when a very large collection is
validated
([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).
It is installed only with `@pi-web-harness/a2ui`, and the host refuses an oversized
block before it is validated. Whether that is enough was reasoned, not tested.

What is protected, from whom, and what is not, is written out in the
[threat model](./docs/threat-model.md). The trust boundaries in the code are
described in [docs/architecture.md](./docs/architecture.md#13-security-model).
