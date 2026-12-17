# @pi-web/ui-react

The chat app as a React component, the parts it is made of, and the hooks under
them. Everything here works the same on the web and in an extension, because it
only depends on `@pi-web/client`.

```tsx
import { Chat } from "@pi-web/ui-react";

function Assistant({ client }) {
  return <Chat client={client} layout="floating" />;
}
```

That is the whole window: a list of sessions, a transcript with Markdown, code,
thinking and tool calls, a composer with a model picker, and the settings where
the user adds a model provider. It renders into a shadow root, so your styles
do not change it and its styles do not change your page. It uses your
application's React. For an application without React, see
[`@pi-web/chat`](../chat).

## Options

| Prop            | Default    | Meaning                                                                                                                                         |
| --------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `client`        | required   | A harness client: `harness.client`, or `connectExtensionClient()` in an extension page                                                          |
| `layout`        | `"inline"` | `"inline"` fills the element it is in, which needs a height. `"floating"` is a button in the corner that opens a window.                        |
| `locale`        | `"auto"`   | `"en"`, `"zh-CN"`, or `"auto"` to follow the browser                                                                                            |
| `messages`      |            | Replacements for single labels, by key. See `en` for the keys.                                                                                  |
| `theme`         | `"auto"`   | `"light"`, `"dark"`, or `"auto"` to follow the system                                                                                           |
| `features`      | all on     | `{ sessions, settings, modelPicker, attachments, launcher }`. Set one to `false` to hide it. `thinking: true` adds a choice of reasoning level. |
| `renderers`     |            | Your own drawing of a kind of part, of one tool's calls, or of the question before a call                                                       |
| `slots`         |            | Your own content in fixed places: `emptyState`, `afterAnswer`, `headerActions`. See below.                                                      |
| `suggestions`   |            | Buttons in an empty conversation, `{ label, text?, onSelect? }`. Each sends its `text`, or its label, as the user's message.                    |
| `media`         |            | `{ allowedOrigins }`. Images in replies load from these origins only. Others are shown as links.                                                |
| `a2ui`          | off        | A renderer from `createA2uiRenderer()` of [`@pi-web/a2ui/react`](../a2ui). The model may then answer with interface.                            |
| `defaultOpen`   | `false`    | Floating layout: start with the window open                                                                                                     |
| `onOpenChange`  |            | Floating layout: called when the window opens or closes                                                                                         |
| `onStateChange` |            | Called with `{ sessionId, status, waiting }` when the chat starts or ends a run, or waits for the user's answer to a tool's question            |
| `providerKinds` | both       | The endpoint kinds the settings offer. Match what the host registered.                                                                          |
| `requestAccess` |            | Called with the base URL when the user saves a provider. An extension passes `requestEndpointPermission`.                                       |
| `className`     |            | A class for the element that holds the chat, to size and place it                                                                               |
| `nonce`         |            | A Content Security Policy nonce, needed only in a browser without constructable stylesheets                                                     |

A ref gives a handle: `open()`, `close()`, `send(text)`, `newSession()` and
`select(sessionId)`.

```tsx
const chat = useRef<ChatHandle>(null);

<button onClick={() => chat.current?.send("Summarize this page")}>Summarize</button>
<Chat ref={chat} client={client} layout="floating" />
```

## Making it yours

**Colours, type and shape** are CSS custom properties. Set them on the chat's
element or on any ancestor.

```css
.assistant {
  height: 36rem;
  --pi-color-accent: #7a3fb1;
  --pi-color-accent-dark: #c9a3f0;
  --pi-radius: 14px;
  --pi-font: "Inter", system-ui, sans-serif;
}
```

| Custom property                                                                  | Sets                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `--pi-color-bg`, `--pi-color-surface`                                            | The window, and its header and sidebar                       |
| `--pi-color-text`, `--pi-color-muted`, `--pi-color-border`                       | Text, secondary text and lines                               |
| `--pi-color-accent`, `--pi-color-on-accent`                                      | Buttons, links and focus rings, and the text on the accent   |
| `--pi-color-danger`                                                              | Errors and destructive actions                               |
| `--pi-color-user`, `--pi-color-code`                                             | The user's messages, and code blocks                         |
| `--pi-color-token-string`, `--pi-color-token-number`, `--pi-color-token-keyword` | Code highlighting                                            |
| `--pi-font`, `--pi-font-mono`, `--pi-font-size`, `--pi-radius`                   | Type and corner radius                                       |
| `--pi-z-index`                                                                   | The stacking order of the floating window                    |
| `--pi-max-height`                                                                | How tall an inline chat grows in an element without a height |

