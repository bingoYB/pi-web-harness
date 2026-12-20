import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  Message,
  ModelRef,
  Part,
  SessionEvent,
  ToolStatus,
  Usage,
} from "@pi-web-harness/protocol";

// The one place that knows what pi-agent-core's messages look like. A change
// upstream lands here.

type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;
type ToolResultMessage = Extract<AgentMessage, { role: "toolResult" }>;
type UserMessage = Extract<AgentMessage, { role: "user" }>;
/** An event of one session before the host numbers it. */
export type Change = SessionEvent extends infer E
  ? E extends unknown
    ? Omit<E, "sessionId" | "sequence">
    : never
  : never;

/** Images are not shown yet, so a tool result that holds one says so in its text. */
function text(content: UserMessage["content"] | ToolResultMessage["content"]) {
  if (typeof content === "string") return content;
  return content
    .map((part) => (part.type === "text" ? part.text : "[image]"))
    .join("");
}

/** The model-facing form of an input, as pi-agent-core builds it for a prompt with images. */
export function userEntry(
  input: string,
  time: number,
  images: { mediaType: string; data: string }[] = [],
): UserMessage {
  return {
    role: "user",
    content: [
      { type: "text", text: input },
      ...images.map(({ data, mediaType }) => ({
        type: "image" as const,
        data,
        mimeType: mediaType,
      })),
    ],
    timestamp: time,
  };
}

/**
 * The parts of an assistant message, in the order the model produced them.
 * `split` is how a response format reads a text block: it gets the block's
 * position, its text so far and whether a later block follows it. `label`
 * names a tool for clients.
 */
export function assistantParts(
  message: AssistantMessage,
  status: (toolCallId: string) => ToolStatus,
  split?: (index: number, text: string, followed: boolean) => Part[],
  label?: (name: string) => string | undefined,
): Part[] {
  return message.content.flatMap((part, index): Part[] => {
    if (part.type === "text") {
      if (split)
        return split(index, part.text, index < message.content.length - 1);
      return part.text ? [{ type: "text", text: part.text }] : [];
    }
    if (part.type === "thinking")
      // Redacted thinking has no readable text.
      return part.thinking ? [{ type: "thinking", text: part.thinking }] : [];
    if (part.type === "toolCall") {
      const shown = label?.(part.name);
      return [
        {
          type: "tool-call",
          id: part.id,
          name: part.name,
          ...(shown ? { label: shown } : {}),
          args: part.arguments,
          status: status(part.id),
        },
      ];
    }
    return [];
  });
}

/** `details` is what the tool hands to clients, already made JSON. */
export function toolResultParts(
  message: ToolResultMessage,
  details?: unknown,
): Part[] {
  return [
    {
      type: "tool-result",
      toolCallId: message.toolCallId,
      name: message.toolName,
      text: text(message.content),
      isError: message.isError,
      ...(details === undefined ? {} : { details }),
    },
  ];
}

export function userParts(message: UserMessage): Part[] {
  return [{ type: "text", text: text(message.content) }];
}

/** What a model request cost, once the provider has said. */
export function usageOf(message: AssistantMessage): Usage | undefined {
  const { input, output, cacheRead, cacheWrite, totalTokens } = message.usage;
  if (!totalTokens && !input && !output) return undefined;
  return { input, output, cacheRead, cacheWrite, totalTokens };
}

export function addUsage(total: Usage | undefined, more: Usage): Usage {
  return {
    input: (total?.input ?? 0) + more.input,
    output: (total?.output ?? 0) + more.output,
    cacheRead: (total?.cacheRead ?? 0) + more.cacheRead,
    cacheWrite: (total?.cacheWrite ?? 0) + more.cacheWrite,
    totalTokens: (total?.totalTokens ?? 0) + more.totalTokens,
  };
}

/**
 * The smallest events that turn `previous` into `next`. Text that only grew
 * becomes deltas. Anything else, such as a new tool call or changed arguments,
 * replaces the message.
 */
export function diff(previous: Message, next: Message): Change[] {
  const deltas: Change[] = [];
  const replaced: Change[] = [{ kind: "message.updated", message: next }];
  if (next.parts.length < previous.parts.length) return replaced;
  for (const [index, part] of next.parts.entries()) {
    const before = previous.parts[index];
    if (part.type !== "text" && part.type !== "thinking") {
      // Compared as JSON, which is what a client receives.
      if (JSON.stringify(part) !== JSON.stringify(before)) return replaced;
      continue;
    }
    if (before && before.type !== part.type) return replaced;
    const had = before && "text" in before ? before.text : "";
    if (!part.text.startsWith(had)) return replaced;
    if (before && part.text.length === had.length) continue;
    deltas.push({
      kind: "message.delta",
      messageId: next.id,
      part: index,
      type: part.type,
      text: part.text.slice(had.length),
    });
  }
  return deltas;
}

/** Set the status of tool calls in a message. Returns the same object when nothing changed. */
export function withToolStatus(
  message: Message,
  change: (part: Extract<Part, { type: "tool-call" }>) => ToolStatus,
): Message {
  let changed = false;
  const parts = message.parts.map((part) => {
    if (part.type !== "tool-call") return part;
    const status = change(part);
    if (status === part.status) return part;
    changed = true;
    return { ...part, status };
  });
  return changed ? { ...message, parts } : message;
}

/**
 * Results for tool calls that never got one, because the run ended first.
 * Providers reject a history in which a tool call has no result. Calls of a
 * reply that failed or was aborted are left alone: pi-ai does not send such a
 * reply again, so a result for it would have no call.
 */
export function danglingResults(
  history: unknown[],
  why: (toolCallId: string) => string,
  time: number,
): ToolResultMessage[] {
  const answered = new Set<string>();
  const calls: { id: string; name: string }[] = [];
  for (const message of history as AgentMessage[]) {
    if (message.role === "toolResult") answered.add(message.toolCallId);
    if (
      message.role !== "assistant" ||
      message.stopReason === "error" ||
      message.stopReason === "aborted"
    )
      continue;
    for (const part of message.content)
      if (part.type === "toolCall") calls.push(part);
  }
  return calls
    .filter((call) => !answered.has(call.id))
    .map((call) => ({
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: why(call.id) }],
      isError: true,
      timestamp: time,
    }));
}

export function modelOf(ref: ModelRef | undefined) {
  return ref ? { model: ref } : {};
}
