# Guide: plain TypeScript

**English** · [简体中文](./plain-typescript.zh-CN.md)

An agent in a page that uses no framework, or a framework other than React.
There are two ways, and they combine: mount the finished chat, or draw your own
interface from the client's events.

The other guides: [React](./react.md) and [an extension](./extension.md).

## 1. Install

```bash
pnpm add @pi-web-harness/adapter-web @pi-web-harness/model-pi-ai @pi-web-harness/chat
```

`@pi-web-harness/chat` carries its own React, so the page needs none. Leave it out if
you draw everything yourself.

## 2. Start a host

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

const harness = createWebHarness({
  ...createDemoModel(), // Answers offline. See step 5 for a real model.
  databaseName: "my-app-agent",
});
const { client } = harness;
```

## 3. Mount the chat

```html
<div id="assistant" style="height: 600px"></div>
```

```ts
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client,
  layout: "inline", // or "floating": a button in the corner that opens a window
  locale: "en",
});

// The handle is how the page talks to the chat.
chat.send("Summarize this page");
chat.newSession();
```

Or as an element, where a template is all you have:

```html
<pi-web-chat layout="floating" locale="en" theme="dark"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  // What does not fit in an attribute is a property.
  document.querySelector("pi-web-chat").client = client;
</script>
```

The chat lives in a shadow root. Colour, type and radius are set from outside
through custom properties, on the element or any ancestor:

```css
#assistant {
  --pi-color-accent: #7a3fb1;
  --pi-radius: 14px;
}
```

Your own drawing of a tool call is a function that fills an element. It is
called again whenever the part changes. `renderers.approval` draws the
question before a tool call the same way. It is called again when the question
can be answered, with `armed` true; its `decide` does nothing before that.

```ts
mountChat(element, {
  client,
  renderers: {
    tools: {
      read_document(element, { call, result, waiting }) {
        // The arguments and the result are model output and tool output.
        // Write them with `textContent`, never as HTML. `waiting`: the call
        // waits for the user's answer to its approval prompt.
        element.textContent = waiting
          ? "Waiting for your answer"
          : result
            ? "Read the document"
            : "Reading…";
      },
    },
  },
});
```

The page's own content goes in fixed places the same way: `slots` takes
functions that fill an element, for an empty conversation (`emptyState`),
below each answer (`afterAnswer`) and the header (`headerActions`).
`suggestions` are buttons in an empty conversation that send their text.

```ts
mountChat(element, {
  client,
  suggestions: [{ label: "Summarize this page" }],
  slots: {
    headerActions(element, { send, status }) {
      const button = document.createElement("button");
      button.setAttribute("part", "summarize"); // styled with #assistant::part(summarize)
      button.textContent = status === "running" ? "Working…" : "Summarize";
      button.addEventListener("click", () => send("Summarize this page"));
      element.append(button);
    },
  },
});
```

The slot below an answer gets the answer and the messages of its turn, with
your tools' results. They are untrusted: write them with `textContent`.
`<pi-web-chat>` sends `pi-state-change` when a run starts or ends, for a
launcher of the page's own.

## 4. Or draw it yourself

Everything the chat does goes through the client, and so can you.

```ts
const { id: sessionId } = await client.sessions.create();

// Called with the whole session after every change. A message that did not
// change is the same object as before, so compare by identity to skip it.
const unsubscribe = client.sessions.subscribe(sessionId, ({ session }) => {
  render(session.messages);
  stopButton.hidden = session.run?.status !== "running";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const run = await client.runs.start({ sessionId, input: field.value });
  stopButton.onclick = () => client.runs.cancel(run.id);
});
```

`runs.start` also takes `thinkingLevel`, from `"off"` to `"max"`, to ask a
model that reasons to do so in this run. Without it the host's default applies.
What the model thought arrives as `thinking` parts before the answer.

A message has a `role` and a list of `parts`. Draw the kinds you know and
nothing for the rest: a minor release can add a kind.

```ts
function render(messages: Session["messages"]) {
  list.replaceChildren(
    ...messages.map((message) => {
      const item = document.createElement("li");
      item.dataset.role = message.role;
      for (const part of message.parts) {
        if (part.type !== "text") continue;
        const text = document.createElement("p");
        // Model output. `textContent`, not `innerHTML`.
        text.textContent = part.text;
        item.append(text);
      }
      return item;
    }),
  );
}
```

A tool call that waits for the user is on the run:

```ts
for (const approval of session.run?.approvals ?? []) {
  // All of it as text: `title`, `target` and `description` are the host's
  // words, which may quote the model, and `args` is what the model wrote.
  heading.textContent = approval.title ?? approval.tool;
  target.textContent = approval.target ?? "";
  detail.textContent = approval.description ?? "";
  // Keep the buttons disabled for a moment, so a click on its way cannot answer.
  allowButton.onclick = () => client.approvals.resolve(approval.id, "allow");
  denyButton.onclick = () => client.approvals.resolve(approval.id, "deny");
  // Offer "allow in this chat" only when the host does.
  alwaysButton.hidden = approval.remember === false;
}
```

The rest of the client: `sessions.list`, `rename` and `delete`, `providers` and
`models` for the settings, `tasks` for one-off jobs, `memory`, and `hello` for
what the host can do. [docs/api/client.md](../api/client.md) lists every method.

## 5. A real model, and tools

Both are set up where the host is created, and are the same in every kind of
application. The [React guide](./react.md#4-let-users-connect-their-own-model)
shows the provider registry and the tools, and none of that code is React. If
the chat is mounted, its settings page is where a user adds a provider.
Without it, call `client.providers.put`, `client.providers.setCredential` and
`client.models.setDefault` from your own form.

## 6. Before you ship

- **Read the [threat model](../threat-model.md).** The chat needs no exception
  in a Content Security Policy, and runs with Trusted Types required.
- **A run stops when its tab closes**, unless the host is in a SharedWorker.
  See [Long runs and long sessions](../../README.md#long-runs-and-long-sessions).
- **`unsubscribe()`** when a view goes away, and **`harness.dispose()`** when
  the application shuts the agent down.
