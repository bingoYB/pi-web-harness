import type {
  Session,
  SessionEvent,
  SessionSummary,
} from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { applyToSessions } from "./use-sessions.js";

const summary = (id: string, updatedAt: number): SessionSummary => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt,
  sequence: 5,
  run: null,
  messageCount: 2,
});
const list = () => [summary("b", 20), summary("a", 10)];
const run = {
  id: "r1",
  status: "running" as const,
  startedAt: 30,
};

describe("a session list after an event", () => {
  it("shows a run that starts and moves the session to the top", () => {
    const events: SessionEvent[] = [
      {
        sessionId: "a",
        sequence: 6,
        kind: "session.updated",
        title: "a",
        updatedAt: 30,
      },
      {
        sessionId: "a",
        sequence: 7,
        kind: "message.added",
        message: { id: "m", role: "user", parts: [], createdAt: 30 },
      },
      { sessionId: "a", sequence: 8, kind: "run.updated", run },
    ];
    let sessions: SessionSummary[] | null = list();
    for (const event of events)
      sessions = applyToSessions(sessions ?? [], event);
    expect(sessions?.map((s) => s.id)).toEqual(["a", "b"]);
    expect(sessions?.[0]).toMatchObject({
      updatedAt: 30,
      sequence: 8,
      messageCount: 3,
      run: { status: "running" },
    });
  });

  it("takes a new title and keeps the order when the time did not change", () => {
    const sessions = applyToSessions(list(), {
      sessionId: "a",
      sequence: 6,
      kind: "session.updated",
      title: "Renamed",
      updatedAt: 10,
    });
    expect(sessions?.map((s) => s.title)).toEqual(["b", "Renamed"]);
  });

  it("removes a deleted session and ignores one it never had", () => {
    const deleted: SessionEvent = {
      sessionId: "a",
      sequence: 6,
      kind: "session.deleted",
    };
    expect(applyToSessions(list(), deleted)?.map((s) => s.id)).toEqual(["b"]);
    const before = list();
    expect(applyToSessions(before, { ...deleted, sessionId: "x" })).toBe(
      before,
    );
  });

  it("asks for a reload when the session is not in the list", () => {
    expect(
      applyToSessions(list(), {
        sessionId: "new",
        sequence: 1,
        kind: "run.updated",
        run,
      }),
    ).toBeNull();
  });

  it("leaves the list as it is for an event it already includes", () => {
    const before = list();
    expect(
      applyToSessions(before, {
        sessionId: "a",
        sequence: 5,
        kind: "run.updated",
        run,
      }),
    ).toBe(before);
    // Deltas change nothing a list shows, but move the sequence on.
    const after = applyToSessions(before, {
      sessionId: "a",
      sequence: 6,
      kind: "message.delta",
      messageId: "m",
      part: 0,
      type: "text",
      text: "x",
    });
    expect(after?.[1]).toMatchObject({ sequence: 6, messageCount: 2 });
  });

  it("replaces a session with the snapshot a reconnect sends", () => {
    const snapshot: Session = {
      id: "a",
      title: "From snapshot",
      createdAt: 1,
      updatedAt: 40,
      sequence: 9,
      run: null,
      messages: [
        { id: "m1", role: "user", parts: [], createdAt: 1 },
        { id: "m2", role: "assistant", parts: [], createdAt: 2 },
        { id: "m3", role: "user", parts: [], createdAt: 3 },
      ],
    };
    const sessions = applyToSessions(list(), {
      sessionId: "a",
      sequence: 9,
      kind: "snapshot",
      snapshot,
    });
    expect(sessions?.[0]).toMatchObject({
      id: "a",
      title: "From snapshot",
      messageCount: 3,
    });
    expect(sessions?.[0]).not.toHaveProperty("messages");
  });

  it("does not react to events that concern no session", () => {
    const before = list();
    expect(applyToSessions(before, { kind: "providers.changed" })).toBe(before);
    expect(
      applyToSessions(before, { taskId: "t", kind: "task.delta", text: "x" }),
    ).toBe(before);
  });
});
