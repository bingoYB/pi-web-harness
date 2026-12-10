import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "@pi-web/protocol";
import { connectExtensionClient } from "./client.js";
import { startExtensionHost, type ExtensionHostOptions } from "./background.js";
import { PORT_NAME } from "./wire.js";

vi.mock("@pi-web/runtime-host", () => ({
  createRuntimeHost: () => ({
    subscribe: () => () => {},
    dispose: async () => {},
    request: async () => { throw new Error("unexpected command"); },
  }),
}));

class Signal<T> {
  listeners = new Set<(value: T) => void>();
  addListener = (fn: (value: T) => void) => this.listeners.add(fn);
  removeListener = (fn: (value: T) => void) => this.listeners.delete(fn);
  fire(value: T) { for (const listener of this.listeners) listener(value); }
}
function port(url: string) {
  return {
    name: PORT_NAME, sender: { id: "demo", url },
    postMessage: vi.fn(), disconnect: vi.fn(),
    onMessage: new Signal<unknown>(), onDisconnect: new Signal<void>(),
  };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("admits extension pages and rejects content-script ports before attaching handlers", async () => {
  const onConnect = new Signal<ReturnType<typeof port>>();
  const root = "chrome-extension://demo/";
  vi.stubGlobal("chrome", { runtime: { id: "demo", getURL: () => root, onConnect } });
  const host = startExtensionHost({ store: {} } as ExtensionHostOptions);

  const external = port("https://example.org/index.html");
  onConnect.fire(external);
  expect(external.disconnect).toHaveBeenCalledOnce();
  expect(external.onMessage.listeners.size).toBe(0);

  const panel = port(root + "panel.html");
  onConnect.fire(panel);
  panel.onMessage.fire({ type: "request", id: "c", command: { v: 2, type: "session.list" } });
  expect(panel.postMessage).toHaveBeenCalledWith(expect.objectContaining({ code: "INVALID_COMMAND", id: "c" }));
  await host.dispose();
  expect(onConnect.listeners.size).toBe(0);
});

it("restores the newest subscribed snapshot after the worker connection drops", async () => {
  vi.useFakeTimers();
  const first = port("");
  const second = port("");
  const connect = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  vi.stubGlobal("chrome", { runtime: { connect } });
  const client = connectExtensionClient();
  const observed: number[] = [];
  const snapshot: Session = { id: "s", sequence: 0, run: null, messages: [] };
  const unsubscribe = client.sessions.subscribe("s", e => observed.push(e.sequence));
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
