# Guide: a React application

**English** · [简体中文](./react.zh-CN.md)

An agent in a React application, from an empty page to your own interface on
the hooks. Every step works without a key: the demo model answers offline.

The other guides: [plain TypeScript](./plain-typescript.md) and
[an extension](./extension.md).

## 1. Install

```bash
pnpm add @pi-web-harness/adapter-web @pi-web-harness/model-pi-ai @pi-web-harness/runtime-host @pi-web-harness/ui-react
```

`react` and `react-dom`, version 18 or 19, are peer dependencies. Keep every
`@pi-web-harness/*` package on the same version.

## 2. Start a host

The host is the agent: it runs the model loop and the tools, and stores the
sessions in IndexedDB. Create one for the whole application, outside of any
component, so that a re-render or React's strict mode does not create a second.

```ts
// agent.ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

export const harness = createWebHarness({
  ...createDemoModel(),
  databaseName: "my-app-agent",
});
export const { client } = harness;
```

`client` is what every component uses. It is the same object whether the host
is in the page, in a SharedWorker or in an extension's service worker, so
nothing below changes when you move the host.

## 3. Show the chat

```tsx
import { Chat } from "@pi-web-harness/ui-react";
import { client } from "./agent";

export function Assistant() {
  // "inline" fills its parent, which needs a height. "floating" is a button
  // in the corner of the page that opens a window.
  return <Chat client={client} layout="floating" />;
}
```

That is the whole chat: sessions, transcript, composer, approvals and settings.
It renders into a shadow root, so your styles do not reach it and its styles do
not reach you. It needs no style sheet import.

## 4. Let users connect their own model

Replace the fixed model with a registry of providers. The chat then shows a
settings page where a user adds an endpoint of a kind you list, and a key. The
registry keeps both in the harness's database.

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

export const harness = createWebHarness({
  databaseName: "my-app-agent",
  models: createProviderRegistry({
    // Only the kinds listed here reach your bundle, and each loads on first use.
    kinds: [openAICompatible, anthropicCompatible],
    // Answers until the user has chosen a model. Leave it out in production.
    fallback: createDemoModel(),
  }),
});
```

`providerKinds` on `Chat` offers fewer kinds than the registry has.

In a web page the endpoint has to allow requests from your origin. The
settings page tests the connection and says which of the possible reasons made
it fail. [compatibility.md](../compatibility.md) lists what was checked.

The key is the user's. Do not ship your own provider key to other people's
browsers: use the gateway setup the README describes under
[Connecting a model](../../README.md#connecting-a-model).

A model reasons before it answers only when it is asked to. Pass
`thinkingLevel` to the harness, such as `"medium"`, for runs that name no level
of their own. Only a model that reasons is asked: one whose profile says
`reasoning: true`, or whose endpoint's model list says it reasons. One the user
adds by id says `false` until the user marks it in the settings, or your code
marks the models it knows to reason with `client.providers.put`. A task asks with
`thinkingLevel` in what its `prepare` returns, and does not take the harness's
level. [Section 8.5 of the architecture](../architecture.md#85-reasoning) says
what each kind of endpoint is sent.

## 5. Give the agent tools

A tool the host owns runs where the host runs:

```ts
import type { HostTool } from "@pi-web-harness/runtime-host";

const readDocument: HostTool = {
  name: "read_document",
  label: "Read document",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    return {
      content: [{ type: "text", text: editor.getText() }],
      details: null,
    };
  },
};

createWebHarness({
  // ...
  // "ask" makes the run wait for the user before each call.
  tools: [readDocument, { ...replaceSelection, policy: "ask" }],
});
```

The question says what the host tells it, in your words: give the tool an
`approval`, or the host an `approvalPrompt` for every tool, including those a
client provides. Either may be a function of the call, and look things up:

```ts
const replaceSelection: HostTool = {
  // ...
  label: "Replace the selection",
  policy: "ask",
  approval: ({ args }) => ({
    target: editor.getSelectedText(),
    description: `Replaced by ${String((args as { text?: string }).text ?? "").length} characters.`,
    remember: false, // asked about every time
  }),
};
```

`<Chat renderers={{ approval: MyCard }} />` draws the question with your own
card. Its `decide` does nothing for the first 400 ms, so that a click on its
way cannot answer it.

A tool that belongs to a component is provided by the client, for as long as
the component is mounted. The host asks the user before it runs one, unless
your `toolPolicy` says otherwise.

```tsx
useEffect(
  () =>
    // Returns the function that withdraws the tools, which is what an effect returns.
    client.tools.provide([
      {
        name: "highlight_text",
        description: "Highlight a passage of the document on the page.",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        // The arguments are what the model wrote. Check them before acting.
        execute: (args) => highlight(args),
      },
    ]),
  [],
);
```

## 6. Make the chat yours

```tsx
<Chat
  client={client}
  locale="en"
  theme="auto"
  // Hide what your users must not change.
  features={{ settings: false, modelPicker: false }}
  // Any label, by key.
  labels={{ "composer.placeholder": "Ask about this document" }}
  // Your own card for one of your tools.
  renderers={{ tools: { read_document: DocumentCard } }}
  // Images in replies load from these origins only. None by default.
  media={{ allowedOrigins: ["https://cdn.example.com"] }}
