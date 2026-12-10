import {
  Agent,
  type AgentMessage,
  type AgentOptions,
  type AgentTool,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import {
  createMemoryStore,
  type Store,
  type SessionRecord,
} from "@pi-web/persistence";
import {
  HarnessError,
  isCommand,
  type ClientTransport,
  type Command,
  type Message,
  type Session,
  type SessionEvent,
} from "@pi-web/protocol";

export type HostTool = AgentTool<any>;
export interface RuntimeOptions {
  model: Parameters<StreamFn>[0];
  streamFn: StreamFn;
  systemPrompt?: string;
  tools?: HostTool[];
  beforeToolCall?: AgentOptions["beforeToolCall"];
  store?: Store;
}
export type RuntimeHost = ClientTransport & { dispose(): Promise<void> };

// A lock is held from before admission until the final write. The browser releases
// it even when a tab or MV3 worker disappears without executing dispose().
const localLocks = new Set<string>();
async function acquire(id: string): Promise<(() => void) | null> {
  const manager = globalThis.navigator?.locks;
  if (!manager) {
    if (localLocks.has(id)) return null;
    localLocks.add(id);
    return () => {
      localLocks.delete(id);
    };
  }
  return new Promise((resolve, reject) => {
    void manager
      .request(`pi-web-run:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
function display(message: AgentMessage): Message | undefined {
  if (message.role === "system") return;
  if (message.role === "user" && typeof message.content === "string")
    return { role: "user", text: message.content };
  const text = Array.isArray(message.content)
    ? message.content
        .flatMap((part) => {
          if (part.type === "text") return [part.text];
          if (part.type === "toolCall") return [`Calling ${part.name}`];
          return [];
        })
        .join("")
    : "";
  if (message.role === "toolResult")
    return { role: "tool", text: `${message.toolName}: ${text}` };
  if (message.role === "assistant" || message.role === "user")
    return { role: message.role, text };
}

export function createRuntimeHost(options: RuntimeOptions): RuntimeHost {
  const store = options.store ?? createMemoryStore();
  const listeners = new Set<(event: SessionEvent) => void>();
  const active = new Map<string, { agent: Agent; done: Promise<void> }>();
  let disposed = false;
  function publish(snapshot: Session) {
    for (const listener of listeners) {
      try {
        listener({
          kind: "snapshot",
          sessionId: snapshot.id,
          sequence: snapshot.sequence,
          snapshot: structuredClone(snapshot),
        });
      } catch (e) {
        console.error("Session subscriber failed", e);
      }
    }
  }
  async function recover(record: SessionRecord) {
    const run = record.snapshot.run;
    if (run?.status !== "running") return record;
    const release = await acquire(run.id);
    if (!release) return record;
    try {
      const updated = await store.update(record.snapshot.id, (r) => {
        if (
          r.snapshot.run?.id === run.id &&
          r.snapshot.run.status === "running"
        ) {
          r.snapshot.run.status = "interrupted";
          for (const call of r.snapshot.run.tools ?? []) {
            if (call.status === "running") call.status = "unknown";
          }
          r.snapshot.sequence++;
        }
      });
      publish(updated.snapshot);
      return updated;
    } finally {
      release();
    }
  }
  async function execute(
    agent: Agent,
    record: SessionRecord,
    runId: string,
    input: string,
  ) {
    const sessionId = record.snapshot.id;
    const base = record.snapshot.messages.slice(0, -1);
    const offset = agent.state.messages.length;
    let lastWrite = 0;
    const off = agent.subscribe(async (event) => {
      if (
        ![
          "message_update",
          "message_end",
          "tool_execution_start",
          "tool_execution_end",
        ].includes(event.type)
      )
        return;
      if (event.type === "message_update" && Date.now() - lastWrite < 35)
        return;
      lastWrite = Date.now();
      const transcript = agent.state.messages.slice(offset);
      if (event.type === "message_update") transcript.push(event.message);
      const messages = base.concat(
        transcript.map(display).filter((m): m is Message => Boolean(m)),
      );
      const r = await store.update(sessionId, (r) => {
        if (r.snapshot.run?.id !== runId)
          throw new HarnessError("NOT_OWNER", "Run owner changed");
        if (event.type === "tool_execution_start") {
          (r.snapshot.run.tools ??= []).push({
            id: event.toolCallId,
            name: event.toolName,
            status: "running",
          });
        } else if (event.type === "tool_execution_end") {
          const call = r.snapshot.run.tools?.find(
            (call) => call.id === event.toolCallId,
          );
          if (call) call.status = event.isError ? "failed" : "completed";
        }
        r.snapshot.messages = messages;
        r.snapshot.sequence++;
      });
      publish(r.snapshot);
    });
    let error: string | undefined,
      cancelled = false;
    try {
      await agent.prompt(input);
      const last = agent.state.messages.at(-1);
      cancelled = last?.role === "assistant" && last.stopReason === "aborted";
      error =
        agent.state.errorMessage ??
        (last?.role === "assistant" && last.stopReason === "error"
          ? (last.errorMessage ?? "Provider failed")
          : undefined);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      off();
    }
    const final = await store.update(sessionId, (r) => {
      if (r.snapshot.run?.id !== runId) return;
      r.snapshot.run = {
        ...r.snapshot.run,
        id: runId,
        status: cancelled ? "cancelled" : error ? "failed" : "completed",
        ...(error ? { error } : {}),
      };
      // Commit model history only at a completed boundary. Interrupted tool calls are never replayed.
      if (!cancelled && !error)
        r.transcript = agent.state.messages.filter((m) => m.role !== "system");
      r.snapshot.sequence++;
    });
    publish(final.snapshot);
  }
  async function start(c: Extract<Command, { type: "run.start" }>) {
    await recover(await store.get(c.sessionId));
    const id = crypto.randomUUID();
    const release = await acquire(id);
    if (!release)
      throw new HarnessError("LOCK_BUSY", "Unable to acquire run lock");
    let owned = false;
    try {
      const record = await store.update(c.sessionId, (r) => {
        const previous = r.requests.find((req) => req.key === c.requestId);
        if (previous) {
          if (previous.input !== c.input)
            throw new HarnessError(
              "REQUEST_CONFLICT",
              "Request id reused with different input",
            );
          return;
        }
        if (r.snapshot.run?.status === "running")
          throw new HarnessError(
            "SESSION_BUSY",
            "Session already has an active run",
          );
        r.requests.push({ key: c.requestId, runId: id, input: c.input });
        r.snapshot.run = { id, status: "running" };
        r.snapshot.messages.push({ role: "user", text: c.input });
        r.snapshot.sequence++;
      });
      const runId = record.requests.find(
        (req) => req.key === c.requestId,
      )!.runId;
      if (runId !== id) return { id: runId };
      const agent = new Agent({
        initialState: {
          model: options.model,
          systemPrompt: options.systemPrompt ?? "",
          tools: options.tools ?? [],
        },
        streamFn: options.streamFn,
        beforeToolCall: options.beforeToolCall,
        sessionId: c.sessionId,
      });
      agent.state.messages = [
        ...agent.state.messages,
        ...(record.transcript as AgentMessage[]),
      ];
      const done = execute(agent, record, id, c.input).finally(() => {
        active.delete(id);
        release();
      });
      owned = true;
      active.set(id, { agent, done });
      if (disposed) agent.abort();
      void done.catch((e) => console.error("Run could not be persisted", e));
      publish(record.snapshot);
      return { id };
    } finally {
      if (!owned) release();
    }
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(c) {
      if (disposed)
        throw new HarnessError("HOST_CLOSED", "Runtime host is closed");
      if (!isCommand(c))
        throw new HarnessError("INVALID_COMMAND", "Invalid protocol command");
      switch (c.type) {
        case "session.create":
          return (await store.create()).snapshot;
        case "session.get":
          return (await recover(await store.get(c.sessionId))).snapshot;
        case "session.list":
          return Promise.all(
            (await store.list()).map(async (r) => (await recover(r)).snapshot),
          );
        case "run.start":
          return start(c);
        case "run.cancel": {
          const task = active.get(c.runId);
          if (task) {
            task.agent.abort();
            return null;
          }
          const record = (await store.list()).find((r) =>
            r.requests.some((req) => req.runId === c.runId),
          );
          if (!record) throw new HarnessError("RUN_NOT_FOUND", "Unknown run");
          if (
            (await recover(record)).snapshot.run?.status === "running" &&
            record.snapshot.run?.id === c.runId
          )
            throw new HarnessError(
              "NOT_OWNER",
              "Another host owns the active run",
            );
          return null;
        }
        case "memory.put":
          await store.memory.put(c.entry);
          return null;
        case "memory.search":
          return store.memory.search(c.scope, c.query, c.tags);
        case "memory.delete":
          await store.memory.delete(c.scope, c.id);
          return null;
      }
    },
    async dispose() {
      disposed = true;
      for (const task of active.values()) task.agent.abort();
      await Promise.all([...active.values()].map((t) => t.done));
      listeners.clear();
    },
  };
}
