import type { Message, RunStatus } from "@pi-web-harness/protocol";
import type { ComponentType } from "react";

/** What the chat is doing, as an application can read it. */
export interface ChatState {
  /** The session on screen. Null in a new conversation, until its first message. */
  sessionId: string | null;
  /** The status of the session's latest run, or `"idle"` when it has none. */
  status: RunStatus | "idle";
  /** True while a tool call waits for the user's answer to its approval prompt. */
  waiting: boolean;
}

/** What a slot in the header or the empty conversation is given. */
export interface SlotProps extends ChatState {
  /** Send a message as the user, in the session on screen. Resolves to whether the host accepted it. */
  send(text: string): Promise<boolean>;
}

/** What the slot below an answer is given. */
export interface AnswerSlotProps {
  /**
   * The answer: the last assistant message of a run that has ended. It is
   * model output: write its text as text.
   */
  message: Message;
  /**
   * The messages since the answer before this one, this one included: the
   * user's input, the tool calls with their results, and the answer. The
   * results are where an application finds what its tools returned. They are
   * tool output and may quote a web page: untrusted.
   */
  turn: readonly Message[];
  /** True for the newest answer of the session. */
  latest: boolean;
  send(text: string): Promise<boolean>;
}

/**
 * Places in the chat for the application's own content. Each one is drawn
 * inside the chat's shadow root, so the page's style sheets do not reach it:
 * give its elements a `part` name and style them with `::part()` from the
 * page, or give the chat the application's style sheets in `styles`. Anything
 * left out is drawn the default way, or not at all.
 */
export interface ChatSlots {
  /**
   * An empty conversation, in place of the note that invites a first message.
   * The `suggestions` follow it.
   */
  emptyState?: ComponentType<SlotProps>;
  /** Below each answer once its run has ended, for example the sources it used. */
  afterAnswer?: ComponentType<AnswerSlotProps>;
  /** The header, before the chat's own buttons. Not shown on the settings page. */
  headerActions?: ComponentType<SlotProps>;
}

/** A button in an empty conversation. */
export interface ChatSuggestion {
  /** What the button says. */
  label: string;
  /** What it sends as the user's message. Default: the label. */
  text?: string;
  /**
   * Called in place of sending, for a suggestion that does something else,
   * such as open the application's settings.
   */
  onSelect?: () => void;
}

/** An answer as the transcript keeps it: the slot's props without `send`. */
export type Answer = Omit<AnswerSlotProps, "send">;

/**
 * The answers among `messages`: the last assistant message of each run that
 * has ended, with the messages since the answer before it. Messages without a
 * run id are grouped by the user's messages. `running` is the run that is
 * still going, which has no answer yet. An answer that is the same as one in
 * `before` is that one, so that what is drawn below it is not drawn again.
 */
export function answersOf(
  messages: readonly Message[],
  running: string | undefined,
  before?: ReadonlyMap<string, Answer>,
) {
  const last = new Map<string, number>();
  let turn = 0;
  let key = "";
  messages.forEach((message, i) => {
    if (message.role === "user") turn++;
    else if (message.role === "assistant") {
      key = message.runId ?? `#${turn}`;
      last.set(key, i);
    }
  });
  if (running) {
    last.delete(running);
    // A host that names no run: the message being written is the last one.
    if (key.startsWith("#")) last.delete(key);
  }
  const ends = [...last.values()].sort((a, b) => a - b);
  const answers = new Map<string, Answer>();
  ends.forEach((end, i) => {
    const message = messages[end];
    const start = i ? ends[i - 1] + 1 : 0;
    const latest = i === ends.length - 1;
    const old = before?.get(message.id);
    answers.set(
      message.id,
      old?.latest === latest &&
        old.turn.length === end + 1 - start &&
        old.turn.every((each, j) => each === messages[start + j])
        ? old
        : { message, turn: messages.slice(start, end + 1), latest },
    );
  });
  return answers;
}
