import {
  HarnessError,
  type HarnessEvent,
  type Session,
} from "@pi-web-harness/protocol";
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
const hostListeners = vi.hoisted(
  () => new Set<(event: HarnessEvent) => void>(),
);
const hostOptions = vi.hoisted(
  () => ({}) as { onBusy?: (busy: boolean) => void },
);
// A host that records the commands it gets, with the connection rules of the real one.
vi.mock("@pi-web-harness/runtime-host", async () => {
  const { createConnections } = await import(
    "../../runtime-host/src/connection.js"
  );
  return {
    createRuntimeHost: (options: { onBusy?: (busy: boolean) => void }) => {
      const host = {
        options: Object.assign(hostOptions, options),
        subscribe: (listener: (event: HarnessEvent) => void) => {
          hostListeners.add(listener);
          return () => hostListeners.delete(listener);
        },
        dispose: async () => {},
        request: hostRequest,
      };
      return { ...host, connect: createConnections(host) };
    },
  };
});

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
  hostListeners.clear();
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

  // A page left open across an update speaks the old protocol. The host says
  // so with a code, and the page gets that answer instead of silence.
  hostRequest.mockRejectedValueOnce(
    new HarnessError("UNSUPPORTED_VERSION", "This host speaks protocol 2"),
  );
  const panel = port(`${root}panel.html`);
  onConnect.fire(panel);
  const stale = { v: 1, type: "session.list" };
  panel.onMessage.fire({ type: "request", id: "c", command: stale });
  await vi.waitFor(() =>
    expect(panel.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ code: "UNSUPPORTED_VERSION", id: "c" }),
    ),
  );
  expect(hostRequest).toHaveBeenCalledWith(stale);
  await host.dispose();
  expect(onConnect.listeners.size).toBe(0);

  // A content script that may be a client has a port of its own. The page
  // port still takes the extension's pages only, so it cannot get past the
  // commands a content script is refused.
  const open = startExtensionHost({
    store: {},
    contentClients: { refuse: [] },
  } as unknown as ExtensionHostOptions);
  const script = port("https://example.org/index.html");
  onConnect.fire(script);
  expect(script.disconnect).toHaveBeenCalledOnce();
  expect(script.onMessage.listeners.size).toBe(0);
  await open.dispose();
});

