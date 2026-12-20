import {
  Agent,
  type AgentEvent,
  type AgentMessage,
} from "@earendil-works/pi-agent-core";
import {
  type AttachmentRecord,
  type HistoryEntry,
  type RequestRecord,
  type SessionReader,
  type SessionRecord,
  type Store,
  sessionTitle,
} from "@pi-web-harness/persistence";
import {
  type Approval,
  type Attachment,
  type Command,
  HarnessError,
  type ImageInput,
  type Message,
  type Part,
  type Run,
  type RunError,
  type RunInput,
  type Session,
  type SessionEvent,
  type SessionPage,
  type SessionSummary,
  type ToolStatus,
} from "@pi-web-harness/protocol";
import {
  chooseCut,
  limitsOf,
  SUMMARY_SYSTEM,
  summaryMessage,
  summaryRequest,
  textTokens,
  tokensOf,
  UNSUMMARIZED,
} from "./context.js";
import { acquire } from "./locks.js";
import { publicError } from "./models.js";
import {
  addUsage,
  assistantParts,
  type Change,
  danglingResults,
  diff,
  modelOf,
  toolResultParts,
  usageOf,
  userEntry,
  withToolStatus,
} from "./projection.js";
import { thinkingFor } from "./thinking.js";
import type { ToolBridge } from "./tool-bridge.js";
import { tracer } from "./trace.js";
import type {
  ApprovalPrompt,
  ApprovalPromptSource,
  HostTool,
  InputDescription,
  ModelBinding,
  ModelResolver,
  ResponseFormatRun,
  RuntimeOptions,
  SessionData,
  ToolCallInfo,
  ToolContext,
} from "./types.js";

/**
 * Sequence numbers the owner of a run may hand out between two writes. Every
 * write reserves this many ahead, so that a host which takes the session over
 * after a crash starts above anything that was broadcast.
 */
const RESERVE = 512;
/** The shortest time between two deltas of one message. Text in between rides on the next one. */
const DELTA_INTERVAL = 35;
/** How often a streaming message is written, so that a crash or another tab finds most of it. */
const CHECKPOINT_INTERVAL = 1000;
/** How long an admitted request is remembered for retries. */
const REQUEST_TTL = 7 * 24 * 60 * 60 * 1000;

/** How often one run may send the model back to correct blocks a response format refused. */
const MAX_CORRECTIONS = 2;

/** Images one input may carry, and the bytes of each, unless the host says otherwise. */
const IMAGE_COUNT = 8;
const IMAGE_BYTES = 5 * 1024 * 1024;

/** Characters of text one tool result may add to the conversation, unless the host says otherwise. */
const RESULT_LIMIT = 40_000;
/** Characters of JSON a tool may hand to clients with one result. */
const DETAILS_LIMIT = 16_384;
/** Characters of JSON the application's data of one session may have. */
const DATA_LIMIT = 65_536;

/** How long the host waits for the description of a call before it asks without it. */
const DESCRIBE_TIMEOUT = 5000;
/** The longest delay `setTimeout` keeps; a longer one fires at once. */
const LONGEST_TIMER = 2_147_483_647;
/** The characters each text of an approval prompt may have. */
const PROMPT_LIMITS = { title: 200, target: 1000, description: 2000 } as const;

/**
 * The fields of a prompt that are what they should be, with texts cut to
 * their limit. Anything else would make every client refuse the run that
 * carries it.
 */
function promptOf(value: unknown): ApprovalPrompt {
  if (typeof value !== "object" || value === null) return {};
  const given = value as Record<string, unknown>;
  const prompt: ApprovalPrompt = {};
  for (const key of ["title", "target", "description"] as const) {
    const text = given[key];
    if (typeof text !== "string" || !text.trim()) continue;
    const limit = PROMPT_LIMITS[key];
    prompt[key] = text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
  }
  for (const key of ["destructive", "remember"] as const)
    if (typeof given[key] === "boolean") prompt[key] = given[key];
  return prompt;
}

/** What clients call a tool: its label, unless that is its name. */
const labelOf = (tool: HostTool | undefined) =>
  tool?.label && tool.label !== tool.name
    ? tool.label.slice(0, PROMPT_LIMITS.title)
    : undefined;

/** A tool's details as clients get them: JSON, and nothing for `null` or too much. */
function shared(value: unknown) {
  try {
    const json = value == null ? "" : JSON.stringify(value);
    if (json && json.length <= DETAILS_LIMIT) return JSON.parse(json);
  } catch {}
  return undefined;
}

/** The application's data of a session, in its record. Only a running run may change it. */
function dataOf(record: SessionRecord): SessionData {
  return {
    get: (key) =>
      record.data && Object.hasOwn(record.data, key)
        ? structuredClone(record.data[key])
        : undefined,
    set(key, value) {
      if (record.run?.status !== "running") throw new Error("The run ended");
      const data = { ...record.data };
      if (value === undefined) delete data[key];
      else data[key] = JSON.parse(JSON.stringify(value));
      if (JSON.stringify(data).length > DATA_LIMIT)
        throw new Error(
          `The data of a session may have ${DATA_LIMIT} characters of JSON`,
        );
      record.data = data;
    },
  };
}

const NOT_RUN = "The run ended before this tool call was carried out.";
const NO_OUTCOME =
  "The run was interrupted while this tool call was in progress. It may or may not have taken effect.";

/** A run this host owns, and the state of its session as this host numbers it. */
interface Live {
  runId: string;
  agent: Agent;
  /**
   * The session record as of the last event. `sequence` is the number of that
   * event, which may be ahead of the store.
   */
  record: SessionRecord;
  /** The highest sequence the store has reserved for this host. */
  reserved: number;
  /** Index of the run's first message in the session. */
  first: number;
  /** The run's messages. Earlier ones cannot change during a run, so they stay in the store. */
  messages: Message[];
  /** Positions in `messages` that the store does not have yet. */
  dirty: Set<number>;
  /** Model history not yet appended to the store. */
  entries: HistoryEntry[];
  /** Every message this run has added to the model history, stored or not. */
  recorded: unknown[];
  /** The assistant message being streamed: its position and when it last sent a delta. */
  streaming?: { at: number; sent: number };
  /** The response format of this run, when the client can draw one. */
  format?: ResponseFormatRun;
  /** What the format made of each text block of the message being streamed, by position. */
  blocks: Map<number, { fed: number; parts: Part[]; closed: boolean }>;
  /** Messages this host sent the model to have a refused block corrected. */
  corrections: Set<unknown>;
  /** The index in the stored history of the first message the agent was given. */
  base: number;
  /** How many of the agent's messages, from its first, the model no longer reads. */
  cut: number;
  /** What the system prompt and the tools cost, estimated once. */
  fixed?: number;
  /** When the request the model is answering was made, for the trace. */
  asked?: number;
  /** When each tool call that is in progress began, for the trace. */
  began: Map<string, number>;
  /** The run's tools by name. */
  tools: Map<string, HostTool>;
  /** Model requests the run has made. */
  turns: number;
  /** Set when the run stopped at `maxTurns` with more for the model to read. */
  limited?: boolean;
  /** Input the user sent while the run was in progress, handed to the agent. */
  steered: Set<unknown>;
  /** Requests admitted into this run after it started, not yet in the store. */
  requests: RequestRecord[];
  /** Every request admitted into this run after it started, with its input's key. Kept for the whole run. */
  taken: Map<string, string>;
  /** For input the model has not read yet: its id in the record's `pending`. */
  owed: Map<unknown, string>;
  /** Images that came with such input, not yet in the store. */
  files: AttachmentRecord[];
  /** For a message the agent holds with its images, the form that is stored, which only names them. */
  stored: Map<unknown, unknown>;
  /** Set once the agent has stopped. Input that comes now is for a run of its own. */
  closing?: boolean;
  /** Set when the run was told to stop, by the user or because the host is closing. */
  stopped?: boolean;
  /** Work on this session, one piece at a time and in order. */
  queue: Promise<unknown>;
  done: Promise<void>;
}