Every colour has a twin for the dark theme, with `-dark` at the end of its
name. For anything the properties do not cover, `::part()` reaches `launcher`,
`window`, `header`, `sidebar`, `transcript` and `composer`. While a run is
going the launcher is also `launcher-busy`, and while a tool's question waits
for the user it is also `launcher-waiting`.

**Labels** come from a catalog in English and Simplified Chinese. Replace any
of them by key, or pass all of them to add a language.

```tsx
<Chat
  client={client}
  messages={{ "chat.empty": "Ask about this document." }}
/>;
```

**Your own tool cards.** A renderer receives the call and, once there is one,
its result. Both are model output or page content: show them as text.
`waiting` is true while the call waits for the user's answer to its approval
prompt. `call.status` can already say `running` then: the call has not run.

```tsx
function DocumentCard({ result, waiting }: ToolProps) {
  if (waiting) return <p>Waiting for your answer</p>;
  return <p>{result ? `Read ${result.text.length} characters` : "Reading…"}</p>;
}

<Chat client={client} renderers={{ tools: { read_document: DocumentCard } }} />;
```

`call.label` is what the host calls the tool, when that is not its name: the
default card shows it. `result.details` is a JSON value the tool handed to
clients, when the host tool has `shareDetails: true`, such as the ids of the
bookmarks it found. It is untrusted like the rest: check its shape before you
use it.

```tsx
function SearchCard({ result }: ToolProps) {
  const ids = (result?.details as { ids?: unknown } | undefined)?.ids;
  if (!Array.isArray(ids)) return <p>{result ? result.text : "Searching…"}</p>;
  return <p>Found {ids.length} bookmarks</p>;
}
```

`renderers` also takes `text`, `thinking` and `toolCall`, which draws every
tool call that has no renderer of its own.

**Your own approval card.** `renderers.approval` draws the question before a
tool call in place of the default prompt. It gets the `approval`, with the
host's `title`, `target`, `description`, `destructive`, `remember` and
`expiresAt` when it sent them, and `armed` and `decide`. `decide` does nothing
while `armed` is false: for the first 400 ms, and once it was answered. Write
every text as text, offer "allow in this chat" only when `approval.remember` is
not `false`, and do not move the focus into the card.

```tsx
function ApprovalCard({ approval, armed, decide }: ApprovalProps) {
  return (
    <div>
      <strong>{approval.title ?? approval.tool}</strong>
      {approval.target && <p>{approval.target}</p>}
      {approval.description && <p>{approval.description}</p>}
      <button disabled={!armed} onClick={() => decide("allow")}>
        Allow
      </button>
      <button disabled={!armed} onClick={() => decide("deny")}>
        Don't allow
      </button>
    </div>
  );
}

<Chat client={client} renderers={{ approval: ApprovalCard }} />;
```

**Your own content in fixed places.** `slots` takes a component for each
place, and `suggestions` the buttons of an empty conversation.

| Slot            | Where                                                                   | Gets                                           |
| --------------- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| `emptyState`    | An empty conversation, in place of the note. The suggestions follow it. | `sessionId`, `status`, `waiting`, `send(text)` |
| `afterAnswer`   | Below each answer, once its run has ended                               | `message`, `turn`, `latest`, `send(text)`      |
| `headerActions` | The header, before the chat's own buttons. Not on the settings page.    | `sessionId`, `status`, `waiting`, `send(text)` |

The answer is the last assistant message of a run. `turn` holds the messages
from the user's input to that answer, with every tool call and its result: it
is where you find what your tools returned. Both are model output or page
content, so write them as text. `latest` is true for the newest answer. A slot
is drawn again only when what it is given changed.

```tsx
function Sources({ turn }: AnswerSlotProps) {
  const pages = turn
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "tool-result" && part.name === "search")
    .flatMap((part) => JSON.parse(part.text) as { url: string }[]);
  if (!pages.length) return null;
  return (
    <ul part="sources">
      {pages.map((page) => (
        <li key={page.url}>{page.url}</li>
      ))}
    </ul>
  );
}

// Defined once, outside the component, so the chat keeps what it drew.
const slots = { afterAnswer: Sources };

<Chat
  client={client}
  slots={slots}
  suggestions={[
    { label: "Summarize this page" },
    { label: "Settings", onSelect: () => openSettings() },
  ]}
/>;
```

The slots are inside the chat's shadow root, so your page's style sheets do
not reach them. Give your elements a `part` name and style them from the page
with `::part()`, as `#assistant::part(sources)`. The chat's custom properties
reach them as well.

**Your own launcher.** `features.launcher: false` leaves out the floating
layout's corner button. Open the window with the handle, follow
`onOpenChange` to give the focus back to your own control when it closes, and
follow `onStateChange` to show that the chat is busy or waits for an answer.

