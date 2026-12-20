import type { AnswerSlotProps } from "@pi-web-harness/ui-react";
import { isToolId, type ToolId } from "./tools";

/** The assistant's tools that read or change a tool of the site. */
const SITE_TOOLS = new Set(["read_tool", "open_tool", "set_input", "run_tool"]);

/**
 * The site's tools that one turn of the conversation read or changed, in the
 * order it used them, from what the assistant's tools returned. A result is
 * tool output, and links are drawn from this list, so only ids of the site's
 * own tools come through.
 */
export function toolsUsed(turn: AnswerSlotProps["turn"]): ToolId[] {
  const used = new Set<ToolId>();
  for (const message of turn)
    for (const part of message.parts) {
      if (part.type !== "tool-result" || part.isError) continue;
      if (!SITE_TOOLS.has(part.name)) continue;
      try {
        const id = JSON.parse(part.text)?.tool?.id;
        if (isToolId(id)) used.add(id);
      } catch {
        // Not a result this site wrote.
      }
    }
  return [...used];
}
