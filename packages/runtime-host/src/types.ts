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
  ProbeResult,
  ProviderInfo,
  ProviderProfile,
  TaskRef,
} from "@pi-web/protocol";

// biome-ignore lint/suspicious/noExplicitAny: a host registers tools with heterogeneous parameter schemas
export type HostTool = AgentTool<any>;

type UserMessage = Extract<AgentMessage, { role: "user" }>;

/** A pi-ai model object. */
export type HostModel = Parameters<StreamFn>[0];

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
  tools?: HostTool[];
  beforeToolCall?: AgentOptions["beforeToolCall"];
  /** Single-purpose model calls that clients invoke by name. */
  tasks?: TaskDefinition[];
  /** Defaults to a process-local store. Pass an IndexedDB store for durability. */
  store?: Store;
}

export type RuntimeHost = ClientTransport & { dispose(): Promise<void> };
