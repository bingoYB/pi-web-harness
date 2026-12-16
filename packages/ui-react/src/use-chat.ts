import type { HarnessClient } from "@pi-web/client";
import type {
  A2uiCapabilities,
  Approval,
  HostInfo,
  ImageInput,
  ModelRef,
  RunInput,
  ThinkingLevel,
} from "@pi-web/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf, useSession } from "./use-session.js";

/**
 * One conversation: the session, whether a run is going, and how to send to
 * it and stop it. With no session id the first message creates a session and
 * reports its id through `onSession`. `a2ui` is what this client can draw of
 * generated interface: it goes with every run, and without it answers are text.
 * With `steering`, which a host offers as the capability of that name, input
 * can be sent while a run is going: the run takes it.
 */
export function useChat(
  client: HarnessClient,
  sessionId: string | null,
  onSession?: (sessionId: string) => void,
  a2ui?: A2uiCapabilities,
  { steering = false }: { steering?: boolean } = {},
) {
  const { session, deleted, error: loadError } = useSession(client, sessionId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const run = session?.run;
  const running = run?.status === "running";
  // An error belongs to the session it happened in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sessionId` is the trigger
  useEffect(() => setError(""), [sessionId]);

  const NO_APPROVALS: readonly Approval[] = [];

  /**
   * Start a run, or add to the one that is going. Resolves to whether the host
   * accepted it. Without `thinkingLevel` the host's default applies.
   */
  const send = useCallback(
    async (
      input: RunInput,
      model?: ModelRef,
      images?: readonly ImageInput[],
      thinkingLevel?: ThinkingLevel,
    ) => {
      const text = typeof input === "string" ? input.trim() : input;
      // One at a time: a second press while the first is on its way starts nothing.
      if (!text || busy.current) return false;
      busy.current = true;
      setPending(true);
      setError("");
      try {
        let id = sessionId;
        if (!id) {
          id = (await client.sessions.create()).id;
          onSession?.(id);
        }
        await client.runs.start({
          sessionId: id,
          input: text,
          model,
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(a2ui ? { a2ui } : {}),
          ...(images?.length
            ? {
                images: images.map(({ mediaType, data, name }) => ({
                  mediaType,
                  data,
                  ...(name ? { name } : {}),
                })),
              }
            : {}),
        });
        return true;
      } catch (reason) {
        setError(messageOf(reason));
        return false;
      } finally {
        busy.current = false;
        setPending(false);
      }
    },
    [client, sessionId, onSession, a2ui],
  );

  /**
   * Go on after an interrupted run. `decisions` says, for each tool call
   * whose outcome is unknown, whether to run it again or to treat it as failed.
   */
  const resume = useCallback(
    async (
      decisions: Record<string, "retry" | "fail">,
      model?: ModelRef,
      thinkingLevel?: ThinkingLevel,
    ) => {
      if (!sessionId || busy.current) return false;
      busy.current = true;
      setPending(true);
      setError("");
      try {
        await client.runs.resume({
          sessionId,
          decisions,
          model,
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(a2ui ? { a2ui } : {}),
        });
        return true;
      } catch (reason) {
        setError(messageOf(reason));
        return false;
      } finally {
        busy.current = false;
        setPending(false);
      }
    },
    [client, sessionId, a2ui],
  );

  /** Answer a tool call that waits for the user. */
  const decide = useCallback(
    (approvalId: string, decision: "allow" | "deny", remember = false) => {
      client.approvals
        .resolve(approvalId, decision, remember ? { remember: "session" } : {})
        .catch((reason) => setError(messageOf(reason)));
    },
    [client],
  );

  const cancel = useCallback(() => {
    if (run?.status !== "running") return;
    client.runs.cancel(run.id).catch((reason) => setError(messageOf(reason)));
  }, [client, run?.id, run?.status]);

  return {
    session,
    /** True once the session was removed, here or anywhere else. */
    deleted,
    run,
    status: run?.status ?? ("idle" as const),
    running,
    /** A message is on its way to the host. */
    pending,
    /** False while the session is loading or sending, and while it runs unless the run takes input. */
    canSend: !pending && (!running || steering) && (!sessionId || !!session),
    error: error || loadError,
    /** Tool calls of the active run that wait for the user's answer. */
    approvals: run?.approvals ?? NO_APPROVALS,
    send,
    resume,
    decide,
    cancel,
  };
}

/** What the host supports. Null until it answered. */
export function useHostInfo(client: HarnessClient) {
  const [info, setInfo] = useState<HostInfo | null>(null);
  useEffect(() => {
    let active = true;
    setInfo(null);
    client
      .hello()
      .then((answer) => {
        if (active) setInfo(answer);
      })
      // A host that cannot say is treated as one without optional features.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  return info;
}
