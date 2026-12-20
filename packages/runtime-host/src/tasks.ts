import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import { compile } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import {
  type Command,
  HarnessError,
  isModelRef,
  isThinkingLevel,
  type TaskEvent,
  type TaskInfo,
  type TaskResult,
  type ToolCallRecord,
} from "@pi-web-harness/protocol";
import { publicError } from "./models.js";
import { thinkingFor } from "./thinking.js";
import { tracer } from "./trace.js";
import type {
  HostTool,
  ModelBinding,
  ModelResolver,
  RuntimeOptions,
  TaskDefinition,
  TaskRequest,
} from "./types.js";

type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;
type ToolResultMessage = Extract<AgentMessage, { role: "toolResult" }>;
type Part = { type: string; text?: string };

/** The tool a model calls to hand back a result that has a schema. */
const RESULT_TOOL = "submit_result";
const DEFAULT_MAX_TURNS = 8;
/** The shortest time between two progress events of one reply. */
const PROGRESS_INTERVAL = 35;

/** Identity helper that fixes a task's input and output types. */
export function defineTask<TInput = unknown, TOutput = string>(
  definition: TaskDefinition<TInput, TOutput>,
): TaskDefinition<TInput, TOutput> {
  return definition;
}

const text = (parts: readonly Part[]) =>
  parts
    .flatMap((part) => (part.type === "text" ? [part.text ?? ""] : []))
    .join("");
const preview = (value: string) =>
  value.length > 300 ? `${value.slice(0, 300)}…` : value;
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Check `value` against a JSON Schema. Returns the value, or the reasons it is
 * invalid. `coerce` accepts what models often send, such as `"42"` for a number.
 */
function check(schema: object, value: unknown, coerce: boolean) {
  let result: ReturnType<ReturnType<typeof compile>["validate"]>;
  try {
    result = coerce
      ? compile(schema, { formats, coerce: true }).parse(structuredClone(value))
      : compile(schema, { formats }).validate(value);
  } catch (e) {
    throw new HarnessError(
      "INVALID_TASK",
      `Unusable JSON Schema: ${reason(e)}`,
    );
  }
  if (result.ok) return { value: result.value as unknown };
  return {
    errors: result.errors
      .map((e) => `${e.path || "root"}: ${e.message}`)
      .join("; "),
  };
}

