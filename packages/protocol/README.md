# @pi-web/protocol

The contract between a client and a runtime host: domain types, the command
envelope, session events, `HarnessError`, and runtime type guards for values
that cross a transport.

It has no dependencies and no side effects. Every other package builds on it.

```ts
import { isCommand, isSessionEvent, HarnessError } from "@pi-web/protocol";
import type { ClientTransport, Command, Session } from "@pi-web/protocol";
```

| Export                                                                                    | Purpose                                                             |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Session`, `Run`, `Message`, `ToolCallRecord`, `MemoryEntry`                              | Client-visible state                                                |
| `TaskResult`, `TaskInfo`, `TaskUsage`, `TaskRef`                                          | What a task returns, how it is listed, and a typed reference to one |
| `ProviderProfile`, `ProviderInfo`, `ModelProfile`, `ModelInfo`, `ModelRef`                | A provider the user configured, its models, and a reference to one  |
| `ProbeResult`, `ProbeFailure`                                                             | The outcome of a connection test                                    |
| `Command`                                                                                 | Versioned request envelope, `{ v: 1, type, ... }`                   |
| `SessionEvent`                                                                            | Snapshot event with a per-session `sequence`                        |
| `ClientTransport`                                                                         | `request` and `subscribe`, the only interface a client needs        |
| `isCommand`, `isSession`, `isSessionEvent`, `isMemoryEntry`, `isTaskResult`, `isTaskInfo` | Validation at the boundary                                          |
| `isProviderProfile`, `isProviderInfo`, `isModelInfo`, `isModelRef`, `isProbeResult`       | Validation of provider and model values                             |
| `HarnessError`                                                                            | Error with a stable `code`                                          |

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
