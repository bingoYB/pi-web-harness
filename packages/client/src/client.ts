import {
  type A2uiCapabilities,
  type Attachment,
  type ClientTransport,
  type Command,
  HarnessError,
  type HarnessEvent,
  type HostInfo,
  type ImageInput,
  isAttachment,
  isHostInfo,
  isMemoryEntry,
  isModelInfo,
  isModelRef,
  isProbeResult,
  isProviderInfo,
  isSession,
  isSessionPage,
  isStorageUsage,
  isTaskInfo,
  isTaskResult,
  type MemoryEntry,
  type ModelInfo,
  type ModelRef,
  PROTOCOL_VERSION,
  type ProbeResult,
  type ProviderInfo,
  type ProviderProfile,
  type RunInput,
  type Session,
  type SessionEvent,
  type SessionPage,
  type StorageUsage,
  type TaskEvent,
  type TaskInfo,
  type TaskRef,
  type TaskResult,
  type ThinkingLevel,
} from "@pi-web-harness/protocol";
import { applyEvent } from "./session-state.js";
import { type ClientTool, provideTools, type StopProviding } from "./tools.js";

/** Progress of a running task: text appended to the reply, or a tool changing state. */
export type TaskProgress =
  | { type: "text"; text: string }
  | { type: "tool"; tool: Extract<TaskEvent, { kind: "task.tool" }>["tool"] };

export interface TaskRunOptions {
  /** Aborting it cancels the invocation, which then rejects with `TASK_CANCELLED`. */
  signal?: AbortSignal;
  /**
   * Called while the task runs, with the reply as it is written and the tools
   * as they run. The result still arrives whole when the task resolves.
   */
  onProgress?: (progress: TaskProgress) => void;
}

/** What a session subscriber receives: the session after an event, and the event. */
export interface SessionUpdate {
  session: Session;
  event: SessionEvent;
}

/** Events held back while a gap is being closed. Past this many, the oldest go. */
const MAX_PENDING = 2000;
/** How soon a snapshot is asked for again when the last one did not close the gap. */
const RESYNC_INTERVAL = 250;

/** A command without its version, which `createClient` adds. */
type Unversioned = Command extends infer C
  ? C extends unknown
    ? Omit<C, "v">
    : never
  : never;

/** The input is optional only for tasks whose input type allows `undefined`. */
type TaskArgs<TInput> = undefined extends TInput
  ? [input?: TInput, options?: TaskRunOptions]
  : [input: TInput, options?: TaskRunOptions];

function session(value: unknown) {
  if (!isSession(value))
    throw new HarnessError("BAD_RESPONSE", "Invalid session snapshot");
  return value;
}
function runId(result: unknown) {
  if (
    !result ||
    typeof result !== "object" ||
    !("id" in result) ||
    typeof result.id !== "string"
  )
    throw new HarnessError("BAD_RESPONSE", "Expected run id");
  return { id: result.id };
}

/** How many providers a command may name. The host's check allows as many. */
const MAX_PROVIDERS = 16;

/**
 * An application's side of a harness: the commands it sends to the host, and
 * the events it hears back. `createClient` makes one over a transport, and
 * every adapter hands one out.
 */
