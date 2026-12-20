import type { HarnessClient } from "@pi-web-harness/client";
import type { Session } from "@pi-web-harness/protocol";
import { useEffect, useState } from "react";

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Follow one session. `session` is its latest state and keeps the identity of
 * every message that did not change, so a list keyed by message id re-renders
 * only what did. `deleted` turns true when the session is removed.
 */
export function useSession(client: HarnessClient, id: string | null) {
  const [state, setState] = useState<{
    session: Session;
    deleted: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setState(null);
    setError("");
    if (!id) return;
    return client.sessions.subscribe(
      id,
      ({ session, event }) =>
        setState({ session, deleted: event.kind === "session.deleted" }),
      (reason) => {
        setError(messageOf(reason));
      },
    );
  }, [client, id]);
  const current = state?.session.id === id ? state : null;
  return {
    session: current?.session ?? null,
    deleted: current?.deleted ?? false,
    error,
  };
}
