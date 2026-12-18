import { describe, expect, it, vi } from "vitest";
import {
  type ClientTransport,
  type Command,
  connectWire,
  HarnessError,
  type HarnessEvent,
  PROTOCOL_VERSION,
  serveWire,
  type WireMessage,
} from "./index.js";

const v = PROTOCOL_VERSION;
const changed: HarnessEvent = { kind: "providers.changed" };

/** A host that answers by command type, and can push events. */
function fakeHost(answer: (command: Command) => unknown) {
  const listeners = new Set<(event: HarnessEvent) => void>();
  const host: ClientTransport = {
    request: vi.fn(async (command: Command) => answer(command)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const push = (event: HarnessEvent) => {
    for (const listener of listeners) listener(event);
  };
  return { host, push, listeners };
}

/** Both ends of a wire, over a channel that clones like `postMessage` and delivers later. */
function link(host: ClientTransport) {
  const toHost: WireMessage[] = [];
  const toClient: WireMessage[] = [];
  const server = serveWire(host, (message) => {
    toClient.push(message);
    queueMicrotask(() => client.receive(structuredClone(message)));
  });
  const client = connectWire((message) => {
    toHost.push(message);
    queueMicrotask(() => server.receive(structuredClone(message)));
  });
  return { server, client, toHost, toClient };
}

describe("the wire", () => {
  it("carries a request and its answer in the message shapes of protocol 2", async () => {
    const { host } = fakeHost((command) =>
      command.type === "hello" ? { protocol: [v], capabilities: [] } : null,
    );
    const { client, toHost, toClient } = link(host);
    expect(await client.request({ v, type: "hello" })).toEqual({
      protocol: [v],
      capabilities: [],
    });
    expect(toHost).toEqual([
      {
        type: "request",
        id: expect.any(String),
        command: { v, type: "hello" },
      },
    ]);
    expect(toClient).toEqual([
      {
        type: "result",
        id: toHost[0].type === "request" ? toHost[0].id : "",
        value: { protocol: [v], capabilities: [] },
      },
    ]);
  });

  it("keeps the code of a failure, and says HOST_ERROR for an error without one", async () => {
    const failures: unknown[] = [
      new HarnessError("FORBIDDEN", "Not for you"),
      new Error("Broke"),
      "a string",
    ];
    const { host } = fakeHost(() => {
      throw failures.shift();
    });
    const { client, toClient } = link(host);
    const sent = (): Command => ({ v, type: "session.list" });
    await expect(client.request(sent())).rejects.toMatchObject({
      name: "HarnessError",
      code: "FORBIDDEN",
      message: "Not for you",
    });
    await expect(client.request(sent())).rejects.toMatchObject({
      code: "HOST_ERROR",
      message: "Broke",
    });
    await expect(client.request(sent())).rejects.toMatchObject({
      code: "HOST_ERROR",
      message: "Host request failed",
    });
    expect(toClient.map((message) => message.type)).toEqual([
      "failure",
      "failure",
      "failure",
    ]);
  });

  it("answers a transport that throws before it returns a promise", async () => {
    const host: ClientTransport = {
      request() {
        throw new HarnessError("INVALID_COMMAND", "Invalid protocol command");
      },
      subscribe: () => () => undefined,
    };
    const { client } = link(host);
    await expect(client.request({ v, type: "hello" })).rejects.toMatchObject({
      code: "INVALID_COMMAND",
    });
  });

  it("forwards valid events and drops the rest", async () => {
    const { host, push } = fakeHost(() => null);
    const { client } = link(host);
    const heard: HarnessEvent[] = [];
    client.subscribe((event) => heard.push(event));
    push(changed);
    push({ kind: "made-up" } as unknown as HarnessEvent);
    await new Promise((resolve) => setTimeout(resolve));
    expect(heard).toEqual([changed]);
  });

  it("ignores what is not its own on either end", async () => {
    const { host } = fakeHost(() => "answer");
    const posted: WireMessage[] = [];
    const server = serveWire(host, (message) => posted.push(message));
    for (const message of [
      null,
      "request",
      { type: "bye" },
      { type: "request", command: { v, type: "hello" } },
      { type: "request", id: 7, command: { v, type: "hello" } },
    ])
      server.receive(message);
    await new Promise((resolve) => setTimeout(resolve));
    expect(posted).toEqual([]);
    expect(host.request).not.toHaveBeenCalled();

    const client = connectWire(() => undefined);
    const answer = client.request({ v, type: "hello" });
    for (const message of [
      null,
      { type: "result", id: "999", value: 1 },
      { type: "alive", id: "1" },
      { type: "event" },
    ])
      client.receive(message);
    client.receive({ type: "result", id: "1", value: "the answer" });
    await expect(answer).resolves.toBe("the answer");
  });

  it("drops answers and events once the server is closed", async () => {
    let finish = (_value: unknown) => {};
    const { host, push, listeners } = fakeHost(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const posted: WireMessage[] = [];
    const server = serveWire(host, (message) => posted.push(message));
    server.receive({ type: "request", id: "a", command: { v, type: "hello" } });
    server.close();
    server.close();
    finish("late");
    push(changed);
    await new Promise((resolve) => setTimeout(resolve));
    expect(posted).toEqual([]);
    expect(listeners.size).toBe(0);
    server.receive({ type: "request", id: "b", command: { v, type: "hello" } });
    expect(host.request).toHaveBeenCalledTimes(1);
  });

  it("rejects what is pending with DISCONNECTED when the channel is lost, and goes on after", async () => {
    const posted: WireMessage[] = [];
    const client = connectWire((message) => posted.push(message));
    const lost = client.request({ v, type: "session.list" });
    client.disconnected("The worker stopped");
    await expect(lost).rejects.toMatchObject({
      code: "DISCONNECTED",
      message: "The worker stopped",
    });
    // A late answer to a request that was rejected changes nothing.
    client.receive({ type: "result", id: "1", value: [] });
    const again = client.request({ v, type: "session.list" });
    expect(posted).toHaveLength(2);
    client.receive({ type: "result", id: "2", value: [] });
    await expect(again).resolves.toEqual([]);
  });

  it("rejects a request that the channel could not post", async () => {
    const failure = new Error("Port closed");
    const client = connectWire(() => {
      throw failure;
    });
    await expect(client.request({ v, type: "hello" })).rejects.toBe(failure);
    // Nothing waits for an answer that cannot come.
    client.disconnected();
  });
});
