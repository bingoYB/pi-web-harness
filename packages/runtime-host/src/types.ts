import type {
  AgentMessage,
  AgentOptions,
  AgentTool,
  StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Store } from "@pi-web/persistence";
import type {
  ClientTransport,
  ModelInfo,
  ModelRef,
  Part,
  ProbeResult,
  ProviderInfo,
  ProviderProfile,
  StructuredInput,
  TaskRef,
  ThinkingLevel,
} from "@pi-web/protocol";
import type { TraceEvent } from "./trace.js";

/** Whether a tool call runs at once, waits for the user's yes, or is refused. */
export type ToolPolicy = "auto" | "ask" | "deny";

/**
 * What the approval prompt shows of one call, and what it offers. The host
 * writes it, but it may quote what the model wrote, such as an id it could not
 * find. A client shows every text of it as text, next to the arguments.
 */
export interface ApprovalPrompt {
  /** What the call does, in a few words: "Delete bookmark". Default: the tool's `label`, when it is not the name. */
  title?: string;
  /** What the call acts on, looked up by the host: the title of the bookmark whose id the model gave. */
  target?: string;
  /** What happens when it is allowed: "It moves to the trash, where it can be restored." */
  description?: string;
  /** The call removes or overwrites something. The prompt makes the yes look like it. */
  destructive?: boolean;
  /**
   * Whether the user may allow the tool for the rest of the session. Default
   * true. With `false` the prompt offers no such answer, and the host takes
   * one as a yes to this call alone. A call whose prompt says `false` is
   * asked about even when the tool was allowed for the session before.
   */
  remember?: boolean;
}

/** An `ApprovalPrompt`, or a function that makes one for a call. It may look things up. */
export type ApprovalPromptSource =
  | ApprovalPrompt
  | ((
      call: ToolCallInfo,
      signal: AbortSignal,
    ) => ApprovalPrompt | undefined | Promise<ApprovalPrompt | undefined>);

// biome-ignore lint/suspicious/noExplicitAny: a host registers tools with heterogeneous parameter schemas
export type HostTool = AgentTool<any> & {
  /** Default `"auto"`. `"ask"` shows the call to the user first. */
  policy?: ToolPolicy;
  /** How the approval prompt shows a call of this tool. Read only when the call asks. */
  approval?: ApprovalPromptSource;
};

/** Tools that are found while the host runs, such as those of an MCP server. */
export interface ToolSource {
  /**
   * Called when a run starts. A source that throws, or does not answer in
   * time, adds no tools to that run.
   */
  tools(signal: AbortSignal): Promise<HostTool[]> | HostTool[];
}

/** A tool call the host is about to carry out. */
export interface ToolCallInfo {
  sessionId: string;
  runId: string;
  tool: string;
  /** The arguments as the model wrote them. */
  args: unknown;
  /** True for a tool a client provides, false for one of the host's own. */
  provided: boolean;
}

type UserMessage = Extract<AgentMessage, { role: "user" }>;

/** A pi-ai model object. */
export type HostModel = Parameters<StreamFn>[0];

/**
 * How the host keeps what it sends the model within the model's context
 * window. When the history no longer fits, the host has the model summarize
 * its first part, and from then on sends the summary in place of that part.
 * The transcript keeps every message.
 */
export interface CompactionOptions {
  /** Tokens the model can read. Default: the `contextWindow` of the model. */
  contextWindow?: number;
  /**
   * Tokens kept free for the answer, and for the error of the host's
   * estimate. Default: the model's `maxTokens`, at most a quarter of the window.
   */
  reserveTokens?: number;
  /** Tokens at the end of the history that are never summarized. Default 20 000, at most half of what may be sent. */
  keepRecentTokens?: number;
}

/** A model and the function that streams from it. */
export interface ModelBinding {
  model: HostModel;
  streamFn: StreamFn;
  /** Which configured model this is. Absent for a model the application wired in. */
  ref?: ModelRef;
  /**
   * Remove secrets from a provider's error message before it is stored and
   * shown. A gateway may echo the key it was sent.
   */
  redact?(message: string): Promise<string>;
}

/** Turns a model reference into a binding, once per run and per task invocation. */
export interface ModelResolver {
  /** `ref` is undefined when the caller named no model. Answer with the default one. */
  resolve(
    ref: ModelRef | undefined,
    signal: AbortSignal,
  ): Promise<ModelBinding>;
}

