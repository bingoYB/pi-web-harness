/** The protocol version this build speaks. A command carries it as `v`. */
export const PROTOCOL_VERSION = 2;

/** Lifecycle of a single agent run inside a session. */
export type RunStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

/**
 * Where a tool call stands. `pending` is a call the model asked for that has
 * not started. `unknown` marks a call whose host disappeared before it reported
 * an outcome: it may or may not have taken effect.
 */
export type ToolStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "unknown";

/** A tool invocation observed during a run or a task. */
export interface ToolCallRecord {
  id: string;
  name: string;
  status: ToolStatus;
}

/** Token counts as the provider reported them. */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
}

/**
 * Why a run failed. `TURN_LIMIT`: the run made as many model requests as the
 * host allows one run, and the model still had tool results or input to read.
 * `RUN_FAILED` is everything that is not one of the others.
 */
export type RunErrorCode =
  | "PROVIDER_ERROR"
  | "STORAGE_QUOTA"
  | "TURN_LIMIT"
  | "RUN_FAILED";

export interface RunError {
  code: RunErrorCode;
  message: string;
}

/**
 * A tool call that waits for the user to allow or deny it. The fields after
 * `args` come from the host. Its descriptions may quote what the model wrote,
 * so a client shows every one of them as text.
 */
export interface Approval {
  id: string;
  toolCallId: string;
  /** The name of the tool. */
  tool: string;
  /** The arguments as the model wrote them. They are model output: show them as text. */
  args: unknown;
  /** What the call does, in a few words: "Delete bookmark". Absent when the host has nothing better than the tool's name. */
  title?: string;
  /** What the call acts on, as the host found it: the title of the bookmark whose id the model gave. */
  target?: string;
  /** What happens when it is allowed, such as whether it can be undone. */
  description?: string;
  /** The host marked the call as one that removes or overwrites something. A client makes the yes look like it. */
  destructive?: boolean;
  /**
   * `false` when the host does not let the user allow this tool for the rest
   * of the session. It then takes `remember: "session"` as a yes to this call
   * alone. Absent means the user may.
   */
  remember?: boolean;
  /** When the host answers no by itself, in milliseconds since the epoch. Absent: it waits until the run ends. */
  expiresAt?: number;
}

/** A tool a client offers to the host for as long as the client is connected. */
export interface ToolSpec {
  name: string;
  /** Read by the model. */
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface Run {
  id: string;
  status: RunStatus;
  startedAt: number;
  endedAt?: number;
  error?: RunError;
  /** Tool calls that wait for the user's decision. Answer with `approval.resolve`. */
  approvals?: Approval[];
  /** The interrupted run this one goes on from. */
  resumes?: string;
  tools?: ToolCallRecord[];
  /** The model the run uses. Absent when it runs on the host's own model. */
  model?: ModelRef;
  /** Summed over the model requests of the run so far. */
  usage?: Usage;
}

/** One piece of a message, in the order the model produced it. */
export type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "tool-call";
      id: string;
      name: string;
      /**
       * What the transcript calls the tool, such as "Search bookmarks". Absent
       * when the tool has no label other than its name. It may come from an
       * MCP server: show it as text.
       */
      label?: string;
      /** The arguments as the model wrote them. They are model output, so treat them as untrusted. */
      args: unknown;
      status: ToolStatus;
    }
  | {
      type: "tool-result";
      toolCallId: string;
      name: string;
      /** What the model read. */
      text: string;
      isError: boolean;
      /**
       * A JSON value the tool handed to clients along with the text, such as
       * the ids of the bookmarks it found. Present only for a tool that opted
       * in, and only when it was 16 KiB of JSON or less. It is untrusted: the
       * tool may have built it from model output, a page or a server. Read it
       * as data, check its shape, and never render it as HTML.
       */
      details?: unknown;
    }
  | {
      /**
       * Interface the model generated: A2UI messages from agent to renderer,
       * checked by the host, in the order the model wrote them. The protocol
       * does not look inside them. A client draws them only with a renderer
       * for A2UI. Without one it shows that something was left out.
       */
      type: "a2ui";
      messages: unknown[];
    }
  | {
      /**
       * A mark in the transcript: from here on the model reads `summary` in
       * place of the first part of the conversation, because all of it no
       * longer fits. Nothing was removed from the transcript. `summary` is
       * model output, and empty when no summary could be made. `tokens` is the
       * host's estimate of the size of what the model was about to be sent.
       */
      type: "compaction";
      summary: string;
      tokens: number;
    }
  | {
      /**
       * An image the user attached. The transcript names it. Its content is
       * read with `attachment.get`, so that a session with images is as quick
       * to load as one without.
       */
      type: "image";
      attachmentId: string;
      mediaType: ImageMediaType;
      name?: string;
    };

/** The kinds of image an input may carry. All are drawn by an `<img>` and none can run script. */
export type ImageMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp";

/** An image the user attaches to an input. `data` is the file in base64. */
export interface ImageInput {
  mediaType: ImageMediaType;
  data: string;
  name?: string;
}

/** A stored attachment with its content, in base64. */
export interface Attachment {
  id: string;
  mediaType: ImageMediaType;
  name?: string;
  data: string;
}

