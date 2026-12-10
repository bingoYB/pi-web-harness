/** Lifecycle of a single agent run inside a session. */
export type RunStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

/** A tool invocation observed during a run. */
export interface ToolCallRecord {
  id: string;
  name: string;
  /** `unknown` marks a call whose host disappeared before it reported an outcome. */
  status: "running" | "completed" | "failed" | "unknown";
}

export interface Run {
  id: string;
  status: RunStatus;
  error?: string;
  tools?: ToolCallRecord[];
}

/** Display projection of a model or tool message. */
export interface Message {
  role: "user" | "assistant" | "tool";
  text: string;
}

/** Names one model of one provider that the user configured. */
export interface ModelRef {
  providerId: string;
  modelId: string;
}

/** The client-visible state of a session. `sequence` increases on every write. */
export interface Session {
  id: string;
  sequence: number;
  messages: Message[];
  run: Run | null;
  /** The model of the last run. Absent when it ran on the host's own model. */
  model?: ModelRef;
}

export interface MemoryEntry {
  id: string;
  scope: string;
  text: string;
  tags: string[];
}

export interface SessionEvent {
  kind: "snapshot";
  sequence: number;
  sessionId: string;
  snapshot: Session;
}

/** Token counts summed over every model request of one task invocation. */
export interface TaskUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

/** What a task invocation resolves to. */
export interface TaskResult<TOutput = unknown> {
  /** The invocation id sent with `task.run`. */
  id: string;
  name: string;
  /** The checked value when the task has an output schema, otherwise the reply text. */
  output: TOutput;
  /** The model's final text. Empty when the result arrived through the result tool. */
  text: string;
  /** Model requests made. */
  requests: number;
  /** True when the final reply stopped at the output token limit. */
  truncated: boolean;
  tools: ToolCallRecord[];
  usage: TaskUsage;
}

/** Public description of a task registered at the host. The schemas are JSON Schema. */
export interface TaskInfo {
  name: string;
  description?: string;
  inputSchema?: object;
  outputSchema?: object;
}

/** A model as the user describes it. Unknown limits fall back to host defaults. */
export interface ModelProfile {
  id: string;
  name?: string;
  /** Tokens the model accepts in one request. */
  contextWindow?: number;
  /** Tokens the model may generate in one reply. */
  maxTokens?: number;
  input?: ("text" | "image")[];
  reasoning?: boolean;
}

export type ProviderKind =
  | "builtin"
  | "openai-compatible"
  | "anthropic-compatible";

/** Non-secret configuration of a model provider. The key is stored apart from it. */
export interface ProviderProfile {
  /** Stable slug, chosen at creation: lower-case letters, digits, `.`, `_` and `-`. */
  id: string;
  name: string;
  kind: ProviderKind;
  /** The built-in provider's id when `kind` is `"builtin"`. It must equal `id`. */
  builtin?: string;
  /** Required for the compatible kinds. */
  baseUrl?: string;
  /** Extra request headers. They are readable by every client, so never put a secret here. */
  headers?: Record<string, string>;
  /** Models entered by hand. They are merged with the ones the endpoint lists. */
  models: ModelProfile[];
}

/** A provider as clients see it. It says whether a credential exists, never what it is. */
export interface ProviderInfo extends ProviderProfile {
  credential: { configured: boolean; type?: "api_key" | "oauth" };
}

/** A model a run can use, with the limits the host will apply. */
export interface ModelInfo {
  providerId: string;
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input: ("text" | "image")[];
  reasoning: boolean;
  /** True for the model that runs and tasks use when they name none. */
  isDefault: boolean;
}

export type ProbeFailure =
  /** The extension has no host permission for the endpoint. */
  | "permission_required"
  /** The endpoint answers, but refuses requests from this origin. */
  | "blocked_by_cors"
  /** The page's own Content Security Policy forbids the connection. */
  | "blocked_by_csp"
  /** DNS, TLS, offline, a wrong port, or mixed content. */
  | "unreachable"
  /** HTTP 401 or 403. */
  | "unauthorized"
  /** HTTP 404 for the model. */
  | "model_not_found"
  /** HTTP 429. */
  | "rate_limited"
  /** The endpoint answered, but not with the API that was expected. */
  | "bad_response";

/** Outcome of `provider.test`. A failed test is a result, not an error. */
export type ProbeResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: ProbeFailure; status?: number; detail: string };

declare const taskTypes: unique symbol;

/**
 * Names a task and carries its input and output types. A task definition is
 * one, so a client can pass the definition and get a typed result back. Only
 * `name` exists at run time.
 */
export interface TaskRef<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly [taskTypes]?: { input: TInput; output: TOutput };
}

/** Versioned request envelope sent from a client to a runtime host. */
export type Command = { v: 1 } & (
  | { type: "session.create" | "session.list" }
  | { type: "session.get"; sessionId: string }
  | {
      type: "run.start";
      sessionId: string;
      requestId: string;
      input: string;
      /** Omit to use the host's default model. */
      model?: ModelRef;
    }
  | { type: "run.cancel"; runId: string }
  | { type: "memory.put"; entry: MemoryEntry }
  | { type: "memory.search"; scope: string; query: string; tags: string[] }
  | { type: "memory.delete"; scope: string; id: string }
  | { type: "task.list" }
  // `id` names this invocation so that `task.cancel` can reach it. `input` must be a JSON value.
  | { type: "task.run"; id: string; name: string; input?: unknown }
  | { type: "task.cancel"; id: string }
  | { type: "provider.list" }
  | { type: "provider.put"; provider: ProviderProfile }
  // Also clears the provider's credential.
  | { type: "provider.delete"; providerId: string }
  // With `modelId` the test is a real, tiny completion. Without it the endpoint lists its models.
  | { type: "provider.test"; providerId: string; modelId?: string }
  // Write-only. No command returns a stored key.
  | { type: "credential.set"; providerId: string; apiKey: string }
  | { type: "credential.clear"; providerId: string }
  // `refresh` asks the endpoints again instead of answering from the stored lists.
  | { type: "model.list"; providerId?: string; refresh?: boolean }
  | { type: "model.default" }
  | { type: "model.setDefault"; model: ModelRef | null }
);

/** The only contract between a client and a host, whatever carries it. */
export interface ClientTransport {
  request(command: Command): Promise<unknown>;
  subscribe(listener: (event: SessionEvent) => void): () => void;
}
