# @pi-web-harness/chat

The Pi Web Harness chat app for any page. One call, or one custom element,
puts a complete conversation window into an element you provide. The page needs
no framework: this package carries its own React.

A React application should use `Chat` from
[`@pi-web-harness/ui-react`](../ui-react) instead. It is the same chat, on the React
the application already has.

```ts
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client, // harness.client, or connectExtensionClient() in an extension page
  layout: "floating", // or "inline", which fills the element
  locale: "en",
});

chat.send("Summarize this page"); // as if the user had typed it
chat.update({ theme: "dark" }); // change options, keep the conversation
chat.unmount();
```

Or as an element:

```html
<pi-web-chat layout="floating" locale="en" theme="auto"></pi-web-chat>

<script type="module">
  import "@pi-web-harness/chat/element"; // registers <pi-web-chat>
  const chat = document.querySelector("pi-web-chat");
  chat.client = client; // an object, so a property and not an attribute
  chat.options = { features: { settings: false } };
  chat.addEventListener("pi-open-change", (event) => console.log(event.detail.open));
</script>
```

## What you get

| API                                | Purpose                                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `mountChat(element, options)`      | Mount the chat in a shadow root on `element`. Returns a handle.                                                           |
| handle                             | `open()`, `close()`, `send(text)`, `newSession()`, `select(sessionId)`, `update(options)`, `unmount()`                    |
| `@pi-web-harness/chat/element`     | Importing it registers `<pi-web-chat>`                                                                                    |
| `defineChatElement(tag?)`          | Register the element yourself, under another name if you like                                                             |
| `<pi-web-chat>` attributes         | `layout`, `locale`, `theme`, and `open`, which a floating chat keeps in step with its window                              |
| `<pi-web-chat>` properties         | `client`, and `options` for everything an attribute cannot hold                                                           |
| `<pi-web-chat>` methods and events | The handle's methods, `pi-open-change` with `detail.open`, and `pi-state-change` with `detail` as `onStateChange` gets it |

The options are those of `Chat`, described in
[`@pi-web-harness/ui-react`](../ui-react#options): `layout`, `locale`, `labels`,
`theme`, `tokens`, `features`, `media`, `styles`, `suggestions`,
`defaultOpen`, `onOpenChange`, `onStateChange`, `providerKinds` and
`requestAccess`.
`renderers` and `slots` are functions that fill an element, described below.
The [design tokens](../ui-react#making-it-yours) and parts are the same too.

## Your own tool cards, without React

A renderer here is a function that fills an element. It is called again when
the part changes, after the function it returned has run. `waiting` is true
while the call waits for the user's answer to its approval prompt, and the
renderer is called again once it is answered.

```ts
mountChat(element, {
  client,
  renderers: {
    tools: {
      read_document(element, { result, waiting }) {
        // The result is page content. Write it as text, never as HTML.
        element.textContent = waiting
          ? "Waiting for your answer"
          : result
            ? `Read ${result.text.length} characters`
            : "Reading…";
      },
    },
  },
});
```

A renderer gets the call with its `label`, when the host has one other than
the tool's name, and the result with the `details` the tool handed to clients,
when it opted in with `shareDetails: true`. `details` is untrusted: check its
shape, and write what it holds with `textContent`.

The question before a tool call is drawn the same way with
`renderers.approval`. It gets `{ approval, armed, decide }` and is called again
when `armed` turns true. `decide` does nothing before that, so a click on its
way cannot answer. Write the approval's texts with `textContent`, and do not
move the focus into the element.

## Your own content in the chat, without React

`slots` puts the page's own content in fixed places, each drawn by a function
that fills an element, as a renderer does. The places and what each is given
are those of [`Chat`](../ui-react#making-it-yours): `emptyState`,
`afterAnswer` below each answer once its run has ended, and `headerActions`. A
slot is called again when what it is given changed, after the function it
returned has run. A control in it that had the focus has it again afterwards.

```ts
mountChat(element, {
  client,
  // Buttons in an empty conversation. Each sends its text as the user's message.
  suggestions: [{ label: "Summarize this page" }],
  slots: {
    afterAnswer(element, { turn }) {
      // What the page's tool returned in this turn. It is page content.
      const read = turn
        .flatMap((message) => message.parts)
        .filter(
          (part) =>
            part.type === "tool-result" && part.name === "read_document",
        );
      if (!read.length) return;
      const note = document.createElement("p");
      note.setAttribute("part", "source");
      note.textContent = `Read ${read.at(-1).text.length} characters of this page`;
      element.append(note);
    },
    headerActions(element, { send }) {
      const button = document.createElement("button");
      button.setAttribute("part", "summarize");
      button.textContent = "Summarize";
      button.addEventListener("click", () => send("Summarize this page"));
      element.append(button);
    },
  },
});
```

The elements are inside the chat's shadow root: style them from the page
through their `part` names, as `#assistant::part(source)`, or pass the page's
own CSS in `styles`, which puts each piece in a shadow root of its own with
that CSS ([details](../ui-react#making-it-yours)). Write every text that comes
from a message with `textContent`.

## Good to know

- **Styles stay apart.** The chat lives in a shadow root. A page's stylesheet
  does not change it, and it adds no stylesheet to the page.
- **It needs no exception from a Content Security Policy.** No inline script,
  no `eval`, no inline style. It runs under
  `script-src 'self'; style-src 'self'`.
- **Size.** The first load is about 91 kB gzipped, of which about 60 kB is
  React DOM. Reply formatting, code highlighting and the settings load when
  they are first needed. CI reports the size of each.
- **The element it is mounted on decides its size.** Give an inline chat's
  element a height.
- **Generated interface is an entry of its own.** `createA2uiRenderer` from
  `@pi-web-harness/chat/a2ui` is the renderer of [`@pi-web-harness/a2ui`](../a2ui), built
  against the React in this package. Pass its result as `a2ui`. It adds about
  144 kB gzipped, and only to a page that imports it.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md#122-the-chat-app) for the design.