/** What a client can draw of A2UI, sent with a run. */
export interface A2uiCapabilities {
  /** The catalogs the client's renderer holds. */
  supportedCatalogIds: string[];
}

/**
 * A run's input that is not text the user typed. `a2ui.action` carries the
 * A2UI `action` message a renderer built when the user pressed a button of a
 * generated surface.
 */
export type StructuredInput = { kind: "a2ui.action"; message: unknown };

/** What a run starts from. */
export type RunInput = string | StructuredInput;

/**
 * How much the model reasons before it answers, in pi's levels. `"off"` asks
 * for no reasoning, which is what a run gets when nobody names a level. A
 * model whose info says `reasoning: false` is asked for none at any level.
 * `"xhigh"` and `"max"` reach only models that have them: pi sends the
 * highest level a model has to the others.
 */
export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/** A message as clients show it. The model-facing history is kept apart from it. */
export interface Message {
  id: string;
  role: "user" | "assistant" | "tool";
  parts: Part[];
  createdAt: number;
  runId?: string;
  model?: ModelRef;
  /** Set on an assistant message when its model request has finished. */
  usage?: Usage;
}

/** Names one model of one provider that the user configured. */
export interface ModelRef {
  providerId: string;
  modelId: string;
}

/** A session without its messages, as a list shows it. */
export interface SessionSummary {
  id: string;
  /** Set by `session.rename`, or taken from the first input. */
  title: string;
  createdAt: number;
  /** When the session was created or last given input. Lists are ordered by it. */
  updatedAt: number;
  /**
   * The number of the last event of the session. It grows by one per event,
   * except when a host takes the session over from one that disappeared.
   */
  sequence: number;
  run: Run | null;
  /** The model of the last run. Absent when it ran on the host's own model. */
  model?: ModelRef;
  messageCount: number;
}

/** The client-visible state of a session. */
export interface Session extends Omit<SessionSummary, "messageCount"> {
  messages: Message[];
}

/** One page of `session.list`, newest first. */
export interface SessionPage {
  sessions: SessionSummary[];
  /** Pass it as `cursor` to get the next page. Absent on the last one. */
  nextCursor?: string;
}

export interface MemoryEntry {
  id: string;
  scope: string;
  text: string;
  tags: string[];
}

/**
 * A change to one session. `sequence` grows by one per event, so a client
 * applies the next one, ignores an old one and asks for a snapshot when there
 * is a gap.
 */
export type SessionEvent = {
  sessionId: string;
  sequence: number;
} & ( // The whole session. A client receives it on subscribe and when it resynchronizes.
  | { kind: "snapshot"; snapshot: Session }
  | { kind: "message.added"; message: Message }
  // Text appended to part `part` of a message. When `part` equals the number
  // of parts, a new part of `type` starts with this text.
  | {
      kind: "message.delta";
      messageId: string;
      part: number;
      type: "text" | "thinking";
      text: string;
    }
  // A message replaced as a whole, for example when a tool call changes status.
  | { kind: "message.updated"; message: Message }
  | { kind: "run.updated"; run: Run }
  | {
      kind: "session.updated";
      title: string;
      updatedAt: number;
      model?: ModelRef;
    }
  | { kind: "session.deleted" }
);

/**
 * Progress of a task invocation that asked for it. Keyed by the invocation
 * id, never persisted and never numbered: a task has no record to
 * resynchronize from.
 */
export type TaskEvent = {
  taskId: string;
} & ( // Text appended to the model's reply.
  | { kind: "task.delta"; text: string }
  | { kind: "task.tool"; tool: ToolCallRecord }
);

/**
 * Something changed that belongs to no session. `providers.changed` says that
 * the providers, their keys, their models or the default model are no longer
 * what a client last read. It carries no detail: the client reads again.
 */
export type HostEvent =
  | { kind: "providers.changed" }
  // For the client that provided the tool, and no one else: run it and answer with `tools.result`.
  | {
      kind: "tool.invoke";
      providerId: string;
      invocationId: string;
      tool: string;
      args: unknown;
    }
  // The run no longer waits for that invocation.
  | { kind: "tool.cancel"; providerId: string; invocationId: string };

/** Everything a host pushes to its clients. */
export type HarnessEvent = SessionEvent | TaskEvent | HostEvent;

/** Token counts summed over every model request of one task invocation. */
export type TaskUsage = Usage;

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

/**
 * How a host reaches a provider: a built-in pi-ai provider, or an endpoint the
 * user adds by URL that speaks one API. A host offers the kinds it was built
 * with. The list grows in minor releases, and a client accepts a kind it does
 * not know.
 */
export type ProviderKind =
  | "builtin"
  /** OpenAI's Chat Completions API, which most gateways and local servers speak. */
  | "openai-compatible"
  /** Anthropic's Messages API. */
  | "anthropic-compatible"
  /** OpenAI's Responses API. */
  | "openai-responses"
  /** The Responses API of an Azure OpenAI resource. Model ids are deployment names. */
  | "azure-openai";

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

