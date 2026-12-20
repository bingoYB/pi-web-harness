import type { Message, Session, SessionEvent } from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createClient } from "./client.js";
import { applyEvent } from "./session-state.js";

const message = (id: string, text: string): Message => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
  createdAt: 1,
});
const base: Session = {
  id: "s",
  title: "",
  createdAt: 1,
  updatedAt: 1,
  sequence: 4,
  run: null,
  messages: [message("a", "One"), message("b", "Two")],
};
const at = <E extends object>(sequence: number, event: E) =>
  ({ sessionId: "s", sequence, ...event }) as E & {
    sessionId: string;
    sequence: number;
  };

describe("applyEvent", () => {
  it("appends text to a part, starts a new part, and shares what did not change", () => {
    const grown = applyEvent(
      base,
      at(5, {
        kind: "message.delta" as const,
        messageId: "b",
        part: 0,
        type: "text" as const,
        text: " and three",
      }),
    );
    expect(grown?.messages[1].parts).toEqual([
      { type: "text", text: "Two and three" },
    ]);
    expect(grown?.sequence).toBe(5);
    // A list keyed by message re-renders only the message that changed.
    expect(grown?.messages[0]).toBe(base.messages[0]);
    expect(base.messages[1].parts).toEqual([{ type: "text", text: "Two" }]);

    const thought = applyEvent(
      base,
      at(5, {
        kind: "message.delta" as const,
        messageId: "b",
        part: 1,
        type: "thinking" as const,
        text: "Hm",
      }),
    );
    expect(thought?.messages[1].parts).toEqual([
      { type: "text", text: "Two" },
      { type: "thinking", text: "Hm" },
    ]);
  });

  it("refuses an event that does not fit, so that the caller loads a snapshot", () => {
    const delta = {
      kind: "message.delta" as const,
      messageId: "b",
      part: 0,
      type: "text" as const,
      text: "x",
    };
    // A message the session does not have, a part beyond the next one, a part of another type.
    expect(applyEvent(base, at(5, { ...delta, messageId: "zz" }))).toBeNull();
    expect(applyEvent(base, at(5, { ...delta, part: 2 }))).toBeNull();
    expect(applyEvent(base, at(5, { ...delta, type: "thinking" }))).toBeNull();
    expect(
      applyEvent(
        base,
        at(5, { kind: "message.updated" as const, message: message("zz", "") }),
      ),
    ).toBeNull();
  });

  it("applies every other kind of event", () => {
    const added = applyEvent(
      base,
      at(5, { kind: "message.added" as const, message: message("c", "") }),
    );
    expect(added?.messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
    const replaced = applyEvent(
      base,
      at(5, { kind: "message.updated" as const, message: message("a", "New") }),
    );
    expect(replaced?.messages[0].parts).toEqual([
      { type: "text", text: "New" },
    ]);
    const run = { id: "r", status: "running" as const, startedAt: 2 };
    expect(
      applyEvent(base, at(5, { kind: "run.updated" as const, run }))?.run,
    ).toEqual(run);
    const model = { providerId: "p", modelId: "m" };
    const renamed = applyEvent(
      { ...base, model },
      at(5, { kind: "session.updated" as const, title: "T", updatedAt: 9 }),
    );
    expect(renamed).toMatchObject({ title: "T", updatedAt: 9, sequence: 5 });
    // The event says what the session's model is now. None means none.
    expect(renamed && "model" in renamed).toBe(false);
    const snapshot = { ...base, sequence: 40, title: "Fresh" };
    expect(
      applyEvent(base, at(40, { kind: "snapshot" as const, snapshot })),
    ).toBe(snapshot);
  });
});

describe("sessions.subscribe", () => {
  /** A transport whose events and snapshots the test hands out by hand. */
  function manual(snapshots: Session[]) {
    const listeners = new Set<(event: SessionEvent) => void>();
    let asked = 0;
    return {
      transport: {
        async request() {
          asked++;
          return structuredClone(snapshots.shift() ?? snapshots[0]);
        },
        subscribe(listener: (event: SessionEvent) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      send(event: SessionEvent) {
        for (const listener of listeners) listener(event);
      },
      asked: () => asked,
    };
  }
  const delta = (sequence: number, text: string) =>
    at(sequence, {
      kind: "message.delta" as const,
      messageId: "b",
      part: 0,
      type: "text" as const,
      text,
    });
  const textOf = (session: Session | undefined) =>
    session?.messages[1].parts[0];

  it("holds events that arrive before the snapshot, drops old ones and applies the rest in order", async () => {
    const { transport, send, asked } = manual([base]);
    const seen: number[] = [];
    let latest: Session | undefined;
    const off = createClient(transport).sessions.subscribe("s", (update) => {
      seen.push(update.event.sequence);
      latest = update.session;
    });
    // Before the snapshot is back: one it already contains, and two out of order.
    send(delta(4, "old"));
    send(delta(6, "!"));
    send(delta(5, " and three"));
    await expect.poll(() => seen).toEqual([4, 5, 6]);
    expect(textOf(latest)).toEqual({ type: "text", text: "Two and three!" });
    expect(asked()).toBe(1);
    off();
    send(delta(7, "ignored"));
    expect(seen).toEqual([4, 5, 6]);
  });

  it("loads a snapshot when events are missing, and again until the gap is closed", async () => {
    // The second answer is from a host that has not stored the run's progress yet.
    const later = {
      ...base,
      sequence: 9,
      messages: [base.messages[0], message("b", "Two, three, four")],
    };
    const { transport, send, asked } = manual([base, base, later]);
    const seen: [string, number][] = [];
    let latest: Session | undefined;
    const off = createClient(transport).sessions.subscribe("s", (update) => {
      seen.push([update.event.kind, update.event.sequence]);
      latest = update.session;
    });
    await expect.poll(() => seen).toEqual([["snapshot", 4]]);
    // Events 5 to 9 never arrive.
    send(delta(10, "!"));
    await expect
      .poll(() => seen, { timeout: 3000 })
      .toEqual([
        ["snapshot", 4],
        ["snapshot", 9],
        ["message.delta", 10],
      ]);
    expect(textOf(latest)).toEqual({ type: "text", text: "Two, three, four!" });
    // The stale answer was not shown, and the client asked again by itself.
    expect(asked()).toBe(3);
    off();
  });
});
