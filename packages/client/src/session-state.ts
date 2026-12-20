import type { Message, Session, SessionEvent } from "@pi-web-harness/protocol";

/**
 * The session after one event. The result shares what did not change with
 * `session`, and neither is modified, so it suits a UI that compares by
 * identity. The caller checks that the event is the next one in sequence.
 *
 * Returns `null` when the event does not fit the session, for example a delta
 * for a message it does not have. The caller should then load a snapshot.
 */
export function applyEvent(
  session: Session,
  event: SessionEvent,
): Session | null {
  const next = { ...session, sequence: event.sequence };
  const replace = (
    id: string,
    change: (message: Message) => Message | null,
  ) => {
    // Changes are to recent messages, so search from the end.
    for (let at = session.messages.length - 1; at >= 0; at--) {
      if (session.messages[at].id !== id) continue;
      const changed = change(session.messages[at]);
      if (!changed) return null;
      next.messages = session.messages.slice();
      next.messages[at] = changed;
      return next;
    }
    return null;
  };
  switch (event.kind) {
    case "snapshot":
      return event.snapshot;
    case "message.added":
      next.messages = [...session.messages, event.message];
      return next;
    case "message.updated":
      return replace(event.message.id, () => event.message);
    case "message.delta":
      return replace(event.messageId, (message) => {
        const part = message.parts[event.part];
        if (!part)
          return event.part === message.parts.length
            ? {
                ...message,
                parts: [
                  ...message.parts,
                  { type: event.type, text: event.text },
                ],
              }
            : null;
        if (part.type !== event.type) return null;
        const parts = message.parts.slice();
        parts[event.part] = { ...part, text: part.text + event.text };
        return { ...message, parts };
      });
    case "run.updated":
      next.run = event.run;
      return next;
    case "session.updated":
      next.title = event.title;
      next.updatedAt = event.updatedAt;
      if (event.model) next.model = event.model;
      else delete next.model;
      return next;
    case "session.deleted":
      return next;
  }
}
