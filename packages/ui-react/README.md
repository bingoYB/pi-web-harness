# @pi-web-harness/ui-react

The chat app as a React component, the parts it is made of, and the hooks under
them. Everything here works the same on the web and in an extension, because it
only depends on `@pi-web-harness/client`.

```tsx
import { Chat } from "@pi-web-harness/ui-react";

function Assistant({ client }) {
  return <Chat client={client} layout="floating" />;
}
```

That is the whole window: a list of sessions, a transcript with Markdown, code,
thinking and tool calls, a composer with a model picker, and the settings where
the user adds a model provider. It renders into a shadow root, so your styles
do not change it and its styles do not change your page. It uses your
application's React. For an application without React, see
[`@pi-web-harness/chat`](../chat).

## What it looks like

These are the chat in Pi Toolbox, the [web example](../../examples/web). The
site sets the note, suggestions and placeholder of an empty conversation, and
adds a "Tools used" line and a close button through `slots`. Everything else is
the chat's own default look.

<table>
  <tr valign="top">
    <td width="33%"><img src="../../docs/images/chat-empty.en.webp" width="260" alt="An empty conversation: a header with a menu button, the title Assistant, the status Ready, and buttons to close, start a new chat and open the settings; in the middle, the site's note on what the assistant can do and two rounded suggestion buttons; at the bottom, the composer in a rounded box with an image button and a round send button."></td>
    <td width="33%"><img src="../../docs/images/chat-conversation.en.webp" width="260" alt="A conversation: the user's question in a blue bubble on the right; on the left, grey bubbles for a read_tool call marked Done and for an answer in Markdown with a heading, a list, inline code and a code block with a Copy button; then the token counts of the run."></td>
    <td width="33%"><img src="../../docs/images/chat-approval.en.webp" width="260" alt="A tool call waiting for the user: the set_input call is marked Waiting for your answer, and a question titled Allow “Replace the input”? names the tool, the target and the consequence, keeps the arguments behind a disclosure, and offers Allow, filled red as a destructive action, and Don't allow, on a pale red card. The composer offers a round stop button while the run goes on."></td>
  </tr>
  <tr valign="top">
    <td>An empty conversation, with suggestions</td>
    <td>A tool call, and an answer in Markdown</td>
    <td>The question before a tool changes the page</td>
  </tr>
  <tr valign="top">
    <td><img src="../../docs/images/chat-dark.en.webp" width="260" alt="The same kind of conversation in the dark theme: a question about a colour's contrast in a blue bubble, a read_tool call and an answer in dark grey bubbles, with a list and a code block of colour values."></td>
    <td><img src="../../docs/images/chat-restyled.en.webp" width="260" alt="The conversation of the second picture with a purple accent, which the user's bubble, links and send button take, a violet tint on the assistant's bubbles and smaller corners."></td>
    <td><img src="../../docs/images/toolbox-settings.en.webp" width="260" alt="The settings: a provider named Example at https://api.example.com/v1, OpenAI compatible, key saved, two models found by the connection test, and what the first of them can do."></td>
  </tr>
  <tr valign="top">
    <td>The dark theme</td>
    <td>The tokens of the example under <a href="#making-it-yours">Making it yours</a></td>
    <td>The settings, where the user adds a provider</td>
  </tr>
</table>

## Options