export interface HarnessClient {
  /**
   * Every event the host sends, as it arrives: changes to any session,
   * progress of tasks, and notices such as `providers.changed`. To follow
   * one session, `sessions.subscribe` is easier: it keeps the state for you.
   *
   * After the transport reconnects, the listener also gets one `snapshot`
   * event for each session this client follows with `sessions.subscribe`,
   * since events sent meanwhile were missed.
   */
  subscribe(listener: (event: HarnessEvent) => void): () => void;
  /** The protocol versions and optional features of the host. */
  hello(): Promise<HostInfo>;
  sessions: {
    create(): Promise<Session>;
    get(sessionId: string): Promise<Session>;
    /** Sessions without their messages, newest first, a page at a time. */
    list(options?: { limit?: number; cursor?: string }): Promise<SessionPage>;
    rename(sessionId: string, title: string): Promise<void>;
    /** Removes the session and its history. Rejects with `SESSION_BUSY` while it has an active run. */
    delete(sessionId: string): Promise<void>;
    /**
     * Follow one session. The listener gets the session after every change,
     * starting with a snapshot. Events arrive as small changes. When one is
     * missed, the client loads a snapshot and carries on from there, so the
     * session it reports is always a state the host had. Returns the function
     * that stops following.
     */
    subscribe(
      sessionId: string,
      listener: (update: SessionUpdate) => void,
      onError?: (error: unknown) => void,
    ): () => void;
  };
  approvals: {
    /**
     * Answer a tool call that waits for the user. It is in `run.approvals`
     * of the session. `remember: "session"` allows the tool for the rest of
     * the session.
     */
    resolve(
      approvalId: string,
      decision: "allow" | "deny",
      options?: { remember?: "session" },
    ): Promise<void>;
  };
  tools: {
    /**
     * Offer tools that run in this client, for as long as it is connected.
     * Returns the function that stops it. Await its `ready` to learn whether
     * the host accepted them.
     */
    provide(tools: ClientTool[]): StopProviding;
  };
  runs: {
    /** Start a run in a session, or give input to the one that is going. Resolves to the run's id. */
    start(input: {
      sessionId: string;
      /** Text, or a structured input such as an action on generated interface. */
      input: RunInput;
      requestId?: string;
      /** One of the user's models. Omit to run on the host's default model. */
      model?: ModelRef;
      /** What this client can draw of A2UI. Omit, and the answer is text. */
      a2ui?: A2uiCapabilities;
      /** Images that go with the input, for a model that reads images. */
      images?: ImageInput[];
      /** Whose tools the run uses when several clients provide one of the same name. Default: this client's. */
      toolProviders?: string[];
      /**
       * When the session is running: `"steer"` (default) hands the input to
       * that run, `"follow-up"` hands it over once the run would end, and
       * `"reject"` fails with `SESSION_BUSY`. The id returned is then the id
       * of the run that took the input.
       */
      whenBusy?: "steer" | "follow-up" | "reject";
      /**
       * How much the model reasons before it answers. Omit for the host's
       * default. A model that does not reason is asked for none. Input a
       * running run takes keeps that run's level.
       */
      thinkingLevel?: ThinkingLevel;
    }): Promise<{ id: string }>;
    /**
     * Go on after an interrupted run, in a new run. `decisions` says, for
     * each tool call of that run whose status is `"unknown"`, whether the
     * model is asked to run it again (`"retry"`) or to treat it as failed
     * (`"fail"`). The harness never repeats such a call by itself.
     */
    resume(input: {
      sessionId: string;
      decisions?: Record<string, "retry" | "fail">;
      requestId?: string;
      model?: ModelRef;
      a2ui?: A2uiCapabilities;
      toolProviders?: string[];
      /** Omit for the host's default. The level of the interrupted run is not kept. */
      thinkingLevel?: ThinkingLevel;
    }): Promise<{ id: string }>;
    cancel(runId: string): Promise<void>;
  };
  attachments: {
    /** The content of an image that a message names, in base64. */
    get(sessionId: string, attachmentId: string): Promise<Attachment>;
  };
  tasks: {
    list(): Promise<TaskInfo[]>;
    /**
     * Run a task registered at the host. Pass its name, or its definition to
     * get typed input and output. Only the name is sent.
     */
    run<TInput = unknown, TOutput = unknown>(
      task: string | TaskRef<TInput, TOutput>,
      ...args: TaskArgs<TInput>
    ): Promise<TaskResult<TOutput>>;
    /** A function that runs one task: `const translate = client.tasks.bind(translateTask)`. */
    bind<TInput = unknown, TOutput = unknown>(
      task: string | TaskRef<TInput, TOutput>,
    ): (...args: TaskArgs<TInput>) => Promise<TaskResult<TOutput>>;
  };
  /**
   * The model providers the user configured. A host needs a provider registry
   * for these. Without one they reject with `PROVIDERS_UNAVAILABLE`.
   */
  providers: {
    list(): Promise<ProviderInfo[]>;
    /** Create a provider, or replace the one with the same id. Its key is kept. */
    put(provider: ProviderProfile): Promise<ProviderInfo>;
    /** Also removes the provider's key. */
    delete(providerId: string): Promise<void>;
    /** Store the provider's API key. It can be replaced or cleared, never read back. */
    setCredential(providerId: string, apiKey: string): Promise<void>;
    clearCredential(providerId: string): Promise<void>;
    /**
     * Check that the provider can be used from the host. With `modelId` the
     * test is a real completion of a few tokens. Without it the endpoint
     * lists its models. A failed test resolves with the reason.
     */
    test(providerId: string, modelId?: string): Promise<ProbeResult>;
  };
  models: {
    /** The models a run can name. Empty on a host that runs one fixed model. */
    list(options?: {
      providerId?: string;
      refresh?: boolean;
    }): Promise<ModelInfo[]>;
    /** The model that runs and tasks use when they name none. */
    getDefault(): Promise<ModelRef | null>;
    setDefault(model: ModelRef | null): Promise<void>;
  };
  memory: {
    put(entry: MemoryEntry): Promise<void>;
    delete(scope: string, id: string): Promise<void>;
    search(
      scope: string,
      query?: string,
      tags?: string[],
    ): Promise<MemoryEntry[]>;
  };
  storage: {
    /** How much of the origin's storage is in use, as far as the browser says. */
    usage(): Promise<StorageUsage>;
    /**
     * Ask the browser not to evict the stored data under storage pressure.
     * Some browsers ask the user. Resolves to whether it was granted.
     */
    persist(): Promise<boolean>;
  };
}