/>;
```

```tsx
import type { ToolProps } from "@pi-web-harness/ui-react";

function DocumentCard({ call, result, waiting }: ToolProps) {
  // `call.args`, `result.text` and `result.details` (what a tool with
  // `shareDetails` hands to clients) are model output and tool output: check
  // their shape and draw them as text, never as markup. `waiting`: the call
  // waits for the user's answer.
  if (waiting) return <p>May I read the document?</p>;
  return <p>{result ? "Read the document" : "Reading the document…"}</p>;
}
```

Colour, type and radius cross the shadow boundary through custom properties:

```css
.assistant {
  --pi-color-accent: #7a3fb1;
  --pi-radius: 14px;
}
```

`features={{ thinking: true }}` adds a choice of how much the model reasons,
next to the model: your harness's default, off, low, medium or high. It shows
for a model that reasons, on a host that takes a level.

Your own content goes in fixed places: `slots` for an empty conversation,
below each answer and the header, and `suggestions` for buttons in an empty
conversation. The slot below an answer gets the answer and the messages of its
turn, with your tools' results, so it can show what they found:

```tsx
import type { AnswerSlotProps } from "@pi-web-harness/ui-react";

function Sources({ turn }: AnswerSlotProps) {
  const searched = turn
    .flatMap((message) => message.parts)
    .some((part) => part.type === "tool-result" && part.name === "search");
  // Tool output is untrusted: draw it as text.
  return searched ? <p part="sources">From your search</p> : null;
}

// Once, outside the component, so the chat keeps what it drew.
const slots = { afterAnswer: Sources };

<Chat
  client={client}
  slots={slots}
  suggestions={[{ label: "Summarize this document" }]}
/>;
```

The slots are inside the shadow root: style them with
`.assistant::part(sources)`. `onStateChange` tells your own launcher whether a
run is going or waits for the user, and `features={{ launcher: false }}` hides
the chat's.

The full list of options, custom properties and parts is in
[packages/ui-react](../../packages/ui-react).

## 7. Or build your own interface

The chat is built from hooks that you can use directly.

```tsx
import { useChat, useSessions } from "@pi-web-harness/ui-react";
import { useState } from "react";

function OwnChat() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const { sessions } = useSessions(client);
  // With no session id, the first message creates the session.
  const chat = useChat(client, sessionId, { onSession: setSessionId });

  return (
    <>
      <nav>
        {sessions.map((one) => (
          <button key={one.id} onClick={() => setSessionId(one.id)}>
            {one.title || "Untitled"}
          </button>
        ))}
      </nav>
      {chat.session?.messages.map((message) => (
        // A message keeps its identity while it does not change, so a
        // memoized component re-renders only for the message that streams.
        <MessageView key={message.id} message={message} />
      ))}
      {chat.approvals.map((approval) => (
        <AskFirst
          key={approval.id}
          approval={approval}
          onAnswer={(decision) => chat.decide(approval.id, decision)}
        />
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("input");
          if (field instanceof HTMLInputElement) void chat.send(field.value);
        }}
      >
        <input name="input" disabled={!chat.canSend} />
        {chat.running && (
          <button type="button" onClick={chat.cancel}>
            Stop
          </button>
        )}
      </form>
    </>
  );
}
```

A message is a list of parts: `text`, `thinking`, `tool-call`, `tool-result`,
`image`, `compaction` and, with generated interface, `a2ui`. New kinds can
appear in a minor release, so draw nothing for a kind you do not know.
`Transcript`, `Composer`, `SessionList`, `Approvals` and `Markdown` are
exported too, for an interface that replaces only some of the chat.

If you draw model output yourself, keep to what the chat does: text as text,
links limited to `http`, `https` and `mailto`, no remote image from an origin
you did not allow. `safeLink` and `Markdown` do this for you.

## 8. Before you ship

- **Read the [threat model](../threat-model.md).** It says what a page that
  holds keys should send as its Content Security Policy.
- **Decide which tools ask first.** A tool that changes something, or that
  sends something out, should. Say in its `approval` what the call does and to
  what, and leave out "allow in this chat" where one yes should not cover the
  next call.
- **A run stops when its tab closes**, unless the host is in a SharedWorker.
  The README shows how under
  [Long runs and long sessions](../../README.md#long-runs-and-long-sessions).
- **Call `harness.dispose()`** when the application shuts the agent down.
- **Server rendering.** On a server `Chat` renders an empty element, and draws
  itself in the browser. Create the host in the browser only: it needs
  IndexedDB.