const summary = ({
  id,
  title,
  createdAt,
  updatedAt,
  sequence,
  run,
  model,
  messageCount,
}: SessionRecord): SessionSummary => ({
  id,
  title,
  createdAt,
  updatedAt,
  sequence,
  run,
  ...modelOf(model),
  messageCount,
});

function session(record: SessionRecord, messages: Message[]): Session {
  const { messageCount: _count, ...state } = summary(record);
  return { ...state, messages };
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** An input as the model reads it, as the transcript shows it, and as a retry is recognized. */
interface Described {
  model: string;
  /** Undefined when the user wrote nothing, as for a run that goes on after another. */
  shown: string | undefined;
  key: string;
}

/** The bytes that a base64 text stands for. */
const bytes = (data: string) =>
  Math.floor((data.length * 3) / 4) -
  (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);

type StartCommand = Extract<Command, { type: "run.start" | "run.resume" }>;
type ResumeCommand = Extract<Command, { type: "run.resume" }>;

/** A run that ended waits for nobody. */
function settled<R extends Run>(run: R): R {
  const { approvals: _waiting, ...rest } = run;
  return rest as R;
}

type ToolContent = Awaited<ReturnType<HostTool["execute"]>>["content"];
/** Cut the text of a tool result to `limit` characters, and say that it was cut. */
function capped(content: ToolContent, limit: number) {
  const total = content.reduce(
    (sum, part) => sum + (part.type === "text" ? part.text.length : 0),
    0,
  );
  if (total <= limit) return undefined;
  let left = limit;
  const kept: ToolContent = [];
  for (const part of content) {
    if (part.type !== "text") {
      kept.push(part);
      continue;
    }
    const text = part.text.slice(0, left);
    left -= text.length;
    if (text) kept.push({ ...part, text });
  }
  kept.push({
    type: "text",
    text: `\n[Cut by the host: the first ${limit} of ${total} characters are shown.]`,
  });
  return { content: kept };
}

/** Sessions and their runs: admission, ownership, streaming, history and recovery. */
export function createRuns(
  options: RuntimeOptions,
  store: Store,
  resolver: ModelResolver,
  publish: (event: SessionEvent) => void,
  lifetime: AbortSignal,
  bridge: ToolBridge,
  /** Says that work begins. Call what it returns when the work has ended. */
  work: () => () => void,
) {
  /** Tool calls that wait for the user, by approval id. */
  const waiting = new Map<
    string,
    {
      sessionId: string;
      tool: string;
      /** Whether the user may allow the tool for the rest of the session with this answer. */
      remember: boolean;
      decide(decision: "allow" | "deny"): void;
    }
  >();
  /** Tools the user allowed for the rest of a session, by session id. Kept while this host lives. */
  const remembered = new Map<string, Set<string>>();
  /** By session id. A session is here while this host owns its run. */
  const lives = new Map<string, Live>();
  /** The same runs by run id. */
  const active = new Map<string, Live>();
  /** Runs being marked interrupted right now, by session id. */
  const recovering = new Map<string, Promise<boolean>>();
  /** How many requests this host is admitting right now, by session id. */
  const admitting = new Map<string, number>();
  /** The application's hook, when it has one. */
  const trace = tracer(options);
  /** What every trace event of a run says about it. */
  const traced = (live: Live) => ({
    sessionId: live.record.id,
    runId: live.runId,
  });

  function enqueue<T>(live: Live, work: () => Promise<T>): Promise<T> {
    const next = live.queue.then(work);
    live.queue = next.catch(() => undefined);
    return next;
  }
  /** Number a change and send it. The caller has made room with `room`. */
  function emit(live: Live, change: Change) {
    publish({
      ...change,
      sessionId: live.record.id,
      sequence: ++live.record.sequence,
    } as SessionEvent);
  }
  /**
   * Write what the store lacks, in one transaction, and reserve the next block
   * of sequence numbers. The stored state is then exactly the state at
   * `sequence`, which is what a host in another tab serves as a snapshot.
   */
  async function save(live: Live, ahead = RESERVE) {
    const record = structuredClone(live.record);
    record.reserved = record.sequence + ahead;
    const messages = [...live.dirty].map(
      (at) => [live.first + at, live.messages[at]] as const,
    );
    const entries = live.entries.splice(0);
    const requests = live.requests.splice(0);
    const files = live.files.splice(0);
    const written = [...live.dirty];
    live.dirty.clear();
    try {
      await store.write(record.id, async (tx) => {
        // Whoever recovered or deleted the session owns it now.
        if ((await tx.session()).run?.id !== live.runId)
          throw new HarnessError("NOT_OWNER", "Run owner changed");
        for (const [index, item] of messages) tx.putMessage(index, item);
        entries.forEach((entry, i) => {
          tx.putEntry(record.entryCount - entries.length + i, entry);
        });
        for (const request of requests) tx.putRequest(request);
        for (const file of files) tx.putAttachment(file);
        tx.putSession(record);
        if (record.run) tx.putRun(record.run);
      });
    } catch (error) {
      // Nothing was written, so all of it is still owed to the store.
      for (const at of written) live.dirty.add(at);
      live.entries.unshift(...entries);
      live.requests.unshift(...requests);
      live.files.unshift(...files);
      throw error;
    }
    live.reserved = record.reserved;
  }
  /** Make sure `count` more events can be numbered without passing the reservation. */
  async function room(live: Live, count: number) {
    if (live.record.sequence + count > live.reserved)
      await save(live, Math.max(RESERVE, count));
  }
  function replace(live: Live, at: number, next: Message, changes: Change[]) {
    live.messages[at] = next;
    live.dirty.add(at);
    for (const change of changes) emit(live, change);
  }
  function setRun(live: Live, run: Run) {
    live.record.run = run;
    emit(live, { kind: "run.updated", run });
  }
  /** The model has this input now: it is history, and no longer owed to it. */
  function settle(live: Live, entry: unknown) {
    const id = live.owed.get(entry);
    if (!id) return;
    live.owed.delete(entry);
    const left = (live.record.pending ?? []).filter((one) => one.id !== id);
    if (left.length) live.record.pending = left;
    else delete live.record.pending;
  }

  /** Apply one agent event to the session. Events of a run are handled one at a time. */
  async function handle(live: Live, event: AgentEvent, binding: ModelBinding) {
    const run = live.record.run;
    if (!run) return;
    const status = (id: string): ToolStatus =>
      run.tools?.find((call) => call.id === id)?.status ?? "pending";
    const project = (
      source: AgentMessage,
      id: string,
      createdAt: number,
      ended = false,
    ) =>
      source.role === "assistant"
        ? ({
            id,
            role: "assistant",
            parts: assistantParts(
              source,
              status,
              splitter(live, ended),
              (name) => labelOf(live.tools.get(name)),
            ),
            createdAt,
            runId: live.runId,
            ...modelOf(binding.ref),
          } satisfies Message)
        : undefined;
    switch (event.type) {
      case "message_start": {
        live.blocks.clear();
        const next = project(event.message, crypto.randomUUID(), Date.now());
        if (!next) return;
        await room(live, 1);
        live.streaming = { at: live.messages.length, sent: Date.now() };
        live.messages.push(next);
        live.dirty.add(live.streaming.at);
        live.record.messageCount++;
        emit(live, { kind: "message.added", message: next });
        return;
      }
      case "message_update": {
        const { streaming } = live;
        if (!streaming || Date.now() - streaming.sent < DELTA_INTERVAL) return;
        const current = live.messages[streaming.at];
        const next = project(event.message, current.id, current.createdAt);
        if (!next) return;
        const changes = diff(current, next);
        if (!changes.length) return;
        await room(live, changes.length);
        streaming.sent = Date.now();
        replace(live, streaming.at, next, changes);
        return;
      }
      case "message_end": {
        const source = event.message;
        if (source.role === "toolResult") {
          await room(live, 1);
          const result: Message = {
            id: crypto.randomUUID(),
            role: "tool",
            parts: toolResultParts(
              source,
              live.tools.get(source.toolName)?.shareDetails
                ? shared(source.details)
                : undefined,
            ),
            createdAt: Date.now(),
            runId: live.runId,
          };
          live.dirty.add(live.messages.length);
          live.messages.push(result);
          live.record.messageCount++;
          emit(live, { kind: "message.added", message: result });
        } else if (source.role === "assistant" && live.streaming) {
          await room(live, 2);
          const current = live.messages[live.streaming.at];
          const usage = usageOf(source);
          const next = {
            ...project(source, current.id, current.createdAt, true),
            ...(usage ? { usage } : {}),
          } as Message;
          replace(live, live.streaming.at, next, [
            { kind: "message.updated", message: next },
          ]);
          live.streaming = undefined;
          trace?.({
            type: "model.request",
            ...traced(live),
            startedAt: live.asked ?? current.createdAt,
            endedAt: Date.now(),
            ...modelOf(binding.ref),
            ...(usage ? { usage } : {}),
            stopReason: source.stopReason,
          });
          // What the format refused goes back to the model as the next turn,
          // so that it can answer again. The client never saw the block.
          const refused = live.format?.rejected?.();
          if (
            refused &&
            source.stopReason !== "aborted" &&
            source.stopReason !== "error" &&
            live.corrections.size < MAX_CORRECTIONS
          ) {
            const correction = userEntry(refused, Date.now());
            live.corrections.add(correction);
            live.agent.steer(correction);
          }
          if (usage)
            setRun(live, { ...run, usage: addUsage(run.usage, usage) });
        } else if (!live.corrections.has(source) && !live.steered.has(source)) {
          // The input was stored when the run was admitted.
          return;
        }
        // The model history grows with every finished message, so a run that
        // fails later keeps the turns it completed.
        live.entries.push({
          runId: live.runId,
          message: live.stored.get(source) ?? source,
        });
        live.recorded.push(source);
        live.record.entryCount++;
        settle(live, source);
        await save(live);
        return;
      }
      case "tool_execution_start":
      case "tool_execution_end": {
        await room(live, 2);
        const next: ToolStatus =
          event.type === "tool_execution_start"
            ? "running"
            : event.isError
              ? "failed"
              : "completed";
        const record = { id: event.toolCallId, name: event.toolName };
        if (event.type === "tool_execution_start")
          live.began.set(record.id, Date.now());
        else {
          const now = Date.now();
          trace?.({
            type: "tool",
            ...traced(live),
            toolCallId: record.id,
            tool: record.name,
            startedAt: live.began.get(record.id) ?? now,
            endedAt: now,
            status: event.isError ? "failed" : "completed",
          });
          live.began.delete(record.id);
        }
        setRun(live, {
          ...run,
          tools: [
            ...(run.tools ?? []).filter((call) => call.id !== record.id),
            { ...record, status: next },
          ],
        });
        // The call belongs to the latest message that names it.
        let at = live.messages.length - 1;
        while (
          at >= 0 &&
          !live.messages[at].parts.some(
            (part) => part.type === "tool-call" && part.id === record.id,
          )
        )
          at--;
        if (at >= 0) {
          const changed = withToolStatus(live.messages[at], (part) =>
            part.id === record.id ? next : part.status,
          );
          replace(live, at, changed, [
            { kind: "message.updated", message: changed },
          ]);
        }
        // Stored before the tool runs, so that a crash never hides a call that may have taken effect.
        await save(live);
        return;
      }
    }
  }

  /** Give the run its final status and close whatever it left open. */
  async function finish(
    live: Live,
    error: RunError | undefined,
    cancelled: boolean,
  ) {
    const run = live.record.run;
    if (!run) return;
    const now = Date.now();
    // The agent settles every call it starts, so what is left was never run.
    const closed = live.messages.map((item) =>
      withToolStatus(item, (part) =>
        part.status === "pending" || part.status === "running"
          ? "failed"
          : part.status,
      ),
    );
    await room(live, closed.length + 1);
    closed.forEach((item, at) => {
      if (item !== live.messages[at])
        replace(live, at, item, [{ kind: "message.updated", message: item }]);
    });
    // Judged by what was recorded, not by what the agent holds: a message
    // that could not be recorded must not count as an answer.
    const unanswered = danglingResults(live.recorded, () => NOT_RUN, now);
    for (const result of unanswered)
      live.entries.push({ runId: live.runId, message: result });
    live.record.entryCount += unanswered.length;
    // Input the user sent that the model never got to read, because the run
    // was stopped first. The transcript shows it, so the history keeps it too.
    for (const entry of live.steered as Set<AgentMessage>)
      if (!live.recorded.includes(entry)) {
        live.entries.push({
          runId: live.runId,
          message: live.stored.get(entry) ?? entry,
        });
        live.recorded.push(entry);
        live.record.entryCount++;
      }
    // All of it is history now.
    live.owed.clear();
    delete live.record.pending;
    setRun(live, {
      ...settled(run),
      status: cancelled ? "cancelled" : error ? "failed" : "completed",
      endedAt: now,
      ...(error && !cancelled ? { error } : {}),
      ...(run.tools
        ? {
            tools: run.tools.map((call) =>
              call.status === "running" || call.status === "pending"
                ? { ...call, status: "failed" as const }
                : call,
            ),
          }
        : {}),
    });
    // Nothing is numbered after this, so the reservation is given back.
    await save(live, 0);
    report(live.record.id, live.record.run);
  }

  /** Tell the trace how a run ended. */
  function report(sessionId: string, run: Run | null | undefined) {
    if (!trace || !run || run.status === "running") return;
    trace({
      type: "run",
      sessionId,
      runId: run.id,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt ?? Date.now(),
      ...(run.model ? { model: run.model } : {}),
      ...(run.usage ? { usage: run.usage } : {}),
      ...(run.error ? { error: run.error.code } : {}),
      ...(run.resumes ? { resumes: run.resumes } : {}),
    });
  }

  async function execute(
    live: Live,
    input: AgentMessage,
    binding: ModelBinding,
  ) {
    // What went wrong on this side, as opposed to what the provider reported.
    let fault: unknown;
    const off = live.agent.subscribe((event) =>
      // The agent may report two tools at once. The queue puts them in order,
      // and returning its promise holds the agent until the event is stored.
      enqueue(live, () => handle(live, event, binding)).catch((error) => {
        fault ??= error;
        live.agent.abort();
      }),
    );
    const checkpoint = setInterval(() => {
      void enqueue(live, async () => {
        if (live.dirty.size) await save(live);
      }).catch((error) => {
        fault ??= error;
        live.agent.abort();
      });
    }, CHECKPOINT_INTERVAL);
    let failure: RunError | undefined;
    let cancelled = false;
    try {
      await live.agent.prompt(input);
      // Input that came after the model began its last answer is answered
      // before the run ends. Whether any is left is decided in the queue:
      // input that is being admitted at this moment is either seen here, or
      // finds the run closed and starts one of its own.
      for (;;) {
        const more = await enqueue(live, async () => {
          const stopped = live.agent.state.messages.at(-1);
          const over =
            stopped?.role === "assistant" &&
            (stopped.stopReason === "aborted" ||
              stopped.stopReason === "error");
          if (
            !lifetime.aborted &&
            !live.stopped &&
            !over &&
            live.agent.hasQueuedMessages()
          ) {
            if (live.turns < (options.maxTurns ?? Infinity)) return true;
            live.limited = true;
          }
          live.closing = true;
          return false;
        });
        if (!more) break;
        await live.agent.continue();
      }
      const last = live.agent.state.messages.at(-1);
      const ended = last?.role === "assistant" ? last.stopReason : undefined;
      // A run that was told to stop is cancelled, whatever the provider said
      // while it stopped: some answer a request they were not let finish with
      // an error of their own.
      cancelled =
        ended === "aborted" || (live.stopped === true && ended === "error");
      const reported = cancelled
        ? undefined
        : (live.agent.state.errorMessage ??
          (last?.role === "assistant" && last.stopReason === "error"
            ? (last.errorMessage ?? "Provider failed")
            : undefined));
      if (reported)
        failure = {
          code: "PROVIDER_ERROR",
          message: await publicError(binding, reported),
        };
      else if (live.limited)
        failure = {
          code: "TURN_LIMIT",
          message: `The run stopped after ${live.turns} model requests.`,
        };
    } catch (error) {
      fault ??= error;
    } finally {
      live.closing = true;
      off();
      clearInterval(checkpoint);
    }
    if (fault)
      failure = {
        code:
          fault instanceof HarnessError && fault.code === "STORAGE_QUOTA"
            ? "STORAGE_QUOTA"
            : "RUN_FAILED",
        message: message(fault),
      };
    await enqueue(live, () => finish(live, failure, cancelled && !fault));
  }

  /**
   * A run whose owner is gone can be claimed by its lock. Mark it interrupted
   * and close what it left open. Resolves to whether this call did so.
   */
  function recover(record: SessionRecord): Promise<boolean> {
    // Two requests may find the same run at once. The second waits for the
    // first and learns the same: that the record is to be read again.
    const going = recovering.get(record.id);
    if (going) return going;
    const attempt = interrupt(record).finally(() =>
      recovering.delete(record.id),
    );
    recovering.set(record.id, attempt);
    return attempt;
  }
  async function interrupt(record: SessionRecord): Promise<boolean> {
    const run = record.run;
    if (run?.status !== "running" || lives.has(record.id)) return false;
    const release = await acquire(run.id);
    if (!release) return false;
    try {
      const events = await store.write(record.id, async (tx) => {
        const stored = await tx.session();
        if (stored.run?.id !== run.id || stored.run.status !== "running")
          return [];
        const start = stored.runStart ?? {
          message: stored.messageCount,
          entry: stored.entryCount,
        };
        const now = Date.now();
        let sequence = Math.max(stored.sequence, stored.reserved);
        const changes: SessionEvent[] = [];
        const send = (change: Change) =>
          changes.push({
            ...change,
            sessionId: stored.id,
            sequence: ++sequence,
          } as SessionEvent);
        // A call the user was still being asked about was not run: the
        // question is taken out of the stored run before the tool starts.
        const asked = new Set(
          (stored.run.approvals ?? []).map((one) => one.toolCallId),
        );
        // A call that had started may have taken effect. One that had not, did not.
        const settle = (status: ToolStatus, id: string): ToolStatus =>
          status === "running"
            ? asked.has(id)
              ? "failed"
              : "unknown"
            : status === "pending"
              ? "failed"
              : status;
        const started = new Set<string>();
        (await tx.messages(start.message)).forEach((item, i) => {
          for (const part of item.parts)
            if (
              part.type === "tool-call" &&
              part.status === "running" &&
              !asked.has(part.id)
            )
              started.add(part.id);
          const closed = withToolStatus(item, (part) =>
            settle(part.status, part.id),
          );
          if (closed === item) return;
          tx.putMessage(start.message + i, closed);
          send({ kind: "message.updated", message: closed });
        });
        const history = (await tx.entries(start.entry)).map(
          (entry) => entry.message,
        );
        const why = (id: string) => (started.has(id) ? NO_OUTCOME : NOT_RUN);
        for (const result of danglingResults(history, why, now))
          tx.putEntry(stored.entryCount++, { runId: run.id, message: result });
        // Input the run had taken and the model had not read. The transcript
        // shows it, so the history gets it, after the results above.
        for (const owed of stored.pending ?? [])
          tx.putEntry(stored.entryCount++, {
            runId: run.id,
            message: owed.message,
          });
        delete stored.pending;
        stored.run = {
          ...settled(stored.run),
          status: "interrupted",
          endedAt: now,
          ...(stored.run.tools
            ? {
                tools: stored.run.tools.map((call) => ({
                  ...call,
                  status: settle(call.status, call.id),
                })),
              }
            : {}),
        };
        send({ kind: "run.updated", run: stored.run });
        stored.sequence = sequence;
        stored.reserved = sequence;
        tx.putSession(stored);
        tx.putRun(stored.run);
        return changes;
      });
      for (const event of events) {
        publish(event);
        if (event.kind === "run.updated") report(record.id, event.run);
      }
      return true;
    } finally {
      release();
    }
  }

  /** A change to a session that has no run. Refused while another host runs it. */
  async function change(
    sessionId: string,
    apply: (record: SessionRecord) => Change | "remove",
  ) {
    await recover(await store.read(sessionId, (tx) => tx.session()));
    const event = await store.write(sessionId, async (tx) => {
      const record = await tx.session();
      if (record.run?.status === "running")
        throw new HarnessError(
          "SESSION_BUSY",
          "The session has an active run. Stop it first.",
        );
      const sequence = Math.max(record.sequence, record.reserved) + 1;
      const result = apply(record);
      if (result === "remove") tx.remove();
      else tx.putSession({ ...record, sequence, reserved: sequence });
      return {
        ...(result === "remove" ? { kind: "session.deleted" } : result),
        sessionId,
        sequence,
      } as SessionEvent;
    });
    publish(event);
  }

  /** The text the model gets for an input, the text the transcript shows, and what a retry is compared by. */
  function describe(input: RunInput, images: ImageInput[] = []): Described {
    // The same text with other images is another request.
    const signature = images
      .map((image) => `\n${image.mediaType}:${image.data.length}`)
      .join("");
    if (typeof input === "string")
      return { model: input, shown: input, key: input + signature };
    for (const format of options.responseFormats ?? []) {
      let described: InputDescription | undefined;
      try {
        described = format.describeInput?.(input);
      } catch (error) {
        throw new HarnessError("INVALID_INPUT", message(error));
      }
      if (described)
        return { ...described, key: JSON.stringify(input) + signature };
    }
    throw new HarnessError(
      "INVALID_INPUT",
      "This host does not accept this kind of input",
    );
  }

  /**
   * What the model is sent of the history. While it fits, that is all of it,
   * after the summary of whatever was summarized before. Once it no longer
   * fits, the model first summarizes the older part, the transcript gets a
   * mark, and the store remembers where the model's reading starts from now on.
   * A summary that cannot be made does not stop the run: the older part goes
   * all the same, and the model is told that it is missing.
   */
  async function fit(
    live: Live,
    binding: ModelBinding,
    messages: AgentMessage[],
    signal?: AbortSignal,
  ): Promise<AgentMessage[]> {
    // System messages carry the instructions and the tools. They always stay.
    const system = (one: AgentMessage) => one.role === "system";
    const shown = () => {
      const { compaction } = live.record;
      if (!compaction) return messages;
      let lead = 0;
      while (lead < messages.length && system(messages[lead])) lead++;
      lead = Math.max(lead, live.cut);
      return [
        ...messages.slice(0, lead).filter(system),
        summaryMessage(compaction),
        ...messages.slice(lead),
      ];
    };
    const limits = limitsOf(binding.model, options.compaction);
    if (!limits) return shown();
    live.fixed ??= textTokens(
      JSON.stringify(
        live.agent.state.tools.map(({ name, description, parameters }) => ({
          name,
          description,
          parameters,
        })),
      ),
    );
    const tokens = shown().reduce(
      (sum, one) => sum + tokensOf(one),
      live.fixed,
    );
    if (tokens <= limits.budget) return shown();
    let from = live.cut;
    while (from < messages.length && system(messages[from])) from++;
    const cut = chooseCut(messages, from, limits.keep);
    if (cut === undefined) return shown();
    // A run that was stopped asks nothing more of the model.
    if (signal?.aborted) return shown();
    let summary = "";
    let summarized = false;
    let usage: ReturnType<typeof usageOf>;
    const began = Date.now();
    // A model call of its own, with none of the run's tools and instructions.
    const writer = new Agent({
      initialState: {
        model: binding.model,
        systemPrompt: SUMMARY_SYSTEM,
        tools: [],
      },
      streamFn: binding.streamFn,
    });
    const stop = () => writer.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await writer.prompt(
        summaryRequest(
          live.record.compaction?.summary,
          messages.slice(live.cut, cut).filter((one) => !system(one)),
          limits.budget,
        ),
      );
      const reply = writer.state.messages.at(-1);
      if (
        reply?.role !== "assistant" ||
        reply.stopReason === "error" ||
        reply.stopReason === "aborted"
      )
        throw new Error(
          (reply?.role === "assistant" && reply.errorMessage) ||
            "The model gave no summary",
        );
      summary = reply.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
      usage = usageOf(reply);
      summarized = true;
    } catch (error) {
      // A cancelled run asks nothing more of the model.
      if (signal?.aborted) return shown();
      console.error(
        "The conversation could not be summarized:",
        await publicError(binding, message(error)),
      );
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    if (signal?.aborted) return shown();
    if (!summarized) {
      // What an earlier summary says still holds. Only the part after it is lost.
      const before = live.record.compaction?.summary ?? "";
      summary =
        !before || before.endsWith(UNSUMMARIZED)
          ? before
          : `${before}\n\n${UNSUMMARIZED}`;
    }
    await enqueue(live, async () => {
      const run = live.record.run;
      if (run?.status !== "running") return;
      const now = Date.now();
      await room(live, 2);
      live.cut = cut;
      live.record.compaction = {
        // The stored history has no system messages.
        entry:
          live.base +
          messages.slice(0, cut).filter((one) => !system(one)).length,
        summary,
        createdAt: now,
      };
      const mark: Message = {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [{ type: "compaction", summary, tokens }],
        createdAt: now,
        runId: live.runId,
      };
      live.dirty.add(live.messages.length);
      live.messages.push(mark);
      live.record.messageCount++;
      emit(live, { kind: "message.added", message: mark });
      if (usage) setRun(live, { ...run, usage: addUsage(run.usage, usage) });
      await save(live);
      trace?.({
        type: "compaction",
        ...traced(live),
        startedAt: began,
        endedAt: Date.now(),
        tokens,
        summarized,
      });
    });
    return shown();
  }

  /**
   * What the model is told when a run goes on after an interrupted one. The
   * harness repeats no tool call by itself: the model is told what the user
   * decided, and a call it makes again passes the policy like any other.
   */
  function resumption(c: ResumeCommand, record: SessionRecord) {
    const run = record.run;
    if (run?.status !== "interrupted")
      throw new HarnessError(
        "NOT_RESUMABLE",
        "The last run of this session was not interrupted",
      );
    const unknown = (run.tools ?? []).filter(
      (call) => call.status === "unknown",
    );
    const open = unknown.filter((call) => !c.decisions?.[call.id]);
    if (open.length)
      throw new HarnessError(
        "DECISION_REQUIRED",
        `Say whether to run again or to treat as failed: ${open.map((call) => call.name).join(", ")}`,
      );
    return [
      "The run before this one was interrupted before it finished. Go on where it stopped.",
      ...(unknown.length
        ? [
            "It was interrupted while these tool calls were running, so whether they took effect is not known:",
          ]
        : []),
      ...unknown.map((call) =>
        c.decisions?.[call.id] === "retry"
          ? `- ${call.name} (${call.id}): the user asks you to run it again.`
          : `- ${call.name} (${call.id}): the user says to treat it as failed. Do not run it again unless the user asks.`,
      ),
    ].join("\n");
  }

  /** Refuse images the model cannot read, and more of them than the host takes. */
  function checkImages(images: ImageInput[], model: { input?: string[] }) {
    if (!images.length) return;
    if (!model.input?.includes("image"))
      throw new HarnessError(
        "MODEL_INPUT_UNSUPPORTED",
        "This model cannot read images",
      );
    const { maxCount = IMAGE_COUNT, maxBytes = IMAGE_BYTES } =
      options.imageLimits ?? {};
    if (images.length > maxCount)
      throw new HarnessError(
        "INVALID_INPUT",
        `An input may carry ${maxCount} images at most`,
      );
    if (images.some((image) => bytes(image.data) > maxBytes))
      throw new HarnessError(
        "ATTACHMENT_TOO_LARGE",
        `An image may be ${Math.floor(maxBytes / 1024)} KiB at most`,
      );
  }

  /**
   * What one input becomes: the message the transcript shows, the entry the
   * model reads, the entry that is stored, and the files to store. The stored
   * entry names its images, so that the content of each is kept once.
   */
  function intake(
    described: Described,
    images: ImageInput[],
    runId: string,
    now: number,
  ) {
    const files: AttachmentRecord[] = images.map((image) => ({
      id: crypto.randomUUID(),
      mediaType: image.mediaType,
      ...(image.name ? { name: image.name.slice(0, 255) } : {}),
      size: bytes(image.data),
      data: image.data,
    }));
    const entry = userEntry(described.model, now, images);
    const stored = files.length
      ? {
          ...entry,
          content: [
            { type: "text", text: described.model },
            ...files.map((file) => ({
              type: "image",
              attachmentId: file.id,
              mimeType: file.mediaType,
            })),
          ],
        }
      : entry;
    const { shown } = described;
    const asked: Message | undefined =
      shown === undefined
        ? undefined
        : {
            id: crypto.randomUUID(),
            role: "user",
            parts: [
              { type: "text", text: shown },
              ...files.map(
                (file): Part => ({
                  type: "image",
                  attachmentId: file.id,
                  mediaType: file.mediaType as ImageInput["mediaType"],
                  ...(file.name ? { name: file.name } : {}),
                }),
              ),
            ],
            createdAt: now,
            runId,
          };
    return { entry, stored, asked, files };
  }

  /** Put the content of attached images back where the stored history names them. */
  async function withImages(tx: SessionReader, entries: HistoryEntry[]) {
    const read: HistoryEntry[] = [];
    for (const entry of entries) {
      const { role, content } = entry.message as {
        role?: string;
        content?: unknown;
      };
      if (role !== "user" || !Array.isArray(content)) {
        read.push(entry);
        continue;
      }
      const blocks: unknown[] = [];
      for (const block of content) {
        const id = block?.type === "image" ? block.attachmentId : undefined;
        if (typeof id !== "string") {
          blocks.push(block);
          continue;
        }
        const file = await tx.attachment(id);
        blocks.push(
          file
            ? { type: "image", data: file.data, mimeType: file.mediaType }
            : { type: "text", text: "[An image that is no longer stored.]" },
        );
      }
      read.push({
        ...entry,
        message: { ...(entry.message as object), content: blocks },
      });
    }
    return read;
  }

  /**
   * Hand input to the run in progress. The transcript shows it at once, and
   * the model reads it before its next request, or once it would stop.
   * Resolves to nothing when the run can take no more input.
   */
  async function steer(
    live: Live,
    c: Extract<Command, { type: "run.start" }>,
    described: Described,
  ) {
    const previous = await store.read(c.sessionId, (tx) =>
      tx.request(c.requestId),
    );
    return enqueue(live, async () => {
      // Read here, in the queue: the same request sent twice at once must
      // find what the first of the two did.
      const taken = live.taken.get(c.requestId);
      const known =
        previous ??
        (taken === undefined ? undefined : { input: taken, runId: live.runId });
      if (known) {
        if (known.input !== described.key)
          throw new HarnessError(
            "REQUEST_CONFLICT",
            "Request id reused with different input",
          );
        return { id: known.runId };
      }
      // A run that was told to stop takes nothing more: what comes now is
      // for a run of its own.
      if (live.closing || live.stopped || live.record.run?.status !== "running")
        return undefined;
      const now = Date.now();
      const images = c.images ?? [];
      checkImages(images, live.agent.state.model);
      const { entry, stored, asked, files } = intake(
        described,
        images,
        live.runId,
        now,
      );
      if (!asked) return undefined;
      await room(live, 1);
      live.dirty.add(live.messages.length);
      live.messages.push(asked);
      live.record.messageCount++;
      live.record.updatedAt = now;
      // Owed to the model until it reads it. A host that finds this run
      // without an owner puts it into the history from here.
      const owed = crypto.randomUUID();
      live.owed.set(entry, owed);
      live.record.pending = [
        ...(live.record.pending ?? []),
        { id: owed, message: stored },
      ];
      live.requests.push({
        requestId: c.requestId,
        runId: live.runId,
        input: described.key,
        createdAt: now,
      });
      live.taken.set(c.requestId, described.key);
      live.files.push(...files);
      live.stored.set(entry, stored);
      emit(live, { kind: "message.added", message: asked });
      // Stored before the agent has it, so that an admitted request is never
      // lost. The message is published by now, so the agent gets the input
      // even when this write fails: what the transcript shows, the model has
      // to read. The write is made again with the next one, and its error
      // goes to the caller, who can send the request again and is given this run.
      let failed: unknown;
      try {
        await save(live);
      } catch (error) {
        failed = error;
      }
      live.steered.add(entry);
      if (c.whenBusy === "follow-up") live.agent.followUp(entry);
      else live.agent.steer(entry);
      if (failed) throw failed;
      return { id: live.runId };
    });
  }

  /** The first response format the client of this request can draw. */
  function beginFormat(c: StartCommand) {
    for (const format of options.responseFormats ?? []) {
      const run = format.begin(format.id === "a2ui" ? c.a2ui : undefined);
      if (run) return run;
    }
    return undefined;
  }

  /**
   * How a response format reads the text blocks of the message being
   * streamed. Each block is fed what it grew by, and closed once another block
   * follows it or the message ended.
   */
  function splitter(live: Live, ended: boolean) {
    const { format, blocks } = live;
    if (!format) return undefined;
    return (index: number, text: string, followed: boolean) => {
      let block = blocks.get(index);
      if (!block) {
        block = { fed: 0, parts: [], closed: false };
        blocks.set(index, block);
      }
      const add = (more: Part[]) => {
        for (const part of more) {
          const last = block.parts.at(-1);
          // Text that follows text is the same paragraph, so it stays one part and is sent as deltas.
          if (part.type === "text" && last?.type === "text")
            block.parts[block.parts.length - 1] = {
              type: "text",
              text: last.text + part.text,
            };
          else if (part.type !== "text" || part.text) block.parts.push(part);
        }
      };
      if (!block.closed) {
        if (text.length > block.fed) {
          add(format.feed(text.slice(block.fed)));
          block.fed = text.length;
        }
        if (followed || ended) {
          add(format.close());
          block.closed = true;
        }
      }
      return [...block.parts];
    };
  }

  /**
   * What the prompt for one call shows and offers: the tool's label, laid
   * under what the tool says, laid under what the host says. A function that
   * fails or is late adds nothing, and takes away the answer for the rest of
   * the session, because what it would have said about that is not known.
   */
  async function promptFor(
    call: ToolCallInfo,
    tool: HostTool | undefined,
    signal?: AbortSignal,
  ): Promise<ApprovalPrompt> {
    let failed = false;
    // Made when a function is to be called, and shared by both, so that the
    // two layers together take five seconds at most.
    let patience: { signal: AbortSignal; late: Promise<undefined> } | undefined;
    const bound = () => {
      if (patience) return patience;
      const over = AbortSignal.any([
        lifetime,
        AbortSignal.timeout(DESCRIBE_TIMEOUT),
        ...(signal ? [signal] : []),
      ]);
      const late = new Promise<undefined>((resolve) => {
        if (over.aborted) resolve(undefined);
        else
          over.addEventListener("abort", () => resolve(undefined), {
            once: true,
          });
      });
      patience = { signal: over, late };
      return patience;
    };
    const read = async (source: ApprovalPromptSource | undefined) => {
      if (typeof source !== "function") return promptOf(source);
      const { signal: over, late } = bound();
      const settled = await Promise.race([
        Promise.resolve()
          .then(() => source(call, over))
          .then(
            (value) => ({ value }),
            () => undefined,
          ),
        late,
      ]);
      if (!settled) failed = true;
      return promptOf(settled?.value);
    };
    const [own, host] = await Promise.all([
      read(tool?.approval),
      read(options.approvalPrompt),
    ]);
    const prompt: ApprovalPrompt = {
      ...promptOf({ title: labelOf(tool) }),
      ...own,
      ...host,
    };
    if (failed) prompt.remember = false;
    return prompt;
  }

  /**
   * Decide a tool call by its policy. For `ask` the run shows the call as an
   * approval and waits for `approval.resolve`. Cancelling the run answers no,
   * and so does the end of `approvalTimeoutMs`.
   * Returns nothing when the call may go ahead.
   */
  async function permit(
    live: Live,
    toolCallId: string,
    tool: string,
    args: unknown,
    tools: HostTool[],
    signal?: AbortSignal,
  ) {
    const sessionId = live.record.id;
    const own = tools.find((one) => one.name === tool);
    const call: ToolCallInfo = {
      sessionId,
      runId: live.runId,
      tool,
      args,
      provided: bridge.has(tool),
    };
    const policy =
      options.toolPolicy?.(call) ??
      own?.policy ??
      (call.provided ? "ask" : "auto");
    if (policy === "deny")
      return { block: true, reason: "This tool is not allowed here." };
    if (policy !== "ask") return undefined;
    const prompt = await promptFor(call, own, signal);
    const remember = prompt.remember !== false;
    if (remember && remembered.get(sessionId)?.has(tool)) return undefined;
    const limit = options.approvalTimeoutMs;
    const expires =
      limit !== undefined && limit > 0 && Number.isFinite(limit)
        ? Math.min(limit, LONGEST_TIMER)
        : undefined;
    const { remember: _remember, ...shown } = prompt;
    const approval: Approval = {
      id: crypto.randomUUID(),
      toolCallId,
      tool,
      args,
      ...shown,
      ...(remember ? {} : { remember: false }),
      ...(expires ? { expiresAt: Date.now() + expires } : {}),
    };
    const show = (change: (list: Approval[]) => Approval[]) =>
      enqueue(live, async () => {
        const run = live.record.run;
        if (run?.status !== "running") return;
        await room(live, 1);
        const next = change(run.approvals ?? []);
        setRun(live, next.length ? { ...run, approvals: next } : settled(run));
        await save(live);
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const decision = await new Promise<"allow" | "deny" | "expired">(
      (resolve) => {
        // Taken out of `waiting` at once, so that an answer that arrives
        // after the time is up is refused and remembers nothing.
        const finish = (answer: "allow" | "deny" | "expired") => {
          waiting.delete(approval.id);
          resolve(answer);
        };
        if (signal?.aborted) return finish("deny");
        signal?.addEventListener("abort", () => finish("deny"), { once: true });
        waiting.set(approval.id, { sessionId, tool, remember, decide: finish });
        if (expires) timer = setTimeout(() => finish("expired"), expires);
        show((list) => [...list, approval]).catch(() => finish("deny"));
      },
    );
    clearTimeout(timer);
    // The stored run says the question is open until the tool may start. A
    // host that finds this run without an owner relies on that to tell a call
    // that was not run from one that may have been.
    let recorded = true;
    await show((list) => list.filter((one) => one.id !== approval.id)).catch(
      () => {
        recorded = false;
      },
    );
    if (decision === "expired")
      return {
        block: true,
        reason:
          "Nobody answered the question about this tool call in time, so it was not run.",
      };
    if (decision !== "allow")
      return { block: true, reason: "The user did not allow this tool call." };
    return recorded
      ? undefined
      : {
          block: true,
          reason: "The answer could not be recorded, so the tool was not run.",
        };
  }

  /** The tools of the sources, each given the same bounded time. */
  async function sourced() {
    const sources = options.toolSources ?? [];
    if (!sources.length) return [];
    const patience = AbortSignal.any([
      lifetime,
      AbortSignal.timeout(options.toolSourceTimeoutMs ?? 5000),
    ]);
    const late = new Promise<HostTool[]>((resolve) =>
      patience.addEventListener("abort", () => resolve([]), { once: true }),
    );
    const lists = await Promise.all(
      sources.map((source) =>
        Promise.race([
          // A source that fails leaves the run with the tools of the others.
          Promise.resolve()
            .then(() => source.tools(patience))
            .catch(() => []),
          late,
        ]),
      ),
    );
    return lists.flat();
  }

  async function start(c: StartCommand): Promise<{ id: string }> {
    const first = await admit(c, true);
    if (first) return first;
    // The session was running in the store, in a run that this host was
    // admitting at that moment. It is registered right after its write, so a
    // turn of the event loop later it is there to take this input.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await admit(c, false);
    if (second) return second;
    throw new HarnessError("SESSION_BUSY", "Session already has an active run");
  }

  /**
   * Admit one request. Resolves to nothing when `patient` and the session
   * turned out to be running in a run of this host that could not take the
   * input yet: the caller asks again.
   */
  async function admit(
    c: StartCommand,
    patient: boolean,
  ): Promise<{ id: string } | undefined> {
    const images = c.type === "run.start" ? (c.images ?? []) : [];
    const typed =
      c.type === "run.start" ? describe(c.input, images) : undefined;
    if (c.type === "run.start" && typed && c.whenBusy !== "reject") {
      const running = lives.get(c.sessionId);
      const taken = running && (await steer(running, c, typed));
      if (taken) return taken;
      // The run was ending. What comes now starts once it has.
      if (running) await running.done;
    }
    const current = await store.read(c.sessionId, async (tx) => ({
      record: await tx.session(),
      admitted: await tx.request(c.requestId),
    }));
    const stored = (await recover(current.record))
      ? await store.read(c.sessionId, (tx) => tx.session())
      : current.record;
    // A run that goes on has no input of the user's: the host writes what the model reads.
    const described = typed ?? {
      model: current.admitted ? "" : resumption(c as ResumeCommand, stored),
      shown: undefined,
      key: `resume ${JSON.stringify((c as ResumeCommand).decisions ?? {})}`,
    };
    const resumes = c.type === "run.resume" ? stored.run?.id : undefined;
    // A model that cannot be resolved rejects the request before anything is recorded.
    // A retried request already has its run, and that run keeps the model it started with.
    const binding = current.admitted
      ? undefined
      : await resolver.resolve(
          c.model ?? (resumes ? stored.run?.model : undefined),
          lifetime,
        );
    const format = binding ? beginFormat(c) : undefined;
    const found = binding ? await sourced() : [];
    const id = crypto.randomUUID();
    const { systemPrompt } = options;
    const instructions =
      typeof systemPrompt !== "function"
        ? systemPrompt
        : binding &&
          (await systemPrompt({
            sessionId: c.sessionId,
            runId: id,
            data: dataOf(stored),
            signal: lifetime,
          }));
    const release = await acquire(id);
    if (!release)
      throw new HarnessError("LOCK_BUSY", "Unable to acquire run lock");
    let owned = false;
    admitting.set(c.sessionId, (admitting.get(c.sessionId) ?? 0) + 1);
    try {
      const now = Date.now();
      if (binding) checkImages(images, binding.model);
      const {
        entry: input,
        stored,
        asked,
        files,
      } = intake(described, images, id, now);
      const { shown } = described;
      // The session, the input when there is one, and the run.
      const events = asked ? 3 : 2;
      // One transaction: the request is admitted with its run and its input, or not at all.
      const admitted = await store.write(c.sessionId, async (tx) => {
        const record = await tx.session();
        const previous = await tx.request(c.requestId);
        if (previous) {
          if (previous.input !== described.key)
            throw new HarnessError(
              "REQUEST_CONFLICT",
              "Request id reused with different input",
            );
          return { runId: previous.runId, admitted: undefined };
        }
        if (record.run?.status === "running") {
          // The run may be this host's own, admitted a moment ago by a
          // request that came at the same time. Then it takes this input.
          if (
            patient &&
            c.type === "run.start" &&
            c.whenBusy !== "reject" &&
            (lives.has(c.sessionId) || (admitting.get(c.sessionId) ?? 0) > 1)
          )
            return { runId: "", again: true, admitted: undefined };
          throw new HarnessError(
            "SESSION_BUSY",
            "Session already has an active run",
          );
        }
        // Someone else may have gone on from the interrupted run in the meantime.
        if (c.type === "run.resume" && record.run?.id !== resumes)
          throw new HarnessError(
            "NOT_RESUMABLE",
            "The last run of this session was not interrupted",
          );
        if (!binding)
          throw new HarnessError(
            "REQUEST_CONFLICT",
            "The request changed while it was being admitted. Send it again.",
          );
        // What was summarized is not read again.
        const history = await withImages(
          tx,
          await tx.entries(record.compaction?.entry ?? 0),
        );
        await tx.expireRequests(now - REQUEST_TTL);
        tx.putRequest({
          requestId: c.requestId,
          runId: id,
          input: described.key,
          createdAt: now,
        });
        const first = Math.max(record.sequence, record.reserved);
        const run: Run = {
          id,
          status: "running",
          startedAt: now,
          ...modelOf(binding.ref),
          ...(resumes ? { resumes } : {}),
        };
        const next: SessionRecord = {
          ...record,
          title: record.title || (shown ? sessionTitle(shown) : ""),
          updatedAt: now,
          sequence: first + events,
          reserved: first + events + RESERVE,
          run,
          messageCount: record.messageCount + (asked ? 1 : 0),
          entryCount: record.entryCount + 1,
          runStart: { message: record.messageCount, entry: record.entryCount },
        };
        if (binding.ref) next.model = binding.ref;
        else delete next.model;
        if (asked) tx.putMessage(record.messageCount, asked);
        tx.putEntry(record.entryCount, { runId: id, message: stored });
        for (const file of files) tx.putAttachment(file);
        tx.putSession(next);
        tx.putRun(run);
        return { runId: id, admitted: { record: next, history, first } };
      });
      if ("again" in admitted) return undefined;
      if (!admitted.admitted || !binding) return { id: admitted.runId };
      const { record, history, first } = admitted.admitted;
      // The host's own tools, those found at run time, and those that clients
      // provide right now. The first of a name wins.
      const tools: HostTool[] = [];
      for (const tool of [
        ...(options.tools ?? []),
        ...found,
        ...bridge.tools(c.toolProviders),
      ])
        if (!tools.some((one) => one.name === tool.name)) tools.push(tool);
      const origin: ToolContext = {
        sessionId: c.sessionId,
        runId: id,
        data: dataOf(record),
      };
      const { temperature } = options;
      const agent = new Agent({
        initialState: {
          model: binding.model,
          systemPrompt: [instructions, format?.systemPrompt]
            .filter(Boolean)
            .join("\n\n"),
          // Each call is told its session and run.
          tools: tools.map((tool) => ({
            ...tool,
            execute: (callId, args, signal, update) =>
              tool.execute(callId, args, signal, update, origin),
          })),
          thinkingLevel: thinkingFor(
            binding.model,
            c.thinkingLevel ?? options.thinkingLevel,
          ),
        },
        streamFn:
          temperature === undefined
            ? binding.streamFn
            : (model, request, sampling) =>
                binding.streamFn(model, request, { ...sampling, temperature }),
        // At the limit the run ends. The calls of the last reply have run.
        finishTurn: ({ toolResults }) => {
          if (++live.turns < (options.maxTurns ?? Infinity)) return;
          if (toolResults.length) live.limited = true;
          return { action: "end" };
        },
        beforeToolCall: async (context, signal) => {
          const own = await options.beforeToolCall?.(context, signal);
          if (own?.block) return own;
          const { id: callId, name } = context.toolCall;
          return (
            (await permit(live, callId, name, context.args, tools, signal)) ??
            own
          );
        },
        // Applied before the result enters the history, so one large page cannot fill the context.
        afterToolCall: async ({ result }) =>
          capped(result.content, options.toolResultLimit ?? RESULT_LIMIT),
        // What the model is sent of the history, decided before every request.
        transformContext: async (messages, signal) => {
          const sent = await fit(live, binding, messages, signal);
          live.asked = Date.now();
          return sent;
        },
        sessionId: c.sessionId,
      });
      const earlier = history.map((entry) => entry.message) as AgentMessage[];
      let base = record.compaction?.entry ?? 0;
      // A result whose call was summarized away means nothing to a provider.
      while (base > 0 && earlier[0]?.role === "toolResult") {
        earlier.shift();
        base++;
      }
      agent.state.messages = [...agent.state.messages, ...earlier];
      const live: Live = {
        runId: id,
        agent,
        record,
        reserved: record.reserved,
        first: record.messageCount - (asked ? 1 : 0),
        messages: asked ? [asked] : [],
        dirty: new Set(),
        entries: [],
        recorded: [input],
        format,
        blocks: new Map(),
        corrections: new Set(),
        base,
        cut: 0,
        began: new Map(),
        tools: new Map(tools.map((tool) => [tool.name, tool])),
        turns: 0,
        steered: new Set(),
        requests: [],
        taken: new Map(),
        owed: new Map(),
        files: [],
        stored: new Map(),
        queue: Promise.resolve(),
        done: Promise.resolve(),
      };
      lives.set(c.sessionId, live);
      active.set(id, live);
      owned = true;
      const worked = work();
      const numbered = (change: Change, offset: number) =>
        publish({
          ...change,
          sessionId: c.sessionId,
          sequence: first + offset,
        } as SessionEvent);
      numbered(
        {
          kind: "session.updated",
          title: record.title,
          updatedAt: record.updatedAt,
          ...modelOf(record.model),
        },
        1,
      );
      if (asked) numbered({ kind: "message.added", message: asked }, 2);
      // biome-ignore lint/style/noNonNullAssertion: the transaction above set the run
      numbered({ kind: "run.updated", run: record.run! }, events);
      live.done = execute(live, input, binding)
        .catch((error) => console.error("Run could not be persisted", error))
        .finally(() => {
          // The session may already be running its next input.
          if (lives.get(c.sessionId) === live) lives.delete(c.sessionId);
          active.delete(id);
          release();
          worked();
        });
      if (lifetime.aborted) agent.abort();
      return { id };
    } finally {
      const left = (admitting.get(c.sessionId) ?? 1) - 1;
      if (left > 0) admitting.set(c.sessionId, left);
      else admitting.delete(c.sessionId);
      if (!owned) release();
    }
  }

  return {
    start,
    /** An image of a session, with its content. Any host of the store can answer. */
    async attachment(sessionId: string, id: string): Promise<Attachment> {
      const file = await store.read(sessionId, (tx) => tx.attachment(id));
      if (!file)
        throw new HarnessError("ATTACHMENT_NOT_FOUND", "No such attachment");
      return {
        id: file.id,
        mediaType: file.mediaType as Attachment["mediaType"],
        ...(file.name ? { name: file.name } : {}),
        data: file.data,
      };
    },
    async create(): Promise<Session> {
      return session(await store.create(), []);
    },
    /** The session as of now. For a run this host owns, that includes what is not stored yet. */
    async snapshot(sessionId: string): Promise<Session> {
      for (;;) {
        const live = lives.get(sessionId);
        const stored = await store.read(sessionId, async (tx) => ({
          record: await tx.session(),
          messages: await tx.messages(),
        }));
        // The run may have ended, or started, while the store was read.
        if (lives.get(sessionId) !== live) continue;
        if (live)
          return structuredClone(
            session(live.record, [
              ...stored.messages.slice(0, live.first),
              ...live.messages,
            ]),
          );
        if (await recover(stored.record)) continue;
        return session(stored.record, stored.messages);
      }
    },
    async list(
      c: Extract<Command, { type: "session.list" }>,
    ): Promise<SessionPage> {
      const page = await store.list({ limit: c.limit, cursor: c.cursor });
      const sessions = await Promise.all(
        page.sessions.map(async (record) => {
          const live = lives.get(record.id);
          if (live) return structuredClone(summary(live.record));
          if (!(await recover(record))) return summary(record);
          return summary(await store.read(record.id, (tx) => tx.session()));
        }),
      );
      return {
        sessions,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
    async rename(sessionId: string, title: string) {
      const live = lives.get(sessionId);
      // The time stays as it is: a session moves up the list when it is used, not when it is renamed.
      const renamed = (record: SessionRecord): Change => {
        record.title = title;
        return {
          kind: "session.updated",
          title,
          updatedAt: record.updatedAt,
          ...modelOf(record.model),
        };
      };
      if (!live) return change(sessionId, renamed);
      // This host owns the run, so the rename takes the next number in its sequence.
      await enqueue(live, async () => {
        await room(live, 1);
        emit(live, renamed(live.record));
        // A run that has just ended numbers nothing more.
        await save(live, live.record.run?.status === "running" ? RESERVE : 0);
      });
    },
    async remove(sessionId: string) {
      await change(sessionId, () => "remove");
      remembered.delete(sessionId);
    },
    async cancel(runId: string) {
      const live = active.get(runId);
      if (live) {
        live.stopped = true;
        live.agent.abort();
        return;
      }
      const found = await store.findRun(runId);
      if (!found) throw new HarnessError("RUN_NOT_FOUND", "Unknown run");
      const record = await store.read(found.sessionId, (tx) => tx.session());
      if (record.run?.id !== runId || record.run.status !== "running") return;
      if (!(await recover(record)))
        throw new HarnessError("NOT_OWNER", "Another host owns the active run");
    },
    /** Answer a tool call that waits for the user. */
    resolveApproval(c: Extract<Command, { type: "approval.resolve" }>) {
      const call = waiting.get(c.approvalId);
      if (!call)
        throw new HarnessError(
          "APPROVAL_NOT_FOUND",
          "No tool call waits for this answer here",
        );
      // A prompt that offered no answer for the session gets a yes to this call alone.
      if (c.decision === "allow" && c.remember === "session" && call.remember) {
        const allowed = remembered.get(call.sessionId) ?? new Set();
        remembered.set(call.sessionId, allowed.add(call.tool));
      }
      call.decide(c.decision);
    },
    async dispose() {
      for (const live of active.values()) {
        live.stopped = true;
        live.agent.abort();
      }
      await Promise.all([...active.values()].map((live) => live.done));
    },
  };
}