/**
 * A resolver whose providers the user manages at run time. The host maps the
 * `provider.*`, `credential.*` and `model.*` commands onto it. No method
 * returns a stored key.
 */
export interface ProviderRegistry extends ModelResolver {
  listProviders(): Promise<ProviderInfo[]>;
  putProvider(profile: ProviderProfile): Promise<ProviderInfo>;
  /** Also removes the provider's credential. */
  deleteProvider(providerId: string): Promise<void>;
  setCredential(providerId: string, apiKey: string): Promise<void>;
  clearCredential(providerId: string): Promise<void>;
  testProvider(
    providerId: string,
    modelId: string | undefined,
    signal: AbortSignal,
  ): Promise<ProbeResult>;
  listModels(
    providerId: string | undefined,
    refresh: boolean,
    signal: AbortSignal,
  ): Promise<ModelInfo[]>;
  getDefaultModel(): Promise<ModelRef | null>;
  setDefaultModel(model: ModelRef | null): Promise<void>;
}

/** The model request for one task invocation. */
export interface TaskRequest {
  /** The user message: a string, or text and image parts. */
  prompt: UserMessage["content"];
  systemPrompt?: string;
  /** Tools the model may call. They need `loop: true`. */
  tools?: HostTool[];
  /**
   * `false` (default): one model request, then the result.
   * `true`: the model may call tools and is asked again until it answers, as in an agent run.
   */
  loop?: boolean;
  /** Upper bound on model requests when `loop` is true. Default 8. */
  maxTurns?: number;
  temperature?: number;
  /** Maximum tokens generated per model request. */
  maxTokens?: number;
  /**
   * How much the model reasons before it answers. Default `"off"`: a task
   * does not take the host's `thinkingLevel`. A model whose info says
   * `reasoning: false` is asked for none. Reasoning tokens count toward
   * `maxTokens` at an OpenAI-compatible endpoint, so a small limit can leave
   * no room for the answer.
   */
  thinkingLevel?: ThinkingLevel;
  /**
   * Replaces the host's default model for this invocation: a reference to a
   * model the user configured, or a pi-ai model object that the default
   * binding can stream from.
   */
  model?: ModelRef | HostModel;
  /** Replaces the definition's `outputSchema` for this invocation. */
  outputSchema?: object;
}

export interface TaskContext {
  /** Aborted when the invocation is cancelled or the host is disposed. */
  signal: AbortSignal;
}

/**
 * A single-purpose model call with a fixed prompt, registered at the host and
 * invoked by name. It never reads or writes a session.
 */
export interface TaskDefinition<TInput = unknown, TOutput = unknown>
  extends TaskRef<TInput, TOutput> {
  description?: string;
  /** JSON Schema of the input. The input is checked against it before `prepare` runs. */
  inputSchema?: object;
  /** JSON Schema of the result. With it the task resolves to a checked value instead of text. */
  outputSchema?: object;
  /**
   * How the model is asked for a result that has a schema.
   * `"tool"` (default): through a result tool that carries the schema, enforced by the provider where it can be.
   * `"text"`: the schema goes into the system prompt and the reply is parsed. For models that cannot call tools.
   */
  outputMode?: "tool" | "text";
  /** Build the model request for one invocation. Runs in the host, so it may read host state. */
  prepare(
    input: TInput,
    context: TaskContext,
  ): TaskRequest | Promise<TaskRequest>;
}

/** What a response format makes of an input that is not text. */
export interface InputDescription {
  /** What the model is told. */
  model: string;
  /** What the transcript shows as the user's message. */
  shown: string;
}

/** One run's use of a response format. */
export interface ResponseFormatRun {
  /** Added to the system prompt of this run. */
  systemPrompt: string;
  /** More text of the current text block of the answer. Returns the parts that are complete. */
  feed(text: string): Part[];
  /** The text block ended. Returns what was held back. The next `feed` starts a new block. */
  close(): Part[];
  /**
   * Called after each assistant message. Returns what to tell the model about
   * the blocks of that message the format refused, or nothing.
   */
  rejected?(): string | undefined;
}

/**
 * A way to answer with more than text. The host stays free of the format's
 * code: it passes the model's text through `feed` and stores the parts that
 * come back.
 */