/** Call a listener; one that throws does not keep the others from hearing. */
function safely(call: () => void) {
  try {
    call();
  } catch (error) {
    console.error("Event subscriber failed", error);
  }
}

/** A client that sends its commands over `transport`. */
export function createClient(transport: ClientTransport): HarnessClient {
  const send = (command: Unversioned) =>
    transport.request({ v: PROTOCOL_VERSION, ...command } as Command);
  const get = async (sessionId: string) =>
    session(await send({ type: "session.get", sessionId }));
  /** What this client provides in tools. A run it starts uses these before another client's of the same name. */
  const provisions = new Set<StopProviding>();
  const own = () => {
    for (const provision of provisions)
      if (!provision.active) provisions.delete(provision);
    // The newest come first to mind when a page provides many. A command
    // takes sixteen at most.
    return provisions.size
      ? {
          toolProviders: [...provisions]
            .slice(-MAX_PROVIDERS)
            .map((one) => one.providerId),
        }
      : {};
  };
  /** The listeners of `subscribe`, which also hear the snapshots loaded after a reconnect. */
  const listeners = new Set<(event: HarnessEvent) => void>();
  /** The sessions this client follows, and how each subscription takes a snapshot. */
  const followed = new Map<string, Set<(snapshot: Session) => void>>();
  /**
   * A host reached again may have started anew, and events were missed
   * meanwhile. Load each followed session once, and hand the snapshot to its
   * subscriptions and, as a `snapshot` event, to every listener. Reading is
   * safe to repeat; no other command is sent again. A load that fails is
   * left to the next reconnect.
   */
  transport.onReconnect?.(() => {
    for (const sessionId of followed.keys())
      get(sessionId).then(
        (snapshot) => {
          const takers = followed.get(sessionId);
          // No longer followed: nobody asked for it any more.
          if (!takers) return;
          const event: SessionEvent = {
            kind: "snapshot",
            sessionId,
            sequence: snapshot.sequence,
            snapshot,
          };
          for (const take of [...takers]) safely(() => take(snapshot));
          for (const listener of [...listeners]) safely(() => listener(event));
        },
        () => undefined,
      );
  });
  async function runTask<TInput = unknown, TOutput = unknown>(
    task: string | TaskRef<TInput, TOutput>,
    ...[input, options]: TaskArgs<TInput>
  ): Promise<TaskResult<TOutput>> {
    const name = typeof task === "string" ? task : task.name;
    const signal = options?.signal;
    if (signal?.aborted)
      throw new HarnessError("TASK_CANCELLED", `Task "${name}" was cancelled`);
    const id = crypto.randomUUID();
    const cancel = () => {
      // The run itself reports the outcome, so a failed cancel has nothing to add.
      void send({ type: "task.cancel", id }).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    const onProgress = options?.onProgress;
    const off = onProgress
      ? transport.subscribe((event) => {
          if (!("taskId" in event) || event.taskId !== id) return;
          onProgress(
            event.kind === "task.delta"
              ? { type: "text", text: event.text }
              : { type: "tool", tool: event.tool },
          );
        })
      : undefined;
    try {
      const result = await send({
        type: "task.run",
        id,
        name,
        input,
        ...(onProgress ? { progress: true } : {}),
      });
      if (!isTaskResult(result))
        throw new HarnessError("BAD_RESPONSE", "Invalid task result");
      return result as TaskResult<TOutput>;
    } finally {
      off?.();
      signal?.removeEventListener("abort", cancel);
    }
  }
  return {
    subscribe(listener) {
      // Its own function, so that the same listener subscribed twice is two subscriptions.
      const own = (event: HarnessEvent) => listener(event);
      listeners.add(own);
      const off = transport.subscribe(own);
      return () => {
        listeners.delete(own);
        off();
      };
    },
    async hello() {
      const info = await send({ type: "hello" });
      if (!isHostInfo(info))
        throw new HarnessError("BAD_RESPONSE", "Invalid host description");
      return info;
    },
    sessions: {
      create: async () => session(await send({ type: "session.create" })),
      get,
      async list(options = {}) {
        const page = await send({ type: "session.list", ...options });
        if (!isSessionPage(page))
          throw new HarnessError("BAD_RESPONSE", "Invalid session list");
        return page;
      },
      async rename(sessionId, title) {
        await send({ type: "session.rename", sessionId, title });
      },
      async delete(sessionId) {
        await send({ type: "session.delete", sessionId });
      },
      subscribe(sessionId, listener, onError) {
        let state: Session | undefined;
        let active = true;
        let loading = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        // Events that arrived ahead of the state.
        let pending: SessionEvent[] = [];
        function deliver(next: Session, event: SessionEvent) {
          state = next;
          listener({ session: next, event });
        }
        /**
         * Apply what is next in line. Returns true when events stay behind
         * that cannot be applied, which means some were missed.
         */
        function drain(): boolean {
          if (!state) return false;
          pending.sort((a, b) => a.sequence - b.sequence);
          while (pending.length) {
            const [event] = pending;
            if (event.sequence > state.sequence + 1) return true;
            pending.shift();
            if (event.sequence <= state.sequence) continue;
            const next = applyEvent(state, event);
            // An event that does not fit means the state is not what the host has.
            if (!next) {
              pending = [];
              return true;
            }
            deliver(next, event);
          }
          return false;
        }
        function adopt(snapshot: Session) {
          if (state && snapshot.sequence <= state.sequence) return;
          deliver(snapshot, {
            kind: "snapshot",
            sessionId,
            sequence: snapshot.sequence,
            snapshot,
          });
        }
        /** Take a snapshot the client loaded. */
        function take(snapshot: Session) {
          if (!active) return;
          adopt(snapshot);
          // A host that does not own the run serves its last stored state,
          // which can be older than the events held back. Ask again soon:
          // the owner stores the run's progress about once a second.
          if (drain()) load(RESYNC_INTERVAL);
        }
        /** Ask for a snapshot, now or after `delay`, but never twice at once. */
        function load(delay = 0) {
          if (!active || loading || retry !== undefined) return;
          if (delay) {
            retry = setTimeout(() => {
              retry = undefined;
              load();
            }, delay);
            return;
          }
          loading = true;
          get(sessionId)
            .then((snapshot) => {
              loading = false;
              take(snapshot);
            })
            .catch((error) => {
              loading = false;
              if (active) onError?.(error);
            });
        }
        const off = transport.subscribe((event) => {
          if (
            !active ||
            !("sessionId" in event) ||
            event.sessionId !== sessionId
          )
            return;
          // A snapshot replaces the state, when it is newer.
          if (event.kind === "snapshot") adopt(event.snapshot);
          else {
            pending.push(event);
            if (pending.length > MAX_PENDING) pending.shift();
          }
          if (drain()) load();
        });
        // After a reconnect the client loads the session once for all its subscriptions.
        const takers = followed.get(sessionId) ?? new Set();
        followed.set(sessionId, takers.add(take));
        load();
        return () => {
          active = false;
          clearTimeout(retry);
          off();
          takers.delete(take);
          if (!takers.size && followed.get(sessionId) === takers)
            followed.delete(sessionId);
        };
      },
    },
    approvals: {
      async resolve(approvalId, decision, options = {}) {
        await send({
          type: "approval.resolve",
          approvalId,
          decision,
          ...(options.remember ? { remember: options.remember } : {}),
        });
      },
    },
    tools: {
      provide(tools) {
        const provision = provideTools(transport, tools);
        provisions.add(provision);
        return provision;
      },
    },
    runs: {
      async start(input) {
        return runId(
          await send({
            type: "run.start",
            ...own(),
            ...input,
            requestId: input.requestId ?? crypto.randomUUID(),
          }),
        );
      },
      async resume(input) {
        return runId(
          await send({
            type: "run.resume",
            ...own(),
            ...input,
            requestId: input.requestId ?? crypto.randomUUID(),
          }),
        );
      },
      async cancel(runId) {
        await send({ type: "run.cancel", runId });
      },
    },
    attachments: {
      async get(sessionId, attachmentId) {
        const file = await send({
          type: "attachment.get",
          sessionId,
          attachmentId,
        });
        if (!isAttachment(file))
          throw new HarnessError("BAD_RESPONSE", "Invalid attachment");
        return file;
      },
    },
    tasks: {
      async list() {
        const list = await send({ type: "task.list" });
        if (!Array.isArray(list) || !list.every(isTaskInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid task list");
        return list;
      },
      run: runTask,
      bind<TInput = unknown, TOutput = unknown>(
        task: string | TaskRef<TInput, TOutput>,
      ) {
        return (...args: TaskArgs<TInput>) =>
          runTask<TInput, TOutput>(task, ...args);
      },
    },
    providers: {
      async list() {
        const list = await send({ type: "provider.list" });
        if (!Array.isArray(list) || !list.every(isProviderInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid provider list");
        return list;
      },
      async put(provider) {
        const saved = await send({ type: "provider.put", provider });
        if (!isProviderInfo(saved))
          throw new HarnessError("BAD_RESPONSE", "Invalid provider");
        return saved;
      },
      async delete(providerId) {
        await send({ type: "provider.delete", providerId });
      },
      async setCredential(providerId, apiKey) {
        await send({ type: "credential.set", providerId, apiKey });
      },
      async clearCredential(providerId) {
        await send({ type: "credential.clear", providerId });
      },
      async test(providerId, modelId) {
        const result = await send({
          type: "provider.test",
          providerId,
          modelId,
        });
        if (!isProbeResult(result))
          throw new HarnessError("BAD_RESPONSE", "Invalid test result");
        return result;
      },
    },
    models: {
      async list(options = {}) {
        const list = await send({ type: "model.list", ...options });
        if (!Array.isArray(list) || !list.every(isModelInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid model list");
        return list;
      },
      async getDefault() {
        const model = await send({ type: "model.default" });
        if (model !== null && !isModelRef(model))
          throw new HarnessError("BAD_RESPONSE", "Invalid default model");
        return model;
      },
      async setDefault(model) {
        await send({ type: "model.setDefault", model });
      },
    },
    memory: {
      async put(entry) {
        await send({ type: "memory.put", entry });
      },
      async delete(scope, id) {
        await send({ type: "memory.delete", scope, id });
      },
      async search(scope, query = "", tags = []) {
        const entries = await send({
          type: "memory.search",
          scope,
          query,
          tags,
        });
        if (!Array.isArray(entries) || !entries.every(isMemoryEntry))
          throw new HarnessError("BAD_RESPONSE", "Invalid memory entries");
        return entries;
      },
    },
    storage: {
      async usage() {
        const usage = await send({ type: "storage.usage" });
        if (!isStorageUsage(usage))
          throw new HarnessError("BAD_RESPONSE", "Invalid storage usage");
        return usage;
      },
      async persist() {
        return (await send({ type: "storage.persist" })) === true;
      },
    },
  };
}
