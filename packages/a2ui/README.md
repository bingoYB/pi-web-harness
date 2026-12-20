# @pi-web-harness/a2ui

Opt-in generated interface for [Pi Web Harness](../../README.md), through
[A2UI](https://a2ui.org). The model answers with a form or a set of buttons
instead of asking in text, the chat draws it, and what the user does there is
the input of the next run.

It has two halves. Each is off until you pass it in, and an application that
passes neither has none of this code in its bundle.

| Entry                        | Where it runs                                          | What it is                                           |
| ---------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| `@pi-web-harness/a2ui/host`  | With the host: a page, a worker, an MV3 service worker | A response format for `createRuntimeHost`            |
| `@pi-web-harness/a2ui/react` | With the chat                                          | A renderer for `Chat`                                |
| `@pi-web-harness/chat/a2ui`  | With `mountChat` or `<pi-web-chat>`                    | The same renderer, on the React that package carries |

## The host

```ts
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const { client } = createWebHarness({
  // ...
  responseFormats: [createA2uiFormat()],
});
```

When a client says it can draw A2UI, the format adds instructions to the
system prompt of that run and reads the answer. The model writes interface
between `<a2ui>` tags. Each complete block is compiled and checked against the
catalog. A block that passes becomes one `a2ui` part of the message. A block
that fails is dropped, and its reason goes to the model as the next turn, so
that it can answer again, at most twice in a run. A client never receives an
invalid block.

| Option         | Default                                                                    | Meaning                                                                                                          |
| -------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `catalogs`     | The A2UI basic catalog, version 1.0                                        | Catalog definitions, as JSON documents with a `catalogId`                                                        |
| `components`   | All but `Image`, `Video`, `AudioPlayer` and `Icon`                         | The components the model is taught. `"all"` includes media. A shorter list is a shorter prompt.                  |
| `notation`     | `"express"`                                                                | `"express"` is the SDK's compact notation. `"json"` is A2UI messages in `<a2ui-json>` tags, and a longer prompt. |
| `instructions` | When to use an interface at all                                            | Said to the model before the notation                                                                            |
| `limits`       | 32 messages an answer, 200 components a surface, 64 000 characters a block | What the host accepts                                                                                            |

The instructions are long: about 23,000 characters with the default
components, sent with every run that a drawing client starts. This entry has no
DOM code, so it runs in a service worker. It adds about 200 kB gzipped to the
bundle it is in.

## The chat

```tsx
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";
import { Chat } from "@pi-web-harness/ui-react";

const a2ui = createA2uiRenderer({
  media: { allowedOrigins: ["https://images.example.com"] },
});

<Chat client={client} a2ui={a2ui} />;
```

Create the renderer once, outside the component. With `mountChat`:

```ts
import { mountChat } from "@pi-web-harness/chat";
import { createA2uiRenderer } from "@pi-web-harness/chat/a2ui";

mountChat(element, { client, a2ui: createA2uiRenderer() });
```

| Option                 | Default | Meaning                                                                  |
| ---------------------- | ------- | ------------------------------------------------------------------------ |
| `media.allowedOrigins` | none    | Origins that images, video and audio in a surface may load from          |
| `catalogs`             | none    | Catalogs of your own, drawn besides the basic one, used as you give them |

A chat without a renderer tells the host nothing about A2UI, and the host then
answers in text. If such a chat opens a session that has interface in it, it
shows a line saying so in its place.

## What a surface can and cannot do

Generated interface is model output, and the model may have read content that
tries to steer it. These rules are in code:

- It is drawn in the transcript, in a frame labelled as generated.
- Media loads only from the origins you allowed. Anything else is replaced by a
  note naming the host, and nothing is requested from it.
- `openUrl` opens nothing. It shows the address, only `http` and `https`, next
  to a link. The user opens it or cancels.
- A button that has an action starts a run with that action as its input, and
  does nothing else. While a run is going, it starts none.
- A surface that fails to draw says so in its frame, and the chat goes on.

A surface can still ask the user for anything. See
[SECURITY.md](../../SECURITY.md).

## Limits

- Each block is a surface of its own. A later answer cannot change an earlier
  surface.
- A surface appears when its block is complete, not while it arrives.
- What the user typed into a surface and did not submit is gone after a reload.
- The function-call messages of A2UI 1.0 are refused.
- The A2UI libraries are 0.x and pinned exactly. The basic catalog's definition
  is copied into this package, because the library does not export it and its
  JavaScript catalog needs a DOM. After changing the version of
  `@a2ui/web_core`, run `node scripts/sync-a2ui-catalog.mjs`. A test fails
  until you do.
- A bundler has to replace Node's `fs` and `path` with nothing for the host
  entry. Vite does. The A2UI agent SDK imports them for features that are not
  used here.

The basic catalog is copyright Google LLC, under the Apache License 2.0. See
[NOTICE](./NOTICE).