export interface ResponseFormat {
  /** `"a2ui"` is the id the protocol carries capabilities for. */
  id: string;
  /** What `hello` reports for the format. */
  info?: { version: string; catalogIds: string[] };
  /**
   * Called once per run with what the client said it can draw. Returns
   * nothing when the client cannot draw this format: the run is then plain text.
   */
  begin(capabilities: unknown): ResponseFormatRun | undefined;
  /**
   * Turns a structured input into text. Returns nothing for a kind it does
   * not know, and throws for one it knows but finds invalid.
   */
  describeInput?(input: StructuredInput): InputDescription | undefined;
}

export interface RuntimeOptions {
  /** One fixed model, wired in by the application. Give it together with `streamFn`. */
  model?: HostModel;
  streamFn?: StreamFn;
  /**
   * Models chosen at run time, instead of `model` and `streamFn`. With a
   * provider registry here, users add and pick their own providers.
   */
  models?: ModelResolver | ProviderRegistry;
  systemPrompt?: string;
  /**
   * How much the model reasons before it answers, in runs whose `run.start`
   * or `run.resume` names no level. Default `"off"`: no reasoning is asked for,
   * and the request is what it is without this option. A model whose info
   * says `reasoning: false` is asked for none. Tasks set their own level, in
   * `TaskRequest.thinkingLevel`.
   */
  thinkingLevel?: ThinkingLevel;
  tools?: HostTool[];
  beforeToolCall?: AgentOptions["beforeToolCall"];
  /**
   * Called with `true` when the host starts its first run or task, and with
   * `false` when the last one has ended. An adapter uses it to keep the host's
   * context alive for exactly as long as there is work.
   */
  onBusy?: (busy: boolean) => void;
  /**
   * Hears of every run, model request, tool call, compaction and task once it
   * has ended, with its times and token counts and nothing of its content. The
   * harness itself reports to nobody: without this hook nothing is measured.
   */
  onTrace?: (event: TraceEvent) => void;
  /**
   * Keeps a long session within the model's context window. On by default,
   * with the limits of the model. `false` turns it off: the host then sends
   * the whole history, and the provider refuses it once it is too long.
   */
  compaction?: CompactionOptions | false;
  /**
   * What an input may carry in images. Default: 8 images of 5 MiB each. An
   * image is stored with the session and sent to the model again with every
   * request that follows, until it is summarized away.
   */
  imageLimits?: { maxCount?: number; maxBytes?: number };
  /** Tools found at run time, asked for when a run starts. A tool of `tools` wins over one of the same name. */
  toolSources?: ToolSource[];
  /** How long the tool sources may take when a run starts, in milliseconds. Default 5 000. */
  toolSourceTimeoutMs?: number;
  /**
   * Decides a tool call, before the tool's own `policy`. Return nothing to
   * leave it to that. Without either, a host tool runs at once and a tool that
   * a client provides asks the user.
   */
  toolPolicy?: (call: ToolCallInfo) => ToolPolicy | undefined;
  /**
   * How the approval prompt shows a call that asks, for any tool, including
   * those of an MCP server and those a client provides. What it returns is
   * laid over the tool's own `approval`, field by field. A function that
   * throws, or takes longer than five seconds, leaves the prompt with what
   * the tool says, and without the answer for the rest of the session.
   */
  approvalPrompt?: ApprovalPromptSource;
  /**
   * How long a call waits for the user's answer, in milliseconds. When the
   * time is up the host answers no, and the model is told that nobody
   * answered. Default: no limit, the call waits until the run ends. Values
   * above about 24.8 days (the longest timer) are cut to it.
   */
  approvalTimeoutMs?: number;
  /**
   * Characters of text one tool result may add to the conversation. What is
   * over is cut, with a line that says so. Default 40 000.
   */
  toolResultLimit?: number;
  /** How long a tool that a client provides may take, in milliseconds. Default 60 000. */
  providedToolTimeoutMs?: number;
  /** Single-purpose model calls that clients invoke by name. */
  tasks?: TaskDefinition[];
  /**
   * Ways a run can answer with more than text, such as generated interface.
   * None by default: the request to the model and the parts of an answer are
   * then exactly what they are without this option.
   */
  responseFormats?: ResponseFormat[];
  /** Defaults to a process-local store. Pass an IndexedDB store for durability. */
  store?: Store;
}

export type RuntimeHost = ClientTransport & { dispose(): Promise<void> };