| Prop            | Default          | Meaning                                                                                                                                         |
| --------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `client`        | required         | A harness client: `harness.client`, or `connectExtensionClient()` in an extension page                                                          |
| `layout`        | `"inline"`       | `"inline"` fills the element it is in, which needs a height. `"floating"` is a button in the corner that opens a window.                        |
| `locale`        | `"auto"`         | `"en"`, `"zh-CN"`, or `"auto"` to follow the browser                                                                                            |
| `labels`        |                  | Replacements for single labels, by key. See `en` for the keys.                                                                                  |
| `theme`         | `"auto"`         | `"light"`, `"dark"`, or `"auto"` to follow the system                                                                                           |
| `tokens`        |                  | Design tokens: colours, type, radius, spacing and sizes. See [Making it yours](#making-it-yours).                                               |
| `features`      | all on           | `{ sessions, settings, modelPicker, attachments, launcher }`. Set one to `false` to hide it. `thinking: true` adds a choice of reasoning level. |
| `renderers`     |                  | Your own drawing of a kind of part, of one tool's calls, or of the question before a call                                                       |
| `slots`         |                  | Your own content in fixed places: `emptyState`, `afterAnswer`, `headerActions`. See below.                                                      |
| `styles`        |                  | Your own CSS for what `slots` and `renderers` draw, each piece in a shadow root of its own. See [Your own CSS](#making-it-yours).               |
| `suggestions`   |                  | Buttons in an empty conversation, `{ label, text?, onSelect? }`. Each sends its `text`, or its label, as the user's message.                    |
| `media`         |                  | `{ allowedOrigins }`. Images in replies load from these origins only. Others are shown as links.                                                |
| `a2ui`          | off              | A renderer from `createA2uiRenderer()` of [`@pi-web-harness/a2ui/react`](../a2ui). The model may then answer with interface.                    |
| `defaultOpen`   | `false`          | Floating layout: start with the window open                                                                                                     |
| `onOpenChange`  |                  | Floating layout: called when the window opens or closes                                                                                         |
| `onStateChange` |                  | Called with `{ sessionId, status, waiting }` when the chat starts or ends a run, or waits for the user's answer to a tool's question            |
| `providerKinds` | the host's kinds | The endpoint kinds the settings offer: the host's, or both compatible kinds from a host that does not say. Pass a list to offer fewer.          |
| `requestAccess` |                  | Called with the base URL when the user saves a provider. An extension passes `requestEndpointPermission`.                                       |
| `className`     |                  | A class for the element that holds the chat, to size and place it                                                                               |
| `nonce`         |                  | A Content Security Policy nonce, needed only in a browser without constructable stylesheets                                                     |

A ref gives a handle: `open()`, `close()`, `send(text)`, `newSession()` and
`select(sessionId)`.

```tsx
const chat = useRef<ChatHandle>(null);

<button onClick={() => chat.current?.send("Summarize this page")}>Summarize</button>
<Chat ref={chat} client={client} layout="floating" />
```

## Making it yours

**Design tokens** set every colour, size and font of the chat. Pass them with
the `tokens` option, typed as `ChatTokens`, or set them as CSS custom
properties on the chat's element or any ancestor. The token `colorAccent` is
the custom property `--pi-color-accent`, `radiusLarge` is `--pi-radius-large`,
and so on. Where both are set, the option wins.

```tsx
<Chat
  client={client}
  tokens={{
    colorAccent: "#7048e8",
    colorAccentDark: "#b197fc",
    colorAssistant: "#f3f0ff",
    radius: "12px",
  }}
/>;
```

```css
.assistant {
  height: 36rem;
  --pi-color-accent: #7048e8;
  --pi-color-accent-dark: #b197fc;
  --pi-color-assistant: #f3f0ff;
  --pi-radius: 12px;
  --pi-font: "Inter", system-ui, sans-serif;
}
```

A token whose default differs in the dark theme has a twin for it, with `Dark`
at the end of its name, or `-dark` at the end of its custom property. The
colours that are mixed from others follow them: change the accent, and the
user's messages, the selected session and the focus glow change with it.

| Token                                                       | Default, light / dark                                               | Sets                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `colorBg`                                                   | `#ffffff` / `#1a1b1e`                                               | The window, the header and the composer                              |
| `colorSurface`                                              | `#f8f9fa` / `#212226`                                               | The sidebar, code headers and the question before a tool call        |
| `colorHover`                                                | `#f1f3f5` / `#2c2e33`                                               | Buttons and rows under the pointer                                   |
| `colorText`, `colorMuted`                                   | `#212529` / `#e9ecef`, `#666d75` / `#a1a5ab`                        | Text, and secondary text and icons                                   |
| `colorBorder`                                               | `#dee2e6` / `#373a40`                                               | Lines and the borders of fields                                      |
| `colorAccent`, `colorOnAccent`                              | `#1971c2` / `#4dabf7`, `#ffffff` / `#0b1f33`                        | Buttons, links and focus rings, and the text on them                 |
| `colorAccentSoft`                                           | The accent, 10% / 16% into the background                           | The selected session and provider, and the glow of a focused field   |
| `colorUser`, `colorOnUser`                                  | The accent and its text. The dark theme keeps the light accent.     | The user's messages                                                  |
| `colorAssistant`                                            | `#f1f3f5` / `#25262b`                                               | The assistant's messages. `transparent` draws them without a bubble. |
| `colorCode`                                                 | `#ffffff` / `#141517`                                               | Code blocks and a tool call's arguments and result                   |
| `colorDanger`, `colorDangerSoft`                            | `#c92a2a` / `#ff8787`, and that 8% / 12% into the background        | Errors and destructive actions, and what is behind them              |
| `colorTokenString`, `colorTokenNumber`, `colorTokenKeyword` | `#2b7a3b` / `#8ce99a`, `#c2410c` / `#ffc078`, `#7048e8` / `#b197fc` | Code highlighting                                                    |
| `font`, `fontMono`                                          | The system's fonts                                                  | Text and code                                                        |
| `fontSize`, `lineHeight`                                    | `14px`, `1.6`                                                       | The size of text, and the height of its lines                        |
| `radius`                                                    | `8px`                                                               | Buttons, fields and code blocks                                      |
| `radiusSmall`, `radiusLarge`                                | ¾ of `radius`, twice `radius`                                       | Inline code, and messages, cards, the composer and the window        |
| `space`                                                     | `4px`                                                               | The unit of every gap and padding: smaller is denser                 |
| `shadow`                                                    | A soft shadow, darker in the dark theme                             | The floating window, the launcher and the open session list          |
| `sidebarWidth`                                              | `260px`                                                             | The session list                                                     |
| `windowWidth`, `windowHeight`                               | `400px`, `640px`                                                    | The floating window, at most                                         |
| `zIndex`                                                    | `2147483000`                                                        | The stacking order of the floating window                            |
| `maxHeight`                                                 | `100vh`                                                             | How tall an inline chat grows in an element without a height         |

`tokenStyle(tokens)` gives the same custom properties as a style object, for
an element of your own, such as one around a `ProviderSettings`.

For anything the tokens do not cover, `::part()` reaches `launcher`, `window`,
`header`, `sidebar`, `transcript` and `composer`. While a run is going the
launcher is also `launcher-busy`, and while a tool's question waits for the
user it is also `launcher-waiting`.

**Labels** come from a catalog in English and Simplified Chinese. Replace any
of them by key, or pass all of them to add a language.

```tsx
<Chat client={client} labels={{ "chat.empty": "Ask about this document." }} />;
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

**Your own CSS.** `::part()` styles one element, not what is inside it. To
style slots and renderers with your page's CSS, such as Tailwind's, pass it in
`styles`:

```tsx
import appCss from "./app.css?inline";

<Chat client={client} slots={slots} styles={[appCss]} />;
```

Each piece of your content is then drawn in a shadow root of its own that
holds those sheets and nothing of the chat's. They style your content and not
the chat, so a reset such as Tailwind's base layer leaves the chat's lists and
buttons alone, and the chat's rules do not reach your content. What the chat
passes down by inheritance, such as the font and the text colour, and the
`--pi-*` custom properties still arrive. Form controls take the browser's
font unless your CSS says otherwise, as on any page. `::part()` from the page
no longer reaches into them. A string is CSS text without `@import`; a
`CSSStyleSheet` has to belong to the chat's document.

**Following your app's theme.** A token's value can name your own custom
properties, which reach the chat through its shadow root. Set the dark twin as
well, and pass `theme` when your app switches between light and dark itself:

```tsx
const tokens = {
  colorBg: "var(--background)",
  colorBgDark: "var(--background)",
  colorText: "var(--foreground)",
  colorTextDark: "var(--foreground)",
  colorAccent: "var(--primary)",
  colorAccentDark: "var(--primary)",
};

<Chat client={client} tokens={tokens} theme={dark ? "dark" : "light"} />;
```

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

| Export                                                    | Purpose                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `Chat`                                                    | The whole chat app, in a shadow root                                                                                      |
| `ChatView`, `chatRoot`, `adoptChatStyles`                 | The chat without its shadow root, and the two functions that prepare one. For a host that provides the root.              |
| `tokenStyle(tokens)`                                      | The design tokens as custom properties in a style object, for an element of your own                                      |
| `Transcript`, `Composer`, `SessionList`                   | The parts of the chat. They need the chat's styles, so use them inside a root prepared with `chatRoot`.                   |
| `ProviderSettings`                                        | Add a provider, store its key, test the connection, pick the default model. Also usable on a page of its own.             |
| `useSessions(client)`                                     | The list of sessions, kept current from the host's events, a page at a time                                               |
| `useChat(client, sessionId, options?)`                    | One conversation: `session`, `status`, `running`, `canSend`, `send`, `resume`, `cancel`, `error`, `approvals`, `decide`   |
| `Approvals`                                               | The questions a run asks before it uses a tool. `Chat` shows it above the composer. `renderer` replaces the default card. |
| `ResumeRun`                                               | The offer to go on after an interrupted run, with a choice for each tool call whose outcome is unknown                    |
| `readImage(file)`, `DraftImage`                           | Turn a chosen file into an image for `Composer` and `send`                                                                |
| `useSession(client, sessionId)`                           | Follow one session. Returns `{ session, deleted, error }`. Unchanged messages keep their identity.                        |
| `useProviders(client)`                                    | The providers the user configured. `status` is `"unavailable"` on a host with one fixed model.                            |
| `useModels(client)`                                       | The models a run can name, and `defaultModel`                                                                             |
| `useHostInfo(client)`                                     | The host's answer to `hello`: protocol versions, capabilities, the kinds of endpoint it offers                            |
| `Markdown`, `safeLink`, `imageSource`                     | Model output drawn as the chat draws it: no raw HTML, links only to `http`, `https` and `mailto`, allowed images only     |
| `en`, `zhCN`, `catalogs`, `Labels`, `LabelKey`, `Locale`  | The label catalog, one per language, and the types of a language and of its keys                                          |
| `createTranslator`, `Translate`, `TextContext`, `useText` | How a component of your own reads the catalog                                                                             |
| `browserLocale`, `matchLocale`, `localeNames`             | The shipped language that fits the browser or a BCP 47 tag, and each language's name, for a language picker               |
| `provider-settings.css`                                   | The style sheet for a `ProviderSettings` that you place outside the chat. The chat itself needs none.                     |

`Chat`, `Transcript`, `Composer`, `SessionList`, `ProviderSettings`,
`Approvals` and `ResumeRun` export their props as the name and `Props`, such as
`ChatProps`. The types of `Chat`'s options are `ChatOptions`, `ChatFeatures`,
`ChatTokens`, `ChatStyles`, `ChatSlots`, `SlotProps`, `AnswerSlotProps`,
`ChatSuggestion` and `ChatState`, and a ref gives a `ChatHandle`. A renderer
in `PartRenderers` gets `PartProps` or `ToolProps`, over `TextPart`,
`ThinkingPart`, `ToolCallPart` and `ToolResultPart`, and `renderers.approval`
gets `ApprovalProps`. `A2uiRenderer`, `A2uiPartProps` and `A2uiLabels` are
what the `a2ui` option takes.

`useChat` takes `onSession`, called with the id of the session the first
message created, and `a2ui`. `send` and `resume` take options too, and the
hooks and components of one client share one `hello`:

```ts
const chat = useChat(client, sessionId, { onSession: setSessionId });
await chat.send("Compare these two", { model, images, thinkingLevel: "high" });
await chat.resume(decisions, { model });
```

The model picker appears when the host has models to choose from. It follows
the model of the session's last run until the user picks another. The settings
appear when the host has a provider registry, and offer the kinds of endpoint
it reports.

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