it("keeps the worker awake while the host has work, and not a moment longer", async () => {
  vi.useFakeTimers();
  const getPlatformInfo = vi.fn(async () => ({}));
  const chromeWith = (extra: object) => ({
    runtime: {
      id: "demo",
      getURL: () => "chrome-extension://demo/",
      onConnect: new Signal<ReturnType<typeof port>>(),
      getPlatformInfo,
      ...extra,
    },
  });
  vi.stubGlobal("chrome", chromeWith({}));
  const heard: boolean[] = [];
  const host = startExtensionHost({
    store: {},
    onBusy(busy: boolean) {
      heard.push(busy);
    },
  } as unknown as ExtensionHostOptions);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(getPlatformInfo).not.toHaveBeenCalled();
  hostOptions.onBusy?.(true);
  await vi.advanceTimersByTimeAsync(65_000);
  // Often enough to stay under the 30 seconds after which Chrome stops an idle worker.
  expect(getPlatformInfo).toHaveBeenCalledTimes(3);
  hostOptions.onBusy?.(false);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(getPlatformInfo).toHaveBeenCalledTimes(3);
  // The application's own hook still hears of it.
  expect(heard).toEqual([true, false]);
  await host.dispose();

  // An extension can turn it off.
  const quiet = startExtensionHost({
    store: {},
    keepAlive: false,
  } as ExtensionHostOptions);
  hostOptions.onBusy?.(true);
  await vi.advanceTimersByTimeAsync(65_000);
  expect(getPlatformInfo).toHaveBeenCalledTimes(3);
  await quiet.dispose();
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
  const snapshot: Session = {
    id: "s",
    title: "",
    createdAt: 1,
    updatedAt: 1,
    sequence: 0,
    run: null,
    messages: [],
  };
  const unsubscribe = client.sessions.subscribe("s", (update) =>
    observed.push(update.session.sequence),
  );
  const reply = (p: typeof first, sequence: number) => {
    const { id, command } = p.postMessage.mock.calls[0][0];
    expect(command).toEqual({ v: 2, type: "session.get", sessionId: "s" });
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
  const run = (id: string) => ({ v: 2, type: "task.run", id, name: "echo" });

  const panel = port(`${root}panel.html`);
  const other = port(`${root}options.html`);
  onConnect.fire(panel);
  onConnect.fire(other);
  panel.onMessage.fire({ type: "request", id: "a", command: run("t1") });
  panel.onMessage.fire({ type: "request", id: "b", command: run("t2") });
  // A task's progress goes to the page that started it. Session events go to every page.
  const progress = { kind: "task.delta", taskId: "t1", text: "Hel" } as const;
  const renamed = {
    kind: "session.updated",
    sessionId: "s",
    sequence: 3,
    title: "Notes",
    updatedAt: 1,
  } as const;
  for (const listener of hostListeners) {
    listener(progress);
    listener(renamed);
  }
  const events = (p: typeof panel) =>
    p.postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === "event")
      .map((message) => message.event);
  expect(events(panel)).toEqual([progress, renamed]);
  expect(events(other)).toEqual([renamed]);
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
  expect(cancelled).toEqual([{ v: 2, type: "task.cancel", id: "t1" }]);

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

it("tells its provider registry what the extension's host permissions reach", async () => {
  const given = hostOptions as { canReach?: unknown };
  vi.stubGlobal("chrome", {
    runtime: {
      id: "demo",
      getURL: () => "chrome-extension://demo/",
      onConnect: new Signal<ReturnType<typeof port>>(),
    },
  });
  // Model requests leave from the background, so its permissions are what count.
  const host = startExtensionHost({ store: {} } as ExtensionHostOptions);
  expect(given.canReach).toBe(hasEndpointPermission);
  await host.dispose();
  // An application that answers itself keeps its answer.
  const canReach = () => true;
  const own = startExtensionHost({
    store: {},
    canReach,
  } as unknown as ExtensionHostOptions);
  expect(given.canReach).toBe(canReach);
  await own.dispose();
});

it("uses Firefox's `browser`, whose calls return promises in Manifest V2 as well", async () => {
  vi.useFakeTimers();
  // In Firefox's Manifest V2, `chrome` takes callbacks and returns nothing.
  vi.stubGlobal("chrome", {
    runtime: { id: "fx", getPlatformInfo: () => undefined },
    permissions: { contains: () => undefined, request: () => undefined },
  });
  const onConnect = new Signal<ReturnType<typeof port>>();
  const getPlatformInfo = vi.fn(async () => ({}));
  const panel = port("moz-extension://8c0f/index.html");
  const connect = vi.fn(() => panel);
  vi.stubGlobal("browser", {
    runtime: {
      id: "fx",
      getURL: () => "moz-extension://8c0f/",
      onConnect,
      getPlatformInfo,
      connect,
    },
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
    },
  });
  const host = startExtensionHost({ store: {} } as ExtensionHostOptions);
  // A sidebar of the extension is admitted by its moz-extension: address.
  const sidebar = {
    ...port("moz-extension://8c0f/index.html"),
    sender: { id: "fx", url: "moz-extension://8c0f/index.html" },
  };
  onConnect.fire(sidebar);
  expect(sidebar.disconnect).not.toHaveBeenCalled();
  hostOptions.onBusy?.(true);
  await vi.advanceTimersByTimeAsync(21_000);
  expect(getPlatformInfo).toHaveBeenCalledOnce();
  hostOptions.onBusy?.(false);
  expect(await hasEndpointPermission("https://api.example.com/v1")).toBe(true);
  expect(await requestEndpointPermission("https://api.example.com/v1")).toBe(
    true,
  );
  const client = connectExtensionClient();
  expect(connect).toHaveBeenCalledWith({ name: PORT_NAME });
  // Firefox says why a port closed on the port, not in `lastError`.
  const pending = client.sessions.list();
  Object.assign(panel, { error: { message: "Background page closed" } });
  panel.onDisconnect.fire();
  await expect(pending).rejects.toThrow("Background page closed");
  client.disconnect();
  await host.dispose();
});
