# @pi-web/chat

The Pi Web Harness chat app for any page. One call, or one custom element,
puts a complete conversation window into an element you provide. The page needs
no framework: this package carries its own React.

A React application should use `Chat` from
[`@pi-web/ui-react`](../ui-react) instead. It is the same chat, on the React
the application already has.

```ts
import { mountChat } from "@pi-web/chat";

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
  import "@pi-web/chat/element"; // registers <pi-web-chat>
  const chat = document.querySelector("pi-web-chat");
  chat.client = client; // an object, so a property and not an attribute
  chat.options = { features: { settings: false } };
  chat.addEventListener("pi-open-change", (event) => console.log(event.detail.open));
</script>
```

## What you get

| API                                | Purpose                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `mountChat(element, options)`      | Mount the chat in a shadow root on `element`. Returns a handle.                                        |
| handle                             | `open()`, `close()`, `send(text)`, `newSession()`, `select(sessionId)`, `update(options)`, `unmount()` |
| `@pi-web/chat/element`             | Importing it registers `<pi-web-chat>`                                                                 |
| `defineChatElement(tag?)`          | Register the element yourself, under another name if you like                                          |
| `<pi-web-chat>` attributes         | `layout`, `locale`, `theme`, and `open`, which a floating chat keeps in step with its window           |
| `<pi-web-chat>` properties         | `client`, and `options` for everything an attribute cannot hold                                        |
| `<pi-web-chat>` methods and events | The handle's methods, and `pi-open-change` with `detail.open`                                          |

The options are those of `Chat`, described in
[`@pi-web/ui-react`](../ui-react#options): `layout`, `locale`, `messages`,
`theme`, `features`, `media`, `defaultOpen`, `onOpenChange`, `providerKinds`
and `requestAccess`. The custom properties and parts for theming are the same
too.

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

## Good to know

- **Styles stay apart.** The chat lives in a shadow root. A page's stylesheet
  does not change it, and it adds no stylesheet to the page.
- **It needs no exception from a Content Security Policy.** No inline script,
  no `eval`, no inline style. It runs under
  `script-src 'self'; style-src 'self'`.
- **Size.** The first load is about 85 kB gzipped, of which about 60 kB is
  React DOM. Reply formatting, code highlighting and the settings load when
  they are first needed. A budget in CI keeps it there.
- **The element it is mounted on decides its size.** Give an inline chat's
  element a height.
- **Generated interface is an entry of its own.** `createA2uiRenderer` from
  `@pi-web/chat/a2ui` is the renderer of [`@pi-web/a2ui`](../a2ui), built
  against the React in this package. Pass its result as `a2ui`. It adds about
  144 kB gzipped, and only to a page that imports it.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md#122-the-chat-app) for the design.
