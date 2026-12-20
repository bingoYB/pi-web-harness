# @pi-web-harness/runtime-host

The agent runtime. It drives pi-agent-core runs and owns everything around them:
command dispatch, idempotent admission, one owner per run through a Web Lock,
incremental events, persistence, cancellation, and recovery of runs whose owner
vanished.

```ts
import { createRuntimeHost, type HostTool } from "@pi-web-harness/runtime-host";

const host = createRuntimeHost({
  model,
  streamFn,
  systemPrompt: "You are a careful assistant.",
  tools: [readDocument],
  tasks: [translate],
  beforeToolCall: async ({ toolCall }) => {
    if (toolCall.name === "delete_file")
      return { block: true, reason: "Not allowed" };
  },
  store,
});
```

A host implements `ClientTransport`, so `createClient(host)` works in-process.
Most applications use an adapter, which builds the host and its transport. For
a client behind a channel of your own, `host.connect()` returns a
`HostConnection`: it gets the events meant for that client, owns the tools that
client provides, and `close()` withdraws them and cancels the tasks it waits
for. Serve it with `serveWire` from `@pi-web-harness/protocol`, as the
[architecture](../../docs/architecture.md#44-a-host-behind-a-channel-of-your-own)
shows over a WebSocket.

| Option              | Purpose                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `model`, `streamFn` | One fixed model binding. See `@pi-web-harness/model-pi-ai`.                                          |
| `models`            | Instead of the two above: a resolver that picks a model per run, such as a provider registry         |
| `tools`             | pi-agent-core tools that run in this host's context                                                  |
| `beforeToolCall`    | Inspect or block a tool call before it executes                                                      |
| `systemPrompt`      | Leading instructions for every run: a text, or a function of the run that writes them when it starts |
| `temperature`       | The sampling temperature of every model request of a run. Default: the provider's.                   |
| `maxTurns`          | The most model requests one run may make. Default: no limit. See [Turn limit](#turn-limit).          |
| `thinkingLevel`     | How much the model reasons in runs that name no level. Default `"off"`. See [Reasoning](#reasoning). |
| `tasks`             | Single-purpose model calls that clients invoke by name                                               |
| `store`             | Defaults to an in-memory store. The resolver in `models` keeps its data here too.                    |
| `canReach`          | Whether a URL may be called, for the resolver's connection test. The extension adapter sets it.      |
| `compaction`        | Limits for summarizing a long session, or `false`. See [Context](#context).                          |
| `imageLimits`       | `{ maxCount, maxBytes }` for the images of one input. Default 8 images of 5 MiB.                     |
| `onBusy`            | Called with `true` at the first run or task in progress, and with `false` after the last             |
| `onTrace`           | Called once for every run, model request, tool call, compaction and task, when it has ended          |

## Tasks

A task is a model call with a fixed prompt, outside any session. `prepare` turns
an input into the request, and the client calls the task by name.

```ts
import { defineTask } from "@pi-web-harness/runtime-host";

const translate = defineTask<{ text: string; to: string }>({
  name: "translate",
  prepare: ({ text, to }) => ({
    systemPrompt: `Translate into ${to}. Return only the translation.`,
    prompt: text,
    temperature: 0.1,
  }),
});

// Elsewhere, through any client of this host:
const { output } = await client.tasks.run(translate, { text, to: "English" });
```

| Definition field             | Purpose                                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`, `description`        | How clients find the task                                                                                                                                                                                    |
| `inputSchema`                | JSON Schema checked before `prepare` runs                                                                                                                                                                    |
| `outputSchema`               | JSON Schema of the result. Without it the result is the reply text.                                                                                                                                          |
| `outputMode`                 | `"tool"` (default) or `"text"`, for models that cannot call tools                                                                                                                                            |
| `prepare(input, { signal })` | Returns `prompt`, `systemPrompt`, `loop`, `tools`, `maxTurns`, `temperature`, `maxTokens`, `thinkingLevel`, `model`, and for this invocation `outputSchema`, `outputMode`, `parse`, `retries`, `retryPrompt` |

`loop: false`, the default, makes exactly one model request. `loop: true` lets
the model call the task's `tools` until it answers or `maxTurns` is reached.

A refused result fails with `INVALID_TASK_OUTPUT`, unless `prepare` set
`retries`: then the host asks the model again in the same conversation and
tells it what was wrong. `parse` reads a reply that is not JSON, and throws to
refuse it:

```ts
const tags = defineTask<{ text: string; zh: boolean }, string[]>({
  name: "tags",
  prepare: ({ text, zh }) => ({
    prompt: `Three tags for this page, one per line:\n\n${text}`,
    maxTokens: 40,
    retries: 1,
    parse(reply) {
      const lines = reply
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length !== 3)
        throw new Error(`expected 3 tags, got ${lines.length}`);
      return lines;
    },
    retryPrompt: (reason) =>
      zh
        ? `上次的回答不能用：${reason}。请重新回答。`
        : `That reply cannot be used: ${reason}. Answer again.`,
  }),
});
```

## Reasoning

A model reasons before it answers only when a level is named: `"off"`,
`"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"` or `"max"`, which are
pi's levels. `thinkingLevel` on the host applies to runs whose `run.start` or
`run.resume` names none, and `thinkingLevel` on those commands to that run. A
task asks with `thinkingLevel` in what `prepare` returns, and does not take the
host's. A model whose info says `reasoning: false` is asked for none, whatever
the level. With no level, or `"off"`, the request is what it was before. What
the model thought becomes a `thinking` part of the reply. What each kind of
endpoint is sent is in
[the architecture](../../docs/architecture.md#85-reasoning).

## Tools

`tools` are the host's own. `toolSources` are asked for more when a run starts,
which is how the tools of an MCP server arrive
([`@pi-web-harness/mcp`](../mcp)). A client can lend tools too, with
`client.tools.provide`.

| Option                  | Meaning                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `tools[].policy`        | `"auto"`, `"ask"` or `"deny"`. Without it a host tool runs, and a tool that a client provides asks.                 |
| `toolPolicy(call)`      | Decides one call, before the tool's policy: `{ sessionId, runId, tool, args, provided }`. Return nothing to pass.   |
| `tools[].approval`      | What the prompt says about a call of this tool: an `ApprovalPrompt`, or a function of the call, which may be async. |
| `approvalPrompt`        | The same for every tool, including those of MCP servers and those a client provides. Laid over the tool's own.      |
| `approvalTimeoutMs`     | How long a question waits before the host answers no. Default: until the run ends.                                  |
| `toolSources`           | `{ tools(signal) }[]`. A source that throws or is late adds no tools to that run.                                   |
| `toolSourceTimeoutMs`   | How long the sources may take when a run starts. Default 5 000.                                                     |
| `toolResultLimit`       | Characters of text one result may add to the conversation. Default 40 000. What is over is cut, and a line says so. |
| `tools[].shareDetails`  | Hand the `details` of each result to clients, as JSON up to 16 384 characters. Default false.                       |
| `providedToolTimeoutMs` | How long a tool that a client provides may take. Default 60 000.                                                    |
| `beforeToolCall`        | Passed to pi-agent-core. It runs first, and a call it blocks is not asked about.                                    |

For `"ask"` the run waits with the call in `run.approvals`, until a client
answers with `approval.resolve`. A no, and a `"deny"`, reach the model as a
tool error, and the run goes on. Cancelling the run answers no, and so does
the end of `approvalTimeoutMs`, after which the model reads that nobody
answered in time.

An `ApprovalPrompt` has these fields, each optional. Every text is shown as
text, because it may quote the model:

| Field         | Meaning                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| `title`       | What the call does, in a few words: "Delete bookmark". Default: the tool's `label`, when it is not the name. |
| `target`      | What it acts on, looked up by the host: the title of the bookmark whose id the model gave                    |
| `description` | What happens when it is allowed: "It moves to the trash, where it can be restored."                          |
| `destructive` | The call removes or overwrites something. The prompt makes the yes look like it.                             |
| `remember`    | `false`: no "allow in this chat". The host enforces it, and asks about such a call every time.               |

The layers are merged field by field: the label, then the tool's `approval`,
then the host's `approvalPrompt`. A function that throws or takes more than
five seconds adds nothing and takes away "allow in this chat" for that call.
Nothing is computed for a call that does not ask.

### A tool's session, and the application's data

A host tool's `execute` gets a fifth argument: `{ sessionId, runId, data }`.
`data` is the application's own data for the session, kept with it in the
store and deleted with it. Clients never see it.

```ts
const continueSearch: HostTool = {
  name: "continue_search",
  label: "Search bookmarks",
  description: "Show more results, without those already shown.",
  parameters: { type: "object", properties: {} },
  async execute(_id, _args, signal, _update, context) {
    if (!context) throw new Error("This tool works in a chat.");
    const seen = (context.data.get("seen") ?? []) as string[];
    const found = await search({ exclude: seen, signal });
    context.data.set("seen", [...seen, ...found.map((one) => one.id)]);
    return {
      content: [{ type: "text", text: list(found) }],
      details: { ids: found.map((one) => one.id) },
    };
  },
  shareDetails: true,
};
```

`get(key)` returns a copy. `set(key, value)` stores a JSON value, or removes
the key with `undefined`. It throws for a value that is not JSON, for more than
64 KiB of JSON in one session, and once the run has ended. A tool that a task
calls gets no context, because a task has no session.

`systemPrompt` may read the data too, when it is a function:

```ts
createRuntimeHost({
  // …
  systemPrompt: async ({ data }) =>
    buildSystemPrompt(await readLanguage(), data.get("pinned")),
  temperature: 0.2,
  maxTurns: 10,
});
```

The request that starts a run waits for it. When it throws, the request fails
and nothing is recorded.

### What clients see of a tool

The tool's `label`, on the call, when it is not the name. The transcript's tool
card shows it. With `shareDetails: true`, the result's `details` as well, made
JSON, and left out when it is `null`, not JSON, or over 16 384 characters.
Both are untrusted: a renderer writes what they hold as text.

## Turn limit

`maxTurns` caps the model requests of one run. A run that has made that many
while the model would be asked again, because its last reply called tools or
because input waits, ends as `failed` with the error code `TURN_LIMIT`. The
tools of the last reply have run. The next input starts a new run, which reads
what the last one left and has a limit of its own.

## Input during a run

`run.start` for a session that is running at this host does not fail. The run
takes the input: the transcript shows it at once, and the model reads it before
its next request. `whenBusy: "follow-up"` holds it until the run would end, and
`"reject"` restores `SESSION_BUSY`. The command returns the id of the run that
took the input.

## Going on after an interruption

A run whose host disappeared is `interrupted`. `run.resume` starts a new run
from what that run had finished. The model is told that it was interrupted, and
the transcript gets no message of the user's. A tool call that was running at
the time has the status `unknown`: nobody knows whether it took effect. For
each of them the command needs a decision, or it fails with
`DECISION_REQUIRED`:

- `"retry"`: the model is asked to run it again. That is a new call, which
  passes the tool policy like any other.
- `"fail"`: the model is told to treat it as failed.

The host never repeats such a call by itself.

## Context

Before every model request the host estimates what it is about to send. When
that is more than the model's context window less a reserve, the model first
writes a summary of the older part of the session. From then on the host sends
the summary in place of that part. Nothing is removed: the transcript and the
stored history keep every message, and the transcript gets a `compaction` part
where it happened.

| `compaction` option | Default                                                  |
| ------------------- | -------------------------------------------------------- |
| `contextWindow`     | The model's `contextWindow`                              |
| `reserveTokens`     | The model's `maxTokens`, at most a quarter of the window |
| `keepRecentTokens`  | 20 000, at most half of what may be sent                 |

The estimate is a quarter of a token for a character, one token for a CJK
character and 1 200 for an image. It is not the provider's count, which is why
there is a reserve. A cut never separates a tool result from its call. A
summary that cannot be made does not stop the run: the older part goes anyway,
and the model is told that it is missing. The summary is model output about
whatever the session contained, including text from tools.

## Tracing

The harness reports to nobody. To measure what the agent does, pass `onTrace`
and send the events where you like:

```ts
createRuntimeHost({
  onTrace(event) {
    if (event.type === "model.request")
      console.debug(
        event.model?.modelId,
        event.endedAt - event.startedAt,
        event.usage,
      );
  },
  // ...
});
```

| `type`          | Reported when                         | Carries, besides the times                                        |
| --------------- | ------------------------------------- | ----------------------------------------------------------------- |
| `run`           | A run ended, or was found interrupted | Session and run id, status, model, usage, error code              |
| `model.request` | The model finished an answer          | Session and run id, model, usage, why it stopped                  |
| `tool`          | A tool call has its result            | Session and run id, call id, tool name, status                    |
| `compaction`    | The older part was summarized         | Session and run id, estimated size, whether a summary was written |
| `task`          | A task ended                          | Task id and name, status, usage, error code                       |

An event carries names, ids, times and token counts. It never carries what was
said: no input, no reply, no tool argument and no tool result. A tool call's
time runs from the model's call to the result, so it includes waiting for the
user's answer. A hook that throws is logged and does not disturb the run.

## Response formats

`responseFormats` is how an answer becomes more than text. A format adds to the
system prompt of a run, reads the answer's text as it arrives and returns
parts, and turns a structured input into text for the model. The host does not
know what a format means. The one that exists is A2UI:
`createA2uiFormat()` of [`@pi-web-harness/a2ui/host`](../a2ui). A format takes part in a
run only when the client said it can draw it, so a host that has one answers a
plain client in plain text.

## Models

A host takes `models` or the fixed pair, never both. With `models`, the host
calls `resolve(ref, signal)` once per run and once per task invocation. `ref` is
the `model` of `run.start`, or undefined for the default.

| Interface          | What it is                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `ModelResolver`    | `resolve` only. Enough to choose between models in your own code.                                                   |
| `ProviderRegistry` | A resolver plus provider management. The host maps the `provider.*`, `credential.*` and `model.*` commands onto it. |
| `ModelBinding`     | What `resolve` returns: `model`, `streamFn`, an optional `ref`, and an optional `redact` for error messages         |

`createProviderRegistry` in `@pi-web-harness/model-pi-ai` is the implementation for
providers that users add themselves.

This is the only package that imports `pi-agent-core`.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
