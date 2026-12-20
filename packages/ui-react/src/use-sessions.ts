import type { HarnessClient } from "@pi-web-harness/client";
import type { HarnessEvent, SessionSummary } from "@pi-web-harness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf } from "./use-session.js";

const newestFirst = (a: SessionSummary, b: SessionSummary) =>
  b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/**
 * A list of sessions after one event. Returns the same array when the event
 * changes nothing in it, and `null` when it concerns a session the list does
 * not have, which a caller answers by loading the list again.
 */
export function applyToSessions(
  sessions: SessionSummary[],
  event: HarnessEvent,
): SessionSummary[] | null {
  if (!("sessionId" in event)) return sessions;
  const at = sessions.findIndex((s) => s.id === event.sessionId);
  if (event.kind === "session.deleted")
    return at < 0 ? sessions : sessions.filter((_, i) => i !== at);
  if (at < 0) return null;
  const current = sessions[at];
  // An event that the list already includes, for example after a reload.
  if (event.sequence <= current.sequence) return sessions;
  let next: SessionSummary = { ...current, sequence: event.sequence };
  switch (event.kind) {
    case "snapshot": {
      const { messages, ...state } = event.snapshot;
      next = { ...state, messageCount: messages.length };
      break;
    }
    case "session.updated": {
      const { model: _model, ...rest } = next;
      next = {
        ...rest,
        title: event.title,
        updatedAt: event.updatedAt,
        ...(event.model ? { model: event.model } : {}),
      };
      break;
    }
    case "run.updated":
      next.run = event.run;
      break;
    case "message.added":
      next.messageCount = current.messageCount + 1;
      break;
  }
  const list = sessions.slice();
  list[at] = next;
  return next.updatedAt === current.updatedAt ? list : list.sort(newestFirst);
}

/**
 * The sessions of a host, newest first, kept current from the host's events:
 * a title that changes, a run that starts or ends, a session that another tab
 * deletes. Pages load on request.
 */
export function useSessions(client: HarnessClient, pageSize = 30) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [error, setError] = useState("");
  const [hasMore, setHasMore] = useState(false);
  // The list as of the last event, which may be ahead of what React has rendered.
  const list = useRef<SessionSummary[]>([]);
  const cursor = useRef<string | undefined>(undefined);
  // Counts loads, so that an answer which arrives after a newer one is dropped.
  const generation = useRef(0);

  const show = useCallback((next: SessionSummary[]) => {
    list.current = next;
    setSessions(next);
  }, []);

  const reload = useCallback(async () => {
    const mine = ++generation.current;
    try {
      // At least as many as are on screen, so that a reload does not shorten the list.
      const limit = Math.max(pageSize, list.current.length);
      const page = await client.sessions.list({ limit });
      if (mine !== generation.current) return;
      cursor.current = page.nextCursor;
      setHasMore(page.nextCursor !== undefined);
      show(page.sessions);
      setStatus("ready");
      setError("");
    } catch (reason) {
      if (mine !== generation.current) return;
      setStatus("error");
      setError(messageOf(reason));
    }
  }, [client, pageSize, show]);

  const loadMore = useCallback(async () => {
    if (cursor.current === undefined) return;
    const mine = generation.current;
    try {
      const page = await client.sessions.list({
        limit: pageSize,
        cursor: cursor.current,
      });
      if (mine !== generation.current) return;
      cursor.current = page.nextCursor;
      setHasMore(page.nextCursor !== undefined);
      const ids = new Set(list.current.map((s) => s.id));
      show([...list.current, ...page.sessions.filter((s) => !ids.has(s.id))]);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }, [client, pageSize, show]);

  useEffect(() => {
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    void reload();
    const off = client.subscribe((event) => {
      const next = applyToSessions(list.current, event);
      if (next) {
        if (next !== list.current) show(next);
        return;
      }
      // A session the list has not seen: one that was just given its first
      // input. Its events arrive together, so one reload answers all of them.
      scheduled ??= setTimeout(() => {
        scheduled = undefined;
        void reload();
      }, 50);
    });
    return () => {
      generation.current++;
      clearTimeout(scheduled);
      off();
    };
  }, [client, reload, show]);

  return { sessions, status, error, hasMore, loadMore, reload };
}
