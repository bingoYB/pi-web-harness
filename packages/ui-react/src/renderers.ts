import type { Message, Part } from "@pi-web/protocol";
import type { ComponentType } from "react";

export type TextPart = Extract<Part, { type: "text" }>;
export type ThinkingPart = Extract<Part, { type: "thinking" }>;
export type ToolCallPart = Extract<Part, { type: "tool-call" }>;
export type ToolResultPart = Extract<Part, { type: "tool-result" }>;

export interface PartProps<P extends Part = Part> {
  part: P;
  /** The message the part belongs to. */
  message: Message;
}

export interface ToolProps {
  /** The call, with the arguments the model wrote. They are model output: do not trust them. */
  call: ToolCallPart;
  /** The tool's result, once there is one. */
  result?: ToolResultPart;
  message: Message;
}

/**
 * How the transcript draws each kind of part. Anything left out is drawn the
 * default way. `tools` picks a renderer by tool name, which is how an
 * application shows its own card for one of its tools.
 */
export interface PartRenderers {
  text?: ComponentType<PartProps<TextPart>>;
  thinking?: ComponentType<PartProps<ThinkingPart>>;
  /** Every tool call that has no renderer of its own in `tools`. */
  toolCall?: ComponentType<ToolProps>;
  tools?: Record<string, ComponentType<ToolProps>>;
}
