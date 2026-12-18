import {
  type Command,
  connectWire,
  type Session,
  type WireMessage,
} from "@pi-web/protocol";
import { describe, expect, it } from "vitest";
import { createClient } from "./index.js";

const session = (sequence: number): Session => ({
  id: "s",
  title: "",
  createdAt: 1,
  updatedAt: 1,
  sequence,
  run: null,
  messages: [],
});

/**
 * A wire to a host that answers each command with what `answer` returns,
 * a moment later, and records every command it was sent.
 */
function host(answer: (command: Command) => unknown) {
  const sent: Command[] = [];
  /** Requests that wait for an answer, for a test that answers them itself. */
  const held: { id: string; command: Command }[] = [];
  let hold = false;
  const wire = connectWire((message: WireMessage) => {
    if (message.type !== "request") return;
    sent.push(message.command);
    if (hold) {
      held.push(message);
      return;
    }
    const { id, command } = message;
    queueMicrotask(() => {
      try {
        wire.receive({ type: "result", id, value: answer(command) });
      } catch (error) {
        wire.receive({
          type: "failure",
          id,
          code: "SESSION_NOT_FOUND",
          message: String(error),
        });
      }
    });
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return {
    wire,
    sent,
    held,
    settle,
    holding(on: boolean) {
      hold = on;
    },
    types: () => sent.map((command) => command.type),
  };
}

describe("a client whose transport reconnects", () => {
  it("loads a followed session again, and keeps the newer state", async () => {
    let sequence = 0;
    const { wire, settle, types } = host(() => session(sequence));
    const client = createClient(wire);
    const observed: number[] = [];
    const errors: unknown[] = [];
    const unsubscribe = client.sessions.subscribe(
      "s",
      (update) => observed.push(update.session.sequence),
      (error) => errors.push(error),
    );
    await settle();
    expect(observed).toEqual([0]);

    // The host started anew and went on without this client.
    sequence = 4;
    wire.reconnected();
    await settle();
    expect(observed).toEqual([0, 4]);
    // A snapshot older than what the client has changes nothing.
    sequence = 2;
    wire.reconnected();
    await settle();
    expect(observed).toEqual([0, 4]);

    unsubscribe();
    wire.reconnected();
    await settle();
    expect(types()).toEqual(["session.get", "session.get", "session.get"]);
    expect(errors).toEqual([]);
  });

  it("announces its tools again until they are stopped", async () => {
    const { wire, sent, settle } = host(() => null);
    const client = createClient(wire);
    const stop = client.tools.provide([
      {
        name: "read_selection",
        description: "Read the selected text",
        parameters: { type: "object", properties: {} },
        execute: () => "hello",
      },
    ]);
    await stop.ready;
    wire.reconnected();
    await settle();
    expect(sent).toEqual([
      expect.objectContaining({
        type: "tools.provide",
        tools: [expect.anything()],
      }),
      expect.objectContaining({
        type: "tools.provide",
        tools: [expect.anything()],
      }),
    ]);
    expect(
      new Set(
        sent.map((command) => "providerId" in command && command.providerId),
      ),
    ).toEqual(new Set([stop.providerId]));

    stop();
    wire.reconnected();
    await settle();
    expect(
      sent.map(
        (command) => command.type === "tools.provide" && command.tools.length,
      ),
    ).toEqual([1, 1, 0]);
  });

  it("never sends a command again: one in flight at the loss rejects with DISCONNECTED", async () => {
    const { wire, sent, settle, holding, types } = host(() => session(0));
    const client = createClient(wire);
    client.sessions.subscribe("s", () => undefined);
    await settle();
    holding(true);
    const start = client.runs.start({ sessionId: "s", input: "Send the mail" });
    await settle();
    wire.disconnected("The background stopped");
    await expect(start).rejects.toMatchObject({ code: "DISCONNECTED" });

    holding(false);
    wire.reconnected();
    await settle();
    expect(types()).toEqual(["session.get", "run.start", "session.get"]);
    expect(sent.filter((command) => command.type === "run.start")).toHaveLength(
      1,
    );
  });

  it("does not report a reload that failed, which the next reconnect repeats", async () => {
    let gone = false;
    const { wire, settle } = host(() => {
      if (gone) throw new Error("Unknown session");
      return session(0);
    });
    const client = createClient(wire);
    const errors: unknown[] = [];
    client.sessions.subscribe(
      "s",
      () => undefined,
      (error) => errors.push(error),
    );
    await settle();
    gone = true;
    wire.reconnected();
    await settle();
    expect(errors).toEqual([]);
  });
});