/** What a host answers to `hello`. */
export interface HostInfo {
  /** The protocol versions the host accepts, in ascending order. */
  protocol: number[];
  /** Optional features, such as `"providers"` for a host with a provider registry. */
  capabilities: string[];
  /** Present when the host can answer with A2UI: the specification version and its catalogs. */
  a2ui?: { version: string; catalogIds: string[] };
  /**
   * The kinds of endpoint a user may add at this host. Absent on a host
   * without a provider registry, and on one from before this field.
   */
  providerKinds?: ProviderKind[];
}

/** What the browser reports about the origin's storage. */
export interface StorageUsage {
  /** Bytes in use, when the browser says. */
  usage?: number;
  /** Bytes available to the origin, when the browser says. */
  quota?: number;
  /** True when the browser will not evict the data under storage pressure. */
  persisted: boolean;
}

/** Versioned request envelope sent from a client to a runtime host. */
export type Command = {
  v: typeof PROTOCOL_VERSION;
} & ( // Answered at any `v`, so that a client can find a version both sides speak.
  | { type: "hello" }
  | { type: "session.create" }
  | { type: "session.get"; sessionId: string }
  // Newest first. `limit` defaults to 50.
  | { type: "session.list"; limit?: number; cursor?: string }
  | { type: "session.rename"; sessionId: string; title: string }
  // Removes the session with its messages, history and runs. Refused while a run is active.
  | { type: "session.delete"; sessionId: string }
  | {
      type: "run.start";
      sessionId: string;
      requestId: string;
      input: RunInput;
      /** Omit to use the host's default model. */
      model?: ModelRef;
      /** What this client can draw of A2UI. Omit, and the run contains none. */
      a2ui?: A2uiCapabilities;
      /**
       * Images that go with the input. The model must be one that reads
       * images, or the command fails with `MODEL_INPUT_UNSUPPORTED`.
       */
      images?: ImageInput[];
      /**
       * Clients whose tools this run uses when several provide a tool of the
       * same name, as two tabs of one application do. The SDK names the
       * provider of the client that starts the run.
       */
      toolProviders?: string[];
      /**
       * What to do when the session has a run in progress at this host.
       * `"steer"`, the default, gives the input to that run: the model reads it
       * before its next request. `"follow-up"` gives it once the run would
       * otherwise end. `"reject"` fails with `SESSION_BUSY`.
       */
      whenBusy?: "steer" | "follow-up" | "reject";
      /**
       * How much the model reasons before it answers. Omit for the host's
       * default, which is `"off"` unless the application set one. Input that
       * a running run takes keeps the level of that run.
       */
      thinkingLevel?: ThinkingLevel;
    }
  // Go on after an interrupted run, in a new run. Every tool call of that run
  // whose outcome is unknown needs a decision: ask the model to run it again,
  // or have it treated as failed. Without one the command fails with `DECISION_REQUIRED`.
  | {
      type: "run.resume";
      sessionId: string;
      requestId: string;
      decisions?: Record<string, "retry" | "fail">;
      /** Omit to use the model of the interrupted run. */
      model?: ModelRef;
      a2ui?: A2uiCapabilities;
      toolProviders?: string[];
      /** Omit for the host's default. The level of the interrupted run is not kept. */
      thinkingLevel?: ThinkingLevel;
    }
  | { type: "run.cancel"; runId: string }
  // The content of an image that a message of the session names.
  | { type: "attachment.get"; sessionId: string; attachmentId: string }
  | { type: "memory.put"; entry: MemoryEntry }
  | { type: "memory.search"; scope: string; query: string; tags: string[] }
  | { type: "memory.delete"; scope: string; id: string }
  | { type: "task.list" }
  // `id` names this invocation so that `task.cancel` can reach it. `input` must be a JSON value.
  // With `progress` the host emits `task.delta` and `task.tool` events for this invocation.
  | {
      type: "task.run";
      id: string;
      name: string;
      input?: unknown;
      progress?: boolean;
    }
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
  | { type: "storage.usage" }
  // Asks the browser not to evict the data. Some browsers ask the user.
  | { type: "storage.persist" }
  // Answers a pending approval of a run. `remember: "session"` allows the tool for the rest of the session.
  | {
      type: "approval.resolve";
      approvalId: string;
      decision: "allow" | "deny";
      remember?: "session";
    }
  // The tools this client provides, replacing what it provided before. An
  // empty list withdraws them. Sent again regularly, as a sign of life.
  | { type: "tools.provide"; providerId: string; tools: ToolSpec[] }
  | {
      type: "tools.result";
      invocationId: string;
      text: string;
      isError: boolean;
    }
);

/** The only contract between a client and a host, whatever carries it. */
export interface ClientTransport {
  request(command: Command): Promise<unknown>;
  subscribe(listener: (event: HarnessEvent) => void): () => void;
  /**
   * Calls `listener` each time the transport reached its host again after
   * losing it, which may be a host that started anew and missed events.
   * The client then loads the sessions it follows and announces its tools
   * again. It never sends another command again: a request in flight at the
   * loss rejects with `DISCONNECTED`. A transport that never reconnects
   * leaves this out.
   */
  onReconnect?(listener: () => void): () => void;
}