## What it does with model output

A reply is untrusted. So is a tool result, which may quote a web page.

- Markdown becomes elements the renderer chooses. Raw HTML in a reply is shown
  as text. Nothing is ever set as `innerHTML`.
- Links open in a new tab, and only `http`, `https` and `mailto` addresses are
  links at all.
- A remote image loads only from an origin in `media.allowedOrigins`, because
  loading an image address tells its server whatever the address contains.
- Tool arguments and results are shown as preformatted text.
- A tool call that waits for the user is shown with what the host says about
  it (its title, target and consequence), the tool's name and its arguments,
  all as text: the host's words may quote the model. With a target or a
  consequence the arguments sit behind a disclosure. The buttons work a moment
  after the question appears, and the question does not take the focus, so a
  click or a key that was already on its way cannot answer it. A destructive
  call has a yes that looks like it, and the prompt leaves out "allow in this
  chat" when the host does, and says when the host will answer no by itself.
- An image the user attached is one of four image types, checked when it is
  sent and again when it is read back, and drawn by an `<img>` from a `data:`
  address. A Content Security Policy has to allow `img-src data:` for it.
- The summary of a long conversation is shown as text.
- Generated interface is drawn only with the `a2ui` option, by a renderer that
  has rules of its own for media and links. Without the option a part that
  holds interface is replaced by a line saying so.

## Parts and hooks

| Export                                                     | Purpose                                                                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `Chat`                                                     | The whole chat app, in a shadow root                                                                                      |
| `ChatView`, `chatRoot`, `adoptChatStyles`                  | The chat without its shadow root, and the two functions that prepare one. For a host that provides the root.              |
| `Transcript`, `Composer`, `SessionList`                    | The parts of the chat. They need the chat's styles, so use them inside a root prepared with `chatRoot`.                   |
| `ProviderSettings`                                         | Add a provider, store its key, test the connection, pick the default model. Also usable on a page of its own.             |
| `useSessions(client)`                                      | The list of sessions, kept current from the host's events, a page at a time                                               |
| `useChat(client, sessionId)`                               | One conversation: `session`, `status`, `running`, `canSend`, `send`, `resume`, `cancel`, `error`, `approvals`, `decide`   |
| `Approvals`, `ApprovalProps`                               | The questions a run asks before it uses a tool. `Chat` shows it above the composer. `renderer` replaces the default card. |
| `ResumeRun`                                                | The offer to go on after an interrupted run, with a choice for each tool call whose outcome is unknown                    |
| `readImage(file)`, `DraftImage`                            | Turn a chosen file into an image for `Composer` and `send`                                                                |
| `useSession(client, sessionId)`                            | Follow one session. Returns `{ session, deleted, error }`. Unchanged messages keep their identity.                        |
| `useProviders(client)`                                     | The providers the user configured. `status` is `"unavailable"` on a host with one fixed model.                            |
| `useModels(client)`                                        | The models a run can name, and `defaultModel`                                                                             |
| `useHostInfo(client)`                                      | The host's protocol versions and capabilities                                                                             |
| `en`, `zhCN`, `createTranslator`, `TextContext`, `useText` | The message catalog, and how a component of your own reads it                                                             |
| `provider-settings.css`                                    | The style sheet for a `ProviderSettings` that you place outside the chat. The chat itself needs none.                     |

The model picker appears when the host has models to choose from. It follows
the model of the session's last run until the user picks another. The settings
appear when the host has a provider registry.

What the chat offers follows what the host can do, which it reads from
`hello`:

- **During a run** the composer stays open on a host with `steering`. What the
  user sends joins the run. The stop button is next to the send button.
- **After an interruption**, on a host with `resume`, the chat offers to go on.
  A tool call that was running when the run stopped gets two choices, run it
  again or treat it as failed. Neither is chosen in advance, and the button
  works once each call has one.
- **Images** can be chosen or pasted on a host with `images`, when the model of
  the next message reads images. They are shown before they are sent and can be
  taken away again. A message needs text as well.
- **A long conversation** that was summarized for the model shows a line where
  that happened, with the summary behind it. Every message stays on screen.

## Limits

- `Chat` needs a browser. On a server it renders an empty element.
- The floating window is positioned against the viewport. An ancestor with a
  CSS transform captures it, so mount a floating chat outside such elements.
- Markdown is a subset: no footnotes, task lists, math or HTML. Code
  highlighting marks comments, strings, numbers and keywords, without a grammar
  per language.
- Search in the session list goes by title.

The peer range covers React 18 and 19, with React DOM.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md#12-ui) for how the UI is built.
