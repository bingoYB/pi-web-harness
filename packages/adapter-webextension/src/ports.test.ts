import type { Session } from "@pi-web/protocol";
import { afterEach, expect, it, vi } from "vitest";
import {
  type ExtensionHostOptions,
  hasEndpointPermission,
  startExtensionHost,
} from "./background.js";
import { connectExtensionClient, requestEndpointPermission } from "./client.js";
import { endpointPattern, PORT_NAME } from "./wire.js";

const hostRequest = vi.hoisted(() =>
  vi.fn(async (_command: unknown): Promise<unknown> => {
    throw new Error("unexpected command");
  }),
);
vi.mock("@pi-web/runtime-host", () => ({
  createRuntimeHost: () => ({
    subscribe: () => () => {},
    dispose: async () => {},
    request: hostRequest,
  }),
}));

class Signal<T> {
  listeners = new Set<(value: T) => void>();
  addListener = (fn: (value: T) => void) => this.listeners.add(fn);
  removeListener = (fn: (value: T) => void) => this.listeners.delete(fn);
  fire(value: T) {
    for (const listener of this.listeners) listener(value);
  }
}
function port(url: string) {
  return {
    name: PORT_NAME,
    sender: { id: "demo", url },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: new Signal<unknown>(),
    onDisconnect: new Signal<void>(),
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  hostRequest.mockClear();
});

it("admits extension pages and rejects content-script ports before attaching handlers", async () => {
  const onConnect = new Signal<ReturnType<typeof port>>();
  const root = "chrome-extension://demo/";
  vi.stubGlobal("chrome", {
    runtime: { id: "demo", getURL: () => root, onConnect },
  });
  const host = startExtensionHost({ store: {} } as ExtensionHostOptions);

  const external = port("https://example.org/index.html");
  onConnect.fire(external);
  expect(external.disconnect).toHaveBeenCalledOnce();
  expect(external.onMessage.listeners.size).toBe(0);

  const panel = port(`${root}panel.html`);
  onConnect.fire(panel);
  panel.onMessage.fire({
    type: "request",
    id: "c",
    command: { v: 2, type: "session.list" },
  });
  expect(panel.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ code: "INVALID_COMMAND", id: "c" }),
  );
  await host.dispose();
  expect(onConnect.listeners.size).toBe(0);
});

it("restores the newest subscribed snapshot after the worker connection drops", async () => {
  vi.useFakeTimers();
  const first = port("");
  const second = port("");
  const connect = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(second);
  vi.stubGlobal("chrome", { runtime: { connect } });
  const client = connectExtensionClient();
  const observed: number[] = [];
  const snapshot: Session = { id: "s", sequence: 0, run: null, messages: [] };
  const unsubscribe = client.sessions.subscribe("s", (e) =>
    observed.push(e.sequence),
  );
  const reply = (p: typeof first, sequence: number) => {
    const { id, command } = p.postMessage.mock.calls[0][0];
    expect(command).toEqual({ v: 1, type: "session.get", sessionId: "s" });
    p.onMessage.fire({ type: "result", id, value: { ...snapshot, sequence } });
  };
  reply(first, 0);
  await vi.advanceTimersByTimeAsync(0);
  first.onDisconnect.fire();
  await vi.advanceTimersByTimeAsync(100);
  reply(second, 4);
  await vi.advanceTimersByTimeAsync(0);
  expect(observed).toEqual([0, 4]);
  unsubscribe();
  client.disconnect();
  expect(second.disconnect).toHaveBeenCalledOnce();
});

it("cancels the tasks a page was waiting for when its port closes, and serves the worker directly", async () => {
  const onConnect = new Signal<ReturnType<typeof port>>();
  const root = "chrome-extension://demo/";
  vi.stubGlobal("chrome", {
    runtime: { id: "demo", getURL: () => root, onConnect },
  });
  const result = {
    id: "t2",
    name: "echo",
    output: "done",
    text: "done",
    requests: 1,
    truncated: false,
    tools: [],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
  };
  hostRequest.mockImplementation(async (command) => {
    const c = command as { type: string; id?: string };
    if (c.type === "task.cancel") return null;
    // The first invocation never settles, as a slow model call would.
    if (c.id === "t1") return new Promise(() => {});
    return { ...result, id: c.id };
  });
  const host = startExtensionHost({ store: {} } as ExtensionHostOptions);
  const run = (id: string) => ({ v: 1, type: "task.run", id, name: "echo" });

  const panel = port(`${root}panel.html`);
  onConnect.fire(panel);
  panel.onMessage.fire({ type: "request", id: "a", command: run("t1") });
  panel.onMessage.fire({ type: "request", id: "b", command: run("t2") });
  await vi.waitFor(() =>
    expect(panel.postMessage).toHaveBeenCalledWith({
      type: "result",
      id: "b",
      value: result,
    }),
  );
  panel.onDisconnect.fire();
  // Only the invocation that is still running is cancelled.
  const cancelled = hostRequest.mock.calls
    .map(([command]) => command as { type: string; id?: string })
    .filter((command) => command.type === "task.cancel");
  expect(cancelled).toEqual([{ v: 1, type: "task.cancel", id: "t1" }]);

  // Code in the worker uses the same SDK without a port.
  await expect(host.client.tasks.run("echo")).resolves.toMatchObject({
    output: "done",
  });
  await host.dispose();
  hostRequest.mockReset();
});

it("asks for host access to exactly the endpoint's host", async () => {
  expect(endpointPattern("https://api.example.com/v1")).toBe(
    "https://api.example.com/*",
  );
  // Chrome grants host access per host, so the port and the path are left out.
  expect(endpointPattern("http://localhost:11434/v1/")).toBe(
    "http://localhost/*",
  );
  expect(endpointPattern("http://[::1]:8080/v1")).toBe("http://[::1]/*");
  expect(() => endpointPattern("not a url")).toThrow();

  const request = vi.fn(async () => true);
  const contains = vi.fn(async () => false);
  vi.stubGlobal("chrome", { permissions: { request, contains } });
  expect(
    await requestEndpointPermission(
      "https://gateway.example.com:8443/openai/v1",
    ),
  ).toBe(true);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    origins: ["https://gateway.example.com/*"],
  });
  expect(
    await hasEndpointPermission(
      "https://gateway.example.com:8443/openai/v1/chat/completions",
    ),
  ).toBe(false);
  expect(contains).toHaveBeenCalledExactlyOnceWith({
    origins: ["https://gateway.example.com/*"],
  });
});
