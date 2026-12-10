import type { HarnessClient } from "@pi-web/client";
import type { Session } from "@pi-web/protocol";
import { useEffect, useState } from "react";

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Subscribe a component to the latest snapshot of one session. */
export function useSession(client: HarnessClient, id: string | null) {
  const [snapshot, setSnapshot] = useState<Session | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setSnapshot(null);
    setError("");
    if (!id) return;
    return client.sessions.subscribe(
      id,
      (event) => setSnapshot(event.snapshot),
      (reason) => {
        setError(messageOf(reason));
      },
    );
  }, [client, id]);
  return { session: snapshot?.id === id ? snapshot : null, error };
}
