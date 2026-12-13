import { createClient, type StopProviding } from "@pi-web/client";
import {
  type ClientTransport,
  type Command,
  HarnessError,
  type HarnessEvent,
  isHarnessEvent,
  PROTOCOL_VERSION,
} from "@pi-web/protocol";
import { extensionApi, record } from "./wire.js";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export interface ConnectOptions {
  /**
   * The client is in a content script. It opens a dropped port again only
   * while the document is visible: a hidden document waits until it is
   * shown, so that a page left open in a tab behind does not wake the
   * background every time it goes to sleep. And it stops for good once the
   * extension was updated or removed, which a content script outlives.
   */
  content?: boolean;
}

/**
 * A client of the background host over a port of the given name, which
 * reconnects when the background restarts. Shared by the client of an
 * extension page and the client of a content script.
 */
export function connect(name: string, options: ConnectOptions = {}) {
  const pending = new Map<string, Pending>();
  const listeners = new Set<(event: HarnessEvent) => void>();
  const sessions = new Map<string, number>();
  /** Tools this page provides. A worker that started anew has forgotten them. */
  const provisions = new Set<StopProviding>();
  let port: chrome.runtime.Port | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 100;
  let closed = false;
  let connectedBefore = false;
  let waitingForVisible = false;

  function emit(event: HarnessEvent) {
    for (const listener of listeners) listener(event);
  }

  const hidden = () =>
    Boolean(options.content) &&
    typeof document !== "undefined" &&
    document.visibilityState === "hidden";

  function onVisible() {
    if (hidden()) return;
    document.removeEventListener("visibilitychange", onVisible);
    waitingForVisible = false;
    backoff = 100;
    reconnect();
  }

  function reconnect() {
    if (closed || port) return;
    if (hidden()) {
      if (!waitingForVisible) {
        waitingForVisible = true;
        document.addEventListener("visibilitychange", onVisible);
      }
      return;
    }
    try {
      open();
    } catch {
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer !== undefined || waitingForVisible) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      reconnect();
    }, backoff);
    backoff = Math.min(backoff * 2, 5000);
  }

  /**
   * The extension was reloaded, updated or removed while this document stayed
   * open. A content script outlives it, and can never reach it again.
   */
  function orphaned() {
    closed = true;
    clearTimeout(reconnectTimer);
    rejectPending("The extension was updated or removed. Reload the page.");
    return new HarnessError(
      "DISCONNECTED",
      "The extension was updated or removed. Reload the page.",
    );
  }

  function open(): chrome.runtime.Port {
    if (closed) throw new Error("Extension client was disconnected");
    if (port) return port;
    if (options.content && !extensionApi()?.runtime?.id) throw orphaned();
    const next = extensionApi().runtime.connect({ name });
    port = next;
    next.onMessage.addListener((message: unknown) => {
      if (port !== next || !record(message)) return;
      backoff = 100;
      if (message.type === "event" && isHarnessEvent(message.event)) {
        emit(message.event);
        return;
      }
      if (typeof message.id !== "string") return;
      const call = pending.get(message.id);
      if (!call) return;
      if (message.type === "result") {
        pending.delete(message.id);
        call.resolve(message.value);
      } else if (message.type === "failure") {
        pending.delete(message.id);
        call.reject(
          new HarnessError(String(message.code), String(message.message)),
        );
      }
    });
    next.onDisconnect.addListener(() => {
      // Chrome reports why in `lastError`, Firefox on the port.
      const message =
        extensionApi().runtime.lastError?.message ??
        (next as { error?: { message?: string } }).error?.message;
      if (port !== next) return;
      port = undefined;
      rejectPending(message ?? "Extension host disconnected");
      if (options.content && !extensionApi()?.runtime?.id) orphaned();
      else scheduleReconnect();
    });
    if (connectedBefore) {
      for (const provision of provisions)
        void provision.announce().catch(() => undefined);
      // Requests in flight may have committed before disconnect. Never replay a command.
      for (const sessionId of sessions.keys()) {
        void request({ v: PROTOCOL_VERSION, type: "session.get", sessionId })
          .then((snapshot) => {
            if (port !== next || !record(snapshot)) return;
            const event = {
              kind: "snapshot",
              sessionId,
              sequence: snapshot.sequence,
              snapshot,
            };
            if (isHarnessEvent(event)) emit(event);
          })
          .catch(() => {
            /* A session can be absent or the worker can restart again. */
          });
      }
    }
    connectedBefore = true;
    return next;
  }

  function rejectPending(message: string) {
    const error = new HarnessError("DISCONNECTED", message);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }

  function request(command: Command): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const current = open();
      const id = crypto.randomUUID();
      pending.set(id, { resolve, reject });
      try {
        current.postMessage({ type: "request", id, command });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  const transport: ClientTransport = {
    request,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const client = createClient(transport);
  const subscribe = client.sessions.subscribe;
  client.sessions.subscribe = (sessionId, listener, onError) => {
    sessions.set(sessionId, (sessions.get(sessionId) ?? 0) + 1);
    const off = subscribe(sessionId, listener, onError);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      off();
      const count = sessions.get(sessionId) ?? 0;
      if (count <= 1) sessions.delete(sessionId);
      else sessions.set(sessionId, count - 1);
    };
  };
  const provide = client.tools.provide;
  client.tools.provide = (tools) => {
    const stop = provide(tools);
    provisions.add(stop);
    // `active` is defined, not assigned: assigning would copy its value once.
    return Object.defineProperty(
      Object.assign(
        () => {
          provisions.delete(stop);
          stop();
        },
        {
          ready: stop.ready,
          announce: stop.announce,
          providerId: stop.providerId,
        },
      ),
      "active",
      { get: () => stop.active, enumerable: true },
    ) as typeof stop;
  };
  open();
  return Object.assign(client, {
    disconnect() {
      closed = true;
      clearTimeout(reconnectTimer);
      if (waitingForVisible)
        document.removeEventListener("visibilitychange", onVisible);
      waitingForVisible = false;
      rejectPending("Extension client was disconnected");
      const current = port;
      port = undefined;
      current?.disconnect();
      sessions.clear();
      provisions.clear();
      listeners.clear();
    },
  });
}