/** Read a JSON value from a model reply that may wrap it in a code fence or in prose. */
function parseJson(reply: string): unknown {
  const trimmed = reply.trim();
  const fenced = /^```[a-z]*\s*\n([\s\S]*?)\n?```$/i.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.search(/[[{]/);
    const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
    if (start === -1 || end <= start) throw new Error("no JSON value found");
    return JSON.parse(body.slice(start, end + 1));
  }
}

/** Registry and runner for the host's tasks. A task shares nothing with sessions. */
export function createTaskRunner(
  options: RuntimeOptions,
  resolver: ModelResolver,
  publish: (event: TaskEvent) => void,
) {
  const definitions = new Map<string, TaskDefinition>();
  for (const task of options.tasks ?? []) {
    if (definitions.has(task.name))
      throw new HarnessError(
        "INVALID_TASK",
        `Task "${task.name}" is registered twice`,
      );
    definitions.set(task.name, task);
  }
  const active = new Map<
    string,
    { controller: AbortController; done: Promise<unknown> }
  >();
  const trace = tracer(options);

  async function execute(
    id: string,
    definition: TaskDefinition,
    rawInput: unknown,
    signal: AbortSignal,
    progress: boolean,
  ): Promise<TaskResult> {
    const { name } = definition;
    const invalid = (message: string) =>
      new HarnessError("INVALID_TASK", `Task "${name}" ${message}`);
    const cancelled = () =>
      new HarnessError("TASK_CANCELLED", `Task "${name}" was cancelled`);

    let input = rawInput;
    if (definition.inputSchema) {
      const checked = check(definition.inputSchema, rawInput, false);
      if (checked.errors)
        throw new HarnessError(
          "INVALID_TASK_INPUT",
          `Invalid input for task "${name}": ${checked.errors}`,
        );
      input = checked.value;
    }

    let request: TaskRequest;
    try {
      request = await definition.prepare(input, { signal });
    } catch (e) {
      if (signal.aborted) throw cancelled();
      if (e instanceof HarnessError) throw e;
      throw new HarnessError(
        "TASK_FAILED",
        `Task "${name}" could not be prepared: ${reason(e)}`,
      );
    }
    if (signal.aborted) throw cancelled();

    if (typeof request?.prompt !== "string" && !Array.isArray(request?.prompt))
      throw invalid("must return a `prompt` from `prepare`");
    const loop = request.loop === true;
    const maxTurns = loop ? (request.maxTurns ?? DEFAULT_MAX_TURNS) : 1;
    const schema = request.outputSchema ?? definition.outputSchema;
    const mode = request.outputMode ?? definition.outputMode ?? "tool";
    if (mode !== "tool" && mode !== "text")
      throw invalid(`asks for the unknown output mode "${String(mode)}"`);
    const viaTool = schema && mode === "tool";
    const retries = request.retries ?? 0;
    if (!Number.isInteger(retries) || retries < 0)
      throw invalid("needs `retries` to be a whole number, 0 or more");
    if (request.parse !== undefined && typeof request.parse !== "function")
      throw invalid("needs `parse` to be a function");
    const tools = [...(request.tools ?? [])];
    if (!loop && tools.length > 0)
      throw invalid("returns tools without `loop: true`");
    if (!Number.isInteger(maxTurns) || maxTurns < 1)
      throw invalid("needs `maxTurns` to be a positive integer");
    if (tools.some((tool) => tool.name === RESULT_TOOL))
      throw invalid(`cannot have a tool named "${RESULT_TOOL}"`);
    if (
      request.thinkingLevel !== undefined &&
      !isThinkingLevel(request.thinkingLevel)
    )
      throw invalid(
        `asks for the unknown thinking level "${String(request.thinkingLevel)}"`,
      );
    if (viaTool && (schema as { type?: unknown }).type !== "object")
      throw invalid(
        'needs an object `outputSchema` in "tool" mode. Use `outputMode: "text"` for other shapes',
      );

    // A reference picks one of the user's models. A model object rides on the default binding.
    const requested = request.model;
    let binding: ModelBinding;
    try {
      binding = await resolver.resolve(
        isModelRef(requested) ? requested : undefined,
        signal,
      );
    } catch (e) {
      if (signal.aborted) throw cancelled();
      if (e instanceof HarnessError) throw e;
      throw new HarnessError(
        "TASK_FAILED",
        `Task "${name}" has no model to run on: ${reason(e)}`,
      );
    }
    if (signal.aborted) throw cancelled();
    const model =
      requested && !isModelRef(requested) ? requested : binding.model;

    let submitted: { value: unknown } | undefined;
    let instruction: string | undefined;
    if (viaTool) {
      instruction = `Give the result by calling the \`${RESULT_TOOL}\` tool once. Do not answer in plain text.`;
      const resultTool: HostTool = {
        name: RESULT_TOOL,
        label: "Submit result",
        description: "Submit the final result of the task.",
        parameters: schema,
        // Providers that can enforce a schema do so. The loop checks the arguments either way.
        constrainedSampling: { type: "json_schema", strict: "prefer" },
        async execute(_id, value) {
          submitted = { value };
          return {
            content: [{ type: "text", text: "Result received." }],
            details: null,
            terminate: true,
          };
        },
      };
      tools.push(resultTool);
    } else if (schema) {
      instruction = `Reply with one JSON value and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
    }

    let turns = 0;
    // Model requests this invocation may make. Each retry adds a first attempt's worth.
    let allowed = maxTurns;
    let retried = 0;
    let limited = false;
    const calls: ToolCallRecord[] = [];
    const { temperature, maxTokens } = request;
    const hostPolicy = options.beforeToolCall;
    const agent = new Agent({
      initialState: {
        model,
        systemPrompt: [request.systemPrompt, instruction]
          .filter(Boolean)
          .join("\n\n"),
        tools,
        thinkingLevel: thinkingFor(model, request.thinkingLevel),
      },
      streamFn: (model, context, streamOptions) => {
        // Past the limit nothing may reach the provider. The agent records the throw as an aborted reply.
        if (limited) throw new Error("Turn limit reached");
        // The agent has no sampling options of its own, so they are added on the way to the provider.
        return binding.streamFn(model, context, {
          ...streamOptions,
          ...(temperature === undefined ? {} : { temperature }),
          ...(maxTokens === undefined ? {} : { maxTokens }),
        });
      },
      // The host's tool policy covers task tools too, but not the result tool, which has no effect.
      beforeToolCall: hostPolicy
        ? async (context, toolSignal) =>
            context.toolCall.name === RESULT_TOOL
              ? undefined
              : hostPolicy(context, toolSignal)
        : undefined,
      finishTurn: () => (submitted ? { action: "end" } : undefined),
    });
    // Progress is the reply's text as it grows, and the tools as they run.
    // Nothing of it is stored: the caller gets the whole result at the end.
    let shown = 0;
    let shownAt = 0;
    const show = (reply: AgentMessage, flush: boolean) => {
      if (!progress || reply.role !== "assistant") return;
      if (!flush && Date.now() - shownAt < PROGRESS_INTERVAL) return;
      const soFar = text(reply.content);
      if (soFar.length <= shown) return;
      publish({ kind: "task.delta", taskId: id, text: soFar.slice(shown) });
      shown = soFar.length;
      shownAt = Date.now();
    };
    const report = (call: ToolCallRecord) => {
      if (progress)
        publish({ kind: "task.tool", taskId: id, tool: { ...call } });
    };
    agent.subscribe((event) => {
      if (event.type === "turn_start") {
        // A turn only starts when the loop wants another model request.
        if (turns++ >= allowed) {
          limited = true;
          agent.abort();
        }
      } else if (
        event.type === "tool_execution_end" &&
        event.toolName === RESULT_TOOL &&
        event.isError &&
        retried < retries
      ) {
        // The refusal says what is wrong, and the next request is the retry.
        retried++;
        allowed = turns + maxTurns;
      } else if (event.type === "message_start") {
        shown = 0;
      } else if (event.type === "message_update") {
        show(event.message, false);
      } else if (event.type === "message_end") {
        show(event.message, true);
      } else if (event.type === "tool_execution_start") {
        if (event.toolName !== RESULT_TOOL) {
          const call: ToolCallRecord = {
            id: event.toolCallId,
            name: event.toolName,
            status: "running",
          };
          calls.push(call);
          report(call);
        }
      } else if (event.type === "tool_execution_end") {
        const call = calls.find((c) => c.id === event.toolCallId);
        if (call) {
          call.status = event.isError ? "failed" : "completed";
          report(call);
        }
      }
    });

    const ask = async (content: TaskRequest["prompt"]) => {
      const abort = () => agent.abort();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await agent.prompt({ role: "user", content, timestamp: Date.now() });
      } catch (e) {
        if (signal.aborted) throw cancelled();
        throw new HarnessError("TASK_FAILED", reason(e));
      } finally {
        signal.removeEventListener("abort", abort);
      }
      if (signal.aborted) throw cancelled();
    };
    const overLimit = () =>
      new HarnessError(
        "TASK_TURN_LIMIT",
        `Task "${name}" was not finished after ${maxTurns} model request${maxTurns === 1 ? "" : "s"}`,
      );
    const badOutput = (detail: string) =>
      new HarnessError(
        "INVALID_TASK_OUTPUT",
        `Task "${name}" returned an invalid result: ${detail}`,
      );

    // Stopping at the turn limit leaves an aborted reply behind. It is not a model request.
    const replies = () =>
      agent.state.messages.filter(
        (m): m is AssistantMessage =>
          m.role === "assistant" && m.stopReason !== "aborted",
      );
    /**
     * The result of the conversation so far, or what is wrong with it. A
     * failed request or the turn limit is final.
     */
    const settle = async (): Promise<
      { output: unknown } | { wrong: string; shown: string }
    > => {
      const last = replies().at(-1);
      if (!last || last.stopReason === "error")
        throw new HarnessError(
          "TASK_FAILED",
          last?.errorMessage
            ? await publicError(binding, last.errorMessage)
            : "The model returned no reply",
        );
      const reply = text(last.content);
      if (submitted) return { output: submitted.value };
      const tail = agent.state.messages
        .filter((m) => !(m.role === "assistant" && m.stopReason === "aborted"))
        .at(-1) as ToolResultMessage | undefined;
      // A refused submission explains itself better than the turn limit that followed it.
      if (tail?.role === "toolResult" && tail.toolName === RESULT_TOOL) {
        // The refusal lists the failures first, then repeats the arguments.
        const wrong = preview(text(tail.content).split("\n\n")[0]);
        return { wrong, shown: wrong };
      }
      if (limited) throw overLimit();
      if (!schema && !request.parse) return { output: reply };
      let value: unknown;
      try {
        value = request.parse ? await request.parse(reply) : parseJson(reply);
      } catch (e) {
        return {
          wrong: reason(e),
          shown: `${reason(e)}. Model reply: ${preview(reply)}`,
        };
      }
      if (!schema) return { output: value };
      const checked = check(schema, value, true);
      if (checked.errors)
        return {
          wrong: checked.errors,
          shown: `${checked.errors}. Model reply: ${preview(reply)}`,
        };
      return { output: checked.value };
    };

    await ask(request.prompt);
    let output: unknown;
    for (;;) {
      const outcome = await settle();
      if ("output" in outcome) {
        output = outcome.output;
        break;
      }
      if (limited || retried >= retries) throw badOutput(outcome.shown);
      retried++;
      allowed = turns + maxTurns;
      let again: string;
      try {
        again = request.retryPrompt
          ? request.retryPrompt(outcome.wrong)
          : `That reply cannot be used: ${outcome.wrong}. ${
              viaTool
                ? `Give the result by calling the \`${RESULT_TOOL}\` tool.`
                : schema
                  ? "Reply again with one JSON value and nothing else."
                  : "Reply again."
            }`;
      } catch (e) {
        throw new HarnessError(
          "TASK_FAILED",
          `Task "${name}" could not write its retry prompt: ${reason(e)}`,
        );
      }
      await ask(again);
    }
    const all = replies();
    const last = all.at(-1) as AssistantMessage;

    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    };
    for (const m of all) {
      usage.input += m.usage.input;
      usage.output += m.usage.output;
      usage.cacheRead += m.usage.cacheRead;
      usage.cacheWrite += m.usage.cacheWrite;
      usage.totalTokens += m.usage.totalTokens;
    }
    return {
      id,
      name,
      output,
      text: text(last.content),
      requests: all.length,
      truncated: last.stopReason === "length",
      tools: calls,
      usage,
    };
  }

  return {
    list(): TaskInfo[] {
      return [...definitions.values()].map((task) => ({
        name: task.name,
        ...(task.description ? { description: task.description } : {}),
        ...(task.inputSchema ? { inputSchema: task.inputSchema } : {}),
        ...(task.outputSchema ? { outputSchema: task.outputSchema } : {}),
      }));
    },
    run(command: Extract<Command, { type: "task.run" }>) {
      const definition = definitions.get(command.name);
      if (!definition)
        throw new HarnessError(
          "TASK_NOT_FOUND",
          `Unknown task "${command.name}"`,
        );
      if (active.has(command.id))
        throw new HarnessError(
          "REQUEST_CONFLICT",
          "Task invocation id is already in use",
        );
      const controller = new AbortController();
      const startedAt = Date.now();
      const about = { taskId: command.id, task: definition.name, startedAt };
      const done = execute(
        command.id,
        definition,
        command.input,
        controller.signal,
        command.progress === true,
      )
        .then(
          (result) => {
            trace?.({
              type: "task",
              ...about,
              status: "completed",
              endedAt: Date.now(),
              usage: result.usage,
            });
            return result;
          },
          (error) => {
            const code = error instanceof HarnessError ? error.code : undefined;
            trace?.({
              type: "task",
              ...about,
              status: code === "TASK_CANCELLED" ? "cancelled" : "failed",
              endedAt: Date.now(),
              ...(code ? { error: code } : {}),
            });
            throw error;
          },
        )
        .finally(() => active.delete(command.id));
      active.set(command.id, { controller, done });
      return done;
    },
    /** Unknown ids are ignored: the invocation may already have settled. */
    cancel(id: string) {
      active.get(id)?.controller.abort();
    },
    async dispose() {
      const pending = [...active.values()];
      for (const task of pending) task.controller.abort();
      await Promise.allSettled(pending.map((task) => task.done));
    },
  };
}
