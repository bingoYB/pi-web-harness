import type { HarnessEvent } from "@pi-web-harness/protocol";
import { afterEach, expect, it, vi } from "vitest";
import {
  CONTENT_CLIENT_REFUSED,
  type ExtensionHostOptions,
  startExtensionHost,
} from "./background.js";
import { connectContentClient, provideContentTools } from "./content.js";
import { CONTENT_PORT, INVITE, PORT_NAME, TOOLS_PORT } from "./wire.js";

const hostRequest = vi.hoisted(() =>
  vi.fn(async (_command: unknown): Promise<unknown> => null),
);
const hostListeners = vi.hoisted(
  () => new Set<(event: HarnessEvent) => void>(),
);
// A host that records the commands it gets, with the connection rules of the real one.
vi.mock("@pi-web-harness/runtime-host", async () => {
  const { createConnections } = await import(
    "../../runtime-host/src/connection.js"
  );
  return {
    createRuntimeHost: () => {
      const host = {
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

class Signal<A extends unknown[]> {
  listeners = new Set<(...args: A) => unknown>();
  addListener = (fn: (...args: A) => unknown) => this.listeners.add(fn);
  removeListener = (fn: (...args: A) => unknown) => this.listeners.delete(fn);
  fire(...args: A) {
    return [...this.listeners].map((listener) => listener(...args));
  }
}
function port(name: string, sender: Record<string, unknown>) {
  return {
    name,
    sender: { id: "demo", ...sender },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: new Signal<[unknown]>(),
    onDisconnect: new Signal<[]>(),
  };
}
type Port = ReturnType<typeof port>;
const root = "chrome-extension://demo/";
const panelPort = () => port(PORT_NAME, { url: `${root}panel.html` });
const contentPort = (tabId: number) =>
  port(TOOLS_PORT, { url: "https://example.org/", tab: { id: tabId } });
const inPagePort = (tabId = 7) =>
  port(CONTENT_PORT, { url: "https://example.org/", tab: { id: tabId } });
const emit = (event: unknown) => {
  for (const listener of hostListeners) listener(event as HarnessEvent);
};
const posted = (p: Port) =>
  p.postMessage.mock.calls.map(([message]) => message);
const spec = {
  name: "read_page_text",
  description: "Read the page",
  parameters: { type: "object", properties: {} },
};
const provide = (providerId: string, tools: unknown[] = [spec]) => ({
  v: 2,
  type: "tools.provide",
  providerId,
  tools,
});

function background(
  options: Partial<ExtensionHostOptions> = { contentTools: true },
) {
  const onConnect = new Signal<[Port]>();
  const tabs = {
    query: vi.fn(async (): Promise<{ id: number }[]> => [{ id: 7 }]),
    sendMessage: vi.fn(async (): Promise<unknown> => true),
  };
  vi.stubGlobal("chrome", {
    runtime: { id: "demo", getURL: () => root, onConnect },
    tabs,
  });
  const host = startExtensionHost({
    store: {},
    ...options,
  } as ExtensionHostOptions);
  return { host, onConnect, tabs };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  hostRequest.mockReset();
  hostRequest.mockImplementation(async () => null);
  hostListeners.clear();
});

it("refuses a content script unless the extension turned its tools on", async () => {
  const { host, onConnect } = background({});
  const script = contentPort(7);
  onConnect.fire(script);
  expect(script.disconnect).toHaveBeenCalledOnce();
  expect(script.onMessage.listeners.size).toBe(0);
  await host.dispose();
});

it("lets a content script provide tools and refuses every other command", async () => {
  const { host, onConnect } = background();
  const script = contentPort(7);
  onConnect.fire(script);
  expect(script.disconnect).not.toHaveBeenCalled();
  // A page that pretends to be an extension page is still refused.
  const fake = port(PORT_NAME, { url: "https://example.org/", tab: { id: 7 } });
  onConnect.fire(fake);
  expect(fake.disconnect).toHaveBeenCalledOnce();

  const refused = [
    { v: 2, type: "hello" },
    { v: 2, type: "session.list" },
    { v: 2, type: "session.get", sessionId: "s" },
    { v: 2, type: "session.delete", sessionId: "s" },
    { v: 2, type: "run.start", sessionId: "s", requestId: "r", input: "Hi" },
    { v: 2, type: "run.cancel", runId: "r" },
    { v: 2, type: "approval.resolve", approvalId: "a", decision: "allow" },
    { v: 2, type: "provider.list" },
    { v: 2, type: "provider.setKey", providerId: "p", key: "k" },
    { v: 2, type: "task.run", id: "t", name: "echo", input: {} },
    { v: 2, type: "storage.usage" },
    { type: "anything" },
    "text",
  ];
  refused.forEach((command, index) => {
    script.onMessage.fire({ type: "request", id: `c${index}`, command });
  });
  await vi.waitFor(() => expect(posted(script)).toHaveLength(refused.length));
  for (const message of posted(script))
    expect(message).toMatchObject({ type: "failure", code: "FORBIDDEN" });
  expect(hostRequest).not.toHaveBeenCalled();

  script.onMessage.fire({ type: "request", id: "p", command: provide("one") });
  await vi.waitFor(() =>
    expect(posted(script)).toContainEqual({
      type: "result",
      id: "p",
      value: null,
    }),
  );
  expect(hostRequest).toHaveBeenCalledWith(provide("one"));
  const answer = {
    v: 2,
    type: "tools.result",
    invocationId: "i",
    text: "The page",
    isError: false,
  };
  script.onMessage.fire({ type: "request", id: "r", command: answer });
  await vi.waitFor(() => expect(hostRequest).toHaveBeenCalledWith(answer));
  await host.dispose();
});

it("sends an invocation to the connection that provides the tool, and no session to a content script", async () => {
  const { host, onConnect } = background();
  const script = contentPort(7);
  const other = contentPort(7);
  const panel = panelPort();
  for (const one of [script, other, panel]) onConnect.fire(one);
  script.onMessage.fire({ type: "request", id: "p", command: provide("one") });
  await vi.waitFor(() => expect(posted(script)).toHaveLength(1));

  const invoke = {
    kind: "tool.invoke",
    providerId: "one",
    invocationId: "i",
    tool: "read_page_text",
    args: {},
  };
  emit(invoke);
  emit({ kind: "providers.changed" });
  emit({ kind: "session.deleted", sessionId: "s", sequence: 3 });
  expect(posted(script).slice(1)).toEqual([{ type: "event", event: invoke }]);
  expect(posted(other)).toEqual([]);
  // The panel follows sessions and settings, and is not asked to run the tool.
  expect(posted(panel)).toEqual([
    { type: "event", event: { kind: "providers.changed" } },
    {
      type: "event",
      event: { kind: "session.deleted", sessionId: "s", sequence: 3 },
    },
  ]);

  // Nobody else can take the provider over, or withdraw it.
  other.onMessage.fire({
    type: "request",
    id: "x",
    command: provide("one", []),
  });
  await vi.waitFor(() =>
    expect(posted(other)).toContainEqual(
      expect.objectContaining({ id: "x", code: "FORBIDDEN" }),
    ),
  );
  expect(hostRequest).not.toHaveBeenCalledWith(provide("one", []));

  // What a connection provided goes with it.
  script.onDisconnect.fire();
  expect(hostRequest).toHaveBeenCalledWith(provide("one", []));
  emit({ ...invoke, invocationId: "late" });
  expect(posted(script)).toHaveLength(2);
  await host.dispose();
});

it("invites the content script of the tab in front when a run starts, for a bounded time", async () => {
  vi.useFakeTimers();
  const { host, onConnect, tabs } = background();
  const behind = contentPort(5);
  const front = contentPort(7);
  const panel = panelPort();
  for (const one of [behind, front, panel]) onConnect.fire(one);
  behind.onMessage.fire({ type: "request", id: "p", command: provide("old") });
  await vi.advanceTimersByTimeAsync(0);

  // This content script never answers.
  tabs.sendMessage.mockImplementation(() => new Promise(() => {}));
  const start = {
    v: 2,
    type: "run.start",
    sessionId: "s",
    requestId: "r",
    input: "Summarize this page",
  };
  hostRequest.mockResolvedValue({ id: "run" });
  panel.onMessage.fire({ type: "request", id: "s", command: start });
  await vi.advanceTimersByTimeAsync(0);
  expect(tabs.sendMessage).toHaveBeenCalledWith(
    7,
    { type: INVITE },
    { frameId: 0 },
  );
  // The tab that is no longer in front loses its tools.
  expect(behind.disconnect).toHaveBeenCalledOnce();
  expect(front.disconnect).not.toHaveBeenCalled();
  expect(hostRequest).toHaveBeenCalledWith(provide("old", []));
  expect(hostRequest).not.toHaveBeenCalledWith(start);
  await vi.advanceTimersByTimeAsync(1000);
  expect(hostRequest).toHaveBeenCalledWith(start);
  expect(posted(panel)).toContainEqual({
    type: "result",
    id: "s",
    value: { id: "run" },
  });
  await host.dispose();
});

it("leaves the tabs as they are when input joins a run, and invites again when a run goes on", async () => {
  vi.useFakeTimers();
  const { host, onConnect, tabs } = background();
  const reading = contentPort(5);
  const panel = panelPort();
  for (const one of [reading, panel]) onConnect.fire(one);
  reading.onMessage.fire({ type: "request", id: "p", command: provide("a") });
  await vi.advanceTimersByTimeAsync(0);
  hostRequest.mockResolvedValue({ id: "run" });
  const ask = (id: string, command: Record<string, unknown>) => {
    panel.onMessage.fire({
      type: "request",
      id,
      command: { v: 2, ...command },
    });
    return vi.advanceTimersByTimeAsync(0);
  };
  const more = {
    type: "run.start",
    sessionId: "s",
    requestId: "more",
    input: "Also check the footnotes",
  };

  // The session's run uses the tools of tab 5. The user is on tab 7 now.
  emit({
    kind: "run.updated",
    sessionId: "s",
    sequence: 3,
    run: { id: "run", status: "running", startedAt: 1 },
  });
  await ask("m", more);
  // The run keeps the tools it started with: nobody is invited, nothing is withdrawn.
  expect(tabs.query).not.toHaveBeenCalled();
  expect(reading.disconnect).not.toHaveBeenCalled();
  expect(hostRequest).toHaveBeenCalledWith({ v: 2, ...more });

  // Once the run has ended, what begins next has the page in front.
  emit({
    kind: "run.updated",
    sessionId: "s",
    sequence: 9,
    run: { id: "run", status: "interrupted", startedAt: 1, endedAt: 2 },
  });
  await ask("r", { type: "run.resume", sessionId: "s", requestId: "go" });
  expect(tabs.query).toHaveBeenCalledOnce();
  expect(reading.disconnect).toHaveBeenCalledOnce();
  await host.dispose();
});

it("puts the content script into a tab that lacks it, when told which file", async () => {
  const { host, onConnect, tabs } = background({
    contentTools: { inject: "content.js" },
  });
  const executeScript = vi.fn(async () => []);
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    scripting: { executeScript },
  });
  tabs.sendMessage
    .mockRejectedValueOnce(new Error("Receiving end does not exist."))
    .mockResolvedValueOnce(true);
  const panel = panelPort();
  onConnect.fire(panel);
  const start = {
    v: 2,
    type: "run.start",
    sessionId: "s",
    requestId: "r",
    input: "Summarize this page",
  };
  panel.onMessage.fire({ type: "request", id: "s", command: start });
  await vi.waitFor(() => expect(hostRequest).toHaveBeenCalledWith(start));
  expect(executeScript).toHaveBeenCalledWith({
    target: { tabId: 7 },
    files: ["content.js"],
  });
  expect(tabs.sendMessage).toHaveBeenCalledTimes(2);

  // A tab the extension may not access starts the run without page tools.
  tabs.sendMessage.mockRejectedValue(
    new Error("Receiving end does not exist."),
  );
  executeScript.mockRejectedValueOnce(new Error("Cannot access this page"));
  const again = { ...start, requestId: "r2" };
  panel.onMessage.fire({ type: "request", id: "t", command: again });
  await vi.waitFor(() => expect(hostRequest).toHaveBeenCalledWith(again));
  await host.dispose();
});

it("connects a content script only when invited, runs its tool, and forgets when the worker sleeps", async () => {
  const onMessage = new Signal<
    [unknown, Record<string, unknown>, (offered: boolean) => void]
  >();
  const ports: Port[] = [];
  const connect = vi.fn(() => {
    const next = port(TOOLS_PORT, {});
    ports.push(next);
    return next;
  });
  vi.stubGlobal("chrome", { runtime: { id: "demo", connect, onMessage } });
  const read = vi.fn(async () => "Text of the page");
  const stop = provideContentTools([{ ...spec, execute: read }]);
  expect(connect).not.toHaveBeenCalled();

  const responded: boolean[] = [];
  const respond = (offered: boolean) => responded.push(offered);
  // Another extension, or another content script, cannot make it connect.
  expect(onMessage.fire({ type: INVITE }, { id: "other" }, respond)).toEqual([
    undefined,
  ]);
  expect(
    onMessage.fire({ type: INVITE }, { id: "demo", tab: { id: 3 } }, respond),
  ).toEqual([undefined]);
  expect(connect).not.toHaveBeenCalled();

  expect(onMessage.fire({ type: INVITE }, { id: "demo" }, respond)).toEqual([
    true,
  ]);
  expect(connect).toHaveBeenCalledWith({ name: TOOLS_PORT });
  const [first] = ports;
  const announced = first.postMessage.mock.calls[0][0];
  expect(announced.command).toMatchObject({
    type: "tools.provide",
    tools: [spec],
  });
  first.onMessage.fire({ type: "result", id: announced.id, value: null });
  await vi.waitFor(() => expect(responded).toEqual([true]));

  const { providerId } = announced.command;
  first.onMessage.fire({
    type: "event",
    event: {
      kind: "tool.invoke",
      providerId,
      invocationId: "i",
      tool: "read_page_text",
      args: { limit: 10 },
    },
  });
  await vi.waitFor(() =>
    expect(posted(first).at(-1).command).toEqual({
      v: 2,
      type: "tools.result",
      invocationId: "i",
      text: "Text of the page",
      isError: false,
    }),
  );
  expect(read).toHaveBeenCalledWith({ limit: 10 }, expect.anything());

  // The worker went to sleep. The script stays quiet until it is invited again.
  first.onDisconnect.fire();
  expect(connect).toHaveBeenCalledOnce();
  onMessage.fire({ type: INVITE }, { id: "demo" }, respond);
  expect(connect).toHaveBeenCalledTimes(2);
  const again = ports[1].postMessage.mock.calls[0][0];
  expect(again.command.providerId).not.toBe(providerId);

  stop();
  expect(ports[1].disconnect).toHaveBeenCalledOnce();
  expect(onMessage.listeners.size).toBe(0);
});

it("refuses a content script as a client unless the extension turned that on", async () => {
  // Tools from content scripts do not make a content script a client.
  const { host, onConnect } = background({ contentTools: true });
  const panel = inPagePort();
  onConnect.fire(panel);
  expect(panel.disconnect).toHaveBeenCalledOnce();
  expect(panel.onMessage.listeners.size).toBe(0);
  await host.dispose();
  // Another extension's content script is refused even when it is on.
  const second = background({ contentClients: true });
  const foreign = port(CONTENT_PORT, {
    id: "other",
    url: "https://example.org/",
    tab: { id: 7 },
  });
  second.onConnect.fire(foreign);
  expect(foreign.disconnect).toHaveBeenCalledOnce();
  await second.host.dispose();
});

it("serves a content-script client as a full client, without the provider settings", async () => {
  const { host, onConnect } = background({ contentClients: true });
  const panel = inPagePort();
  onConnect.fire(panel);
  expect(panel.disconnect).not.toHaveBeenCalled();
  hostRequest.mockImplementation(async (command) =>
    (command as { type: string }).type === "run.start" ? { id: "run" } : null,
  );
  const allowed = [
    { v: 2, type: "hello" },
    { v: 2, type: "session.list" },
    { v: 2, type: "session.get", sessionId: "s" },
    { v: 2, type: "run.start", sessionId: "s", requestId: "r", input: "Hi" },
    { v: 2, type: "approval.resolve", approvalId: "a", decision: "allow" },
    { v: 2, type: "provider.list" },
    { v: 2, type: "provider.test", providerId: "p" },
    { v: 2, type: "model.list" },
    { v: 2, type: "task.run", id: "t", name: "echo", input: {} },
    provide("page"),
  ];
  allowed.forEach((command, index) => {
    panel.onMessage.fire({ type: "request", id: `a${index}`, command });
  });
  await vi.waitFor(() => expect(posted(panel)).toHaveLength(allowed.length));
  for (const command of allowed)
    expect(hostRequest).toHaveBeenCalledWith(command);
  for (const message of posted(panel))
    expect(message).toMatchObject({ type: "result" });

  // Changing a provider, its key or the default model stays with the extension's pages.
  expect(CONTENT_CLIENT_REFUSED).toEqual([
    "provider.put",
    "provider.delete",
    "credential.set",
    "credential.clear",
    "model.setDefault",
  ]);
  hostRequest.mockClear();
  const refused = [
    { v: 2, type: "provider.put", provider: { id: "p" } },
    { v: 2, type: "provider.delete", providerId: "p" },
    { v: 2, type: "credential.set", providerId: "p", apiKey: "k" },
    { v: 2, type: "credential.clear", providerId: "p" },
    { v: 2, type: "model.setDefault", model: null },
  ];
  refused.forEach((command, index) => {
    panel.onMessage.fire({ type: "request", id: `r${index}`, command });
  });
  await vi.waitFor(() =>
    expect(posted(panel)).toHaveLength(allowed.length + refused.length),
  );
  for (const message of posted(panel).slice(allowed.length))
    expect(message).toMatchObject({ type: "failure", code: "FORBIDDEN" });
  expect(hostRequest).not.toHaveBeenCalled();

  // It follows sessions and settings like any page, and gets the invocations of its own tools.
  const before = posted(panel).length;
  const invoke = {
    kind: "tool.invoke",
    providerId: "page",
    invocationId: "i",
    tool: "read_page_text",
    args: {},
  };
  emit({ kind: "providers.changed" });
  emit({ kind: "session.deleted", sessionId: "s", sequence: 3 });
  emit(invoke);
  emit({ ...invoke, providerId: "elsewhere" });
  expect(posted(panel).slice(before)).toEqual([
    { type: "event", event: { kind: "providers.changed" } },
    {
      type: "event",
      event: { kind: "session.deleted", sessionId: "s", sequence: 3 },
    },
    { type: "event", event: invoke },
  ]);
  // What it provided goes with it.
  panel.onDisconnect.fire();
  expect(hostRequest).toHaveBeenCalledWith(provide("page", []));
  await host.dispose();
});

it("lets the extension choose what a content-script client is refused", async () => {
  const { host, onConnect } = background({
    contentClients: { refuse: ["memory.put"] },
  });
  const panel = inPagePort();
  onConnect.fire(panel);
  const put = { v: 2, type: "provider.put", provider: { id: "p" } };
  const memory = {
    v: 2,
    type: "memory.put",
    entry: { id: "m", scope: "s", text: "Remember this", tags: [] },
  };
  panel.onMessage.fire({ type: "request", id: "p", command: put });
  panel.onMessage.fire({ type: "request", id: "m", command: memory });
  await vi.waitFor(() => expect(posted(panel)).toHaveLength(2));
  expect(hostRequest).toHaveBeenCalledWith(put);
  expect(hostRequest).not.toHaveBeenCalledWith(memory);
  expect(posted(panel)).toContainEqual(
    expect.objectContaining({ id: "m", code: "FORBIDDEN" }),
  );
  await host.dispose();
});

it("connects a content-script client on its own port, waits for a hidden page to be shown, and stops when the extension is gone", async () => {
  vi.useFakeTimers();
  const ports: Port[] = [];
  const runtime: { id?: string; connect: ReturnType<typeof vi.fn> } = {
    id: "demo",
    connect: vi.fn(({ name }: { name: string }) => {
      const next = port(name, {});
      ports.push(next);
      return next;
    }),
  };
  const page = {
    visibilityState: "visible",
    listeners: new Set<() => void>(),
    addEventListener(_type: string, fn: () => void) {
      this.listeners.add(fn);
    },
    removeEventListener(_type: string, fn: () => void) {
      this.listeners.delete(fn);
    },
    show(state: "visible" | "hidden") {
      this.visibilityState = state;
      for (const fn of [...this.listeners]) fn();
    },
  };
  vi.stubGlobal("chrome", { runtime });
  vi.stubGlobal("document", page);
  const client = connectContentClient();
  expect(runtime.connect).toHaveBeenCalledExactlyOnceWith({
    name: CONTENT_PORT,
  });

  // The worker went to sleep while the page was in a tab behind.
  page.visibilityState = "hidden";
  ports[0].onDisconnect.fire();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runtime.connect).toHaveBeenCalledOnce();
  page.show("visible");
  expect(runtime.connect).toHaveBeenCalledTimes(2);
  expect(page.listeners.size).toBe(0);

  // The extension was updated: the script can never reach it again.
  const sessions = client.sessions.list();
  runtime.id = undefined;
  ports[1].onDisconnect.fire();
  await expect(sessions).rejects.toMatchObject({ code: "DISCONNECTED" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runtime.connect).toHaveBeenCalledTimes(2);
  await expect(client.sessions.list()).rejects.toThrow();
  client.disconnect();
});
