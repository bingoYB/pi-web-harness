# @pi-web-harness/protocol

The contract between a client and a runtime host: domain types, the command
envelope, session events, `HarnessError`, runtime type guards for values that
cross a transport, and both ends of the message wire.

It has no dependencies and no side effects. Every other package builds on it.

```ts
import {
  isCommand,
  isSessionEvent,
  HarnessError,
} from "@pi-web-harness/protocol";
import type {
  ClientTransport,
  Command,
  Session,
} from "@pi-web-harness/protocol";
```

| Export                                                                                                                                                                    | Purpose                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Session`, `SessionSummary`, `SessionPage`, `Run`, `RunError`, `Message`, `Part`, `Usage`, `ToolCallRecord`, `MemoryEntry`                                                | Client-visible state                                                                                                  |
| `TaskResult`, `TaskInfo`, `TaskUsage`, `TaskRef`                                                                                                                          | What a task returns, how it is listed, and a typed reference to one                                                   |
| `ProviderProfile`, `ProviderInfo`, `ModelProfile`, `ModelInfo`, `ModelRef`                                                                                                | A provider the user configured, its models, and a reference to one                                                    |
| `ProbeResult`, `ProbeFailure`                                                                                                                                             | The outcome of a connection test                                                                                      |
| `Command`, `PROTOCOL_VERSION`                                                                                                                                             | Versioned request envelope, `{ v: 2, type, ... }`                                                                     |
| `RunInput`, `StructuredInput`, `A2uiCapabilities`                                                                                                                         | What a run starts from: text or an action on generated interface, and what a client can draw of it                    |
| `ThinkingLevel`, `isThinkingLevel`                                                                                                                                        | How much the model reasons in a run, `thinkingLevel` on `run.start` and `run.resume`: pi's levels, `"off"` to `"max"` |
| `ImageInput`, `ImageMediaType`, `Attachment`, `isAttachment`                                                                                                              | An image that goes with an input, and a stored one read back with `attachment.get`                                    |
| `Approval`, `ToolSpec`, `isToolSpec`                                                                                                                                      | A tool call that waits for the user, on `Run.approvals`, and a tool that a client provides                            |
| `HostInfo`, `StorageUsage`                                                                                                                                                | What `hello` and `storage.usage` answer                                                                               |
| `SessionEvent`, `TaskEvent`, `HostEvent`, `HarnessEvent`                                                                                                                  | A change to a session, with a per-session `sequence`, the progress of a task, or a notice such as `providers.changed` |
| `ClientTransport`                                                                                                                                                         | `request`, `subscribe`, and `onReconnect` for a transport that reconnects: the only interface a client needs          |
| `serveWire`, `connectWire`, `WireMessage`, `WireServer`, `WireTransport`                                                                                                  | Both ends of the message wire between a client and a host behind a channel: a port, `postMessage`, a WebSocket        |
| `isCommand`, `isSession`, `isSessionPage`, `isSessionEvent`, `isHarnessEvent`, `isMessage`, `isMemoryEntry`, `isTaskResult`, `isTaskInfo`, `isHostInfo`, `isStorageUsage` | Validation at the boundary                                                                                            |
| `isProviderProfile`, `isProviderInfo`, `isModelInfo`, `isModelRef`, `isProbeResult`                                                                                       | Validation of provider and model values                                                                               |
| `HarnessError`, `ErrorCode`                                                                                                                                               | Error with a stable `code`, and the codes                                                                             |

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
