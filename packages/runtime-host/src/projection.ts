import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@pi-web/protocol";

/** Project a model-facing message onto the text-only message shown to clients. */
export function display(message: AgentMessage): Message | undefined {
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
