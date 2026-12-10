import {
  type ClientTransport,
  HarnessError,
  isMemoryEntry,
  isModelInfo,
  isModelRef,
  isProbeResult,
  isProviderInfo,
  isSession,
  isTaskInfo,
  isTaskResult,
  type MemoryEntry,
  type ModelInfo,
  type ModelRef,
  type ProbeResult,
  type ProviderInfo,
  type ProviderProfile,
  type SessionEvent,
  type TaskInfo,
  type TaskRef,
  type TaskResult,
} from "@pi-web/protocol";

export interface TaskRunOptions {
  /** Aborting it cancels the invocation, which then rejects with `TASK_CANCELLED`. */
  signal?: AbortSignal;
}

/** The input is optional only for tasks whose input type allows `undefined`. */
type TaskArgs<TInput> = undefined extends TInput
  ? [input?: TInput, options?: TaskRunOptions]
  : [input: TInput, options?: TaskRunOptions];

function session(value: unknown) {
  if (!isSession(value))
    throw new HarnessError("BAD_RESPONSE", "Invalid session snapshot");
  return value;
}
export function createClient(transport: ClientTransport) {
  const get = async (sessionId: string) =>
    session(await transport.request({ v: 1, type: "session.get", sessionId }));
  /**
   * Run a task registered at the host. Pass its name, or its definition to get
   * typed input and output. Only the name is sent.
   */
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
      void transport
        .request({ v: 1, type: "task.cancel", id })
        .catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const result = await transport.request({
        v: 1,
        type: "task.run",
        id,
        name,
        input,
      });
      if (!isTaskResult(result))
        throw new HarnessError("BAD_RESPONSE", "Invalid task result");
      return result as TaskResult<TOutput>;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
  return {
    sessions: {
      create: async () =>
        session(await transport.request({ v: 1, type: "session.create" })),
      get,
      list: async () => {
        const list = await transport.request({ v: 1, type: "session.list" });
        if (!Array.isArray(list))
          throw new HarnessError("BAD_RESPONSE", "Expected session list");
        return list.map(session);
      },
      subscribe(
        sessionId: string,
        listener: (e: SessionEvent) => void,
        onError?: (error: unknown) => void,
      ) {
        let latest = -1,
          active = true;
        function receive(e: SessionEvent) {
          if (active && e.sessionId === sessionId && e.sequence > latest) {
            latest = e.sequence;
            listener(e);
          }
        }
        const off = transport.subscribe(receive);
        void get(sessionId)
          .then((snapshot) =>
            receive({
              kind: "snapshot",
              sessionId,
              sequence: snapshot.sequence,
              snapshot,
            }),
          )
          .catch((e) => {
            if (active) onError?.(e);
          });
        return () => {
          active = false;
          off();
        };
      },
    },
    runs: {
      async start(input: {
        sessionId: string;
        input: string;
        requestId?: string;
        /** One of the user's models. Omit to run on the host's default model. */
        model?: ModelRef;
      }) {
        const result = await transport.request({
          v: 1,
          type: "run.start",
          ...input,
          requestId: input.requestId ?? crypto.randomUUID(),
        });
        if (
          !result ||
          typeof result !== "object" ||
          !("id" in result) ||
          typeof result.id !== "string"
        )
          throw new HarnessError("BAD_RESPONSE", "Expected run id");
        return { id: result.id };
      },
      async cancel(runId: string) {
        await transport.request({ v: 1, type: "run.cancel", runId });
      },
    },
    tasks: {
      async list(): Promise<TaskInfo[]> {
        const list = await transport.request({ v: 1, type: "task.list" });
        if (!Array.isArray(list) || !list.every(isTaskInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid task list");
        return list;
      },
      run: runTask,
      /** A function that runs one task: `const translate = client.tasks.bind(translateTask)`. */
      bind<TInput = unknown, TOutput = unknown>(
        task: string | TaskRef<TInput, TOutput>,
      ) {
        return (...args: TaskArgs<TInput>) => runTask(task, ...args);
      },
    },
    /**
     * The model providers the user configured. A host needs a provider registry
     * for these. Without one they reject with `PROVIDERS_UNAVAILABLE`.
     */
    providers: {
      async list(): Promise<ProviderInfo[]> {
        const list = await transport.request({ v: 1, type: "provider.list" });
        if (!Array.isArray(list) || !list.every(isProviderInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid provider list");
        return list;
      },
      /** Create a provider, or replace the one with the same id. Its key is kept. */
      async put(provider: ProviderProfile): Promise<ProviderInfo> {
        const saved = await transport.request({
          v: 1,
          type: "provider.put",
          provider,
        });
        if (!isProviderInfo(saved))
          throw new HarnessError("BAD_RESPONSE", "Invalid provider");
        return saved;
      },
      /** Also removes the provider's key. */
      async delete(providerId: string) {
        await transport.request({ v: 1, type: "provider.delete", providerId });
      },
      /** Store the provider's API key. It can be replaced or cleared, never read back. */
      async setCredential(providerId: string, apiKey: string) {
        await transport.request({
          v: 1,
          type: "credential.set",
          providerId,
          apiKey,
        });
      },
      async clearCredential(providerId: string) {
        await transport.request({ v: 1, type: "credential.clear", providerId });
      },
      /**
       * Check that the provider can be used from the host. With `modelId` the
       * test is a real completion of a few tokens. Without it the endpoint
       * lists its models. A failed test resolves with the reason.
       */
      async test(providerId: string, modelId?: string): Promise<ProbeResult> {
        const result = await transport.request({
          v: 1,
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
      /** The models a run can name. Empty on a host that runs one fixed model. */
      async list(
        options: { providerId?: string; refresh?: boolean } = {},
      ): Promise<ModelInfo[]> {
        const list = await transport.request({
          v: 1,
          type: "model.list",
          ...options,
        });
        if (!Array.isArray(list) || !list.every(isModelInfo))
          throw new HarnessError("BAD_RESPONSE", "Invalid model list");
        return list;
      },
      /** The model that runs and tasks use when they name none. */
      async getDefault(): Promise<ModelRef | null> {
        const model = await transport.request({ v: 1, type: "model.default" });
        if (model !== null && !isModelRef(model))
          throw new HarnessError("BAD_RESPONSE", "Invalid default model");
        return model;
      },
      async setDefault(model: ModelRef | null) {
        await transport.request({ v: 1, type: "model.setDefault", model });
      },
    },
    memory: {
      async put(entry: MemoryEntry) {
        await transport.request({ v: 1, type: "memory.put", entry });
      },
      async delete(scope: string, id: string) {
        await transport.request({ v: 1, type: "memory.delete", scope, id });
      },
      async search(scope: string, query = "", tags: string[] = []) {
        const entries = await transport.request({
          v: 1,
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
  };
}
export type HarnessClient = ReturnType<typeof createClient>;
