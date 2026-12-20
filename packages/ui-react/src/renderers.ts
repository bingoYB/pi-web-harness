import type {
  A2uiCapabilities,
  Approval,
  Message,
  Part,
} from "@pi-web-harness/protocol";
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
  /**
   * The call, with the arguments the model wrote. They are model output: do
   * not trust them. `call.label` is what the host calls the tool, when it has
   * a label other than `call.name`.
   */
  call: ToolCallPart;
  /**
   * The tool's result, once there is one. `result.text` is what the model
   * read. `result.details` is a JSON value the tool handed to clients, when
   * the tool opted in: the ids of what it found, for example. Both are
   * untrusted. Check the shape of `details` before using it, and write what
   * it holds as text.
   */
  result?: ToolResultPart;
  message: Message;
  /**
   * True while the call waits for the user's answer to its approval prompt.
   * `call.status` may already say `running` then, because the host marks a
   * call as started before it asks. It turns false once the question is
   * answered, and `call.status` is what counts again.
   */
  waiting?: boolean;
}

/**
 * One tool call that waits for the user, as an approval renderer gets it.
 * The prompt must not take the focus when it appears, so that a key the user
 * was typing cannot answer it.
 */
export interface ApprovalProps {
  /**
   * The question. `args` is model output, and the host's `title`, `target`
   * and `description` may quote it: write all of them as text.
   */
  approval: Approval;
  /**
   * False for the first 400 milliseconds of the prompt, and once it is
   * answered. Disable the buttons while it is false: `decide` does nothing then.
   */
  armed: boolean;
  /**
   * Answer the question. `remember` allows the tool for the rest of the chat.
   * It is dropped when `approval.remember` is false, so offer that answer
   * only when `approval.remember` is not false.
   */
  decide(decision: "allow" | "deny", remember?: boolean): void;
}

/**
 * How the transcript draws each kind of part, and how the chat asks before a
 * tool call. Anything left out is drawn the default way. `tools` picks a
 * renderer by tool name, which is how an application shows its own card for
 * one of its tools.
 */
export interface PartRenderers {
  text?: ComponentType<PartProps<TextPart>>;
  thinking?: ComponentType<PartProps<ThinkingPart>>;
  /** Every tool call that has no renderer of its own in `tools`. */
  toolCall?: ComponentType<ToolProps>;
  tools?: Record<string, ComponentType<ToolProps>>;
  /** Every question before a tool call, in place of the default prompt. */
  approval?: ComponentType<ApprovalProps>;
}

/** The few sentences a renderer of generated interface shows, in the chat's language. */
export interface A2uiLabels {
  /** Shown in place of a surface that could not be drawn. */
  failed: string;
  /** Shown in place of media from an origin that is not allowed. */
  blocked(host: string): string;
  /** Asks whether to open a link the surface wants to open. */
  openLink(url: string): string;
  open: string;
  cancel: string;
}

export interface A2uiPartProps {
  /** The A2UI messages of one block of an answer. They are model output: untrusted. */
  messages: readonly unknown[];
  /** False while the surface must not start a run, because one is going or being sent. */
  interactive: boolean;
  /** The user pressed something. `message` is the A2UI `action` message for the host. */
  onAction(message: unknown): void;
  labels: A2uiLabels;
}

/**
 * Draws generated interface. `@pi-web-harness/a2ui/react` makes one. Without one, a
 * chat tells the host nothing about A2UI and answers stay text.
 */
export interface A2uiRenderer {
  /** Sent with every run, so that the host knows what this client can draw. */
  capabilities: A2uiCapabilities;
  Part: ComponentType<A2uiPartProps>;
}
