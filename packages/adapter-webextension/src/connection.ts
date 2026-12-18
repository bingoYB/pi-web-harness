import { createClient, type StopProviding } from "@pi-web/client";
import { connectWire, HarnessError, PROTOCOL_VERSION } from "@pi-web/protocol";
import { extensionApi, record } from "./wire.js";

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
  // A request opens the port if it is not open. A port that cannot be opened rejects the request.
  const wire = connectWire((message) => open().postMessage(message));
  const sessions = new Map<string, number>();
  /** Tools this page provides. A worker that started anew has forgotten them. */
  const provisions = new Set<StopProviding>();
  let port: chrome.runtime.Port | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 100;
  let closed = false;
  let connectedBefore = false;
  let waitingForVisible = false;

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
    wire.disconnected("The extension was updated or removed. Reload the page.");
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
      wire.receive(message);
    });
    next.onDisconnect.addListener(() => {
      // Chrome reports why in `lastError`, Firefox on the port.
      const message =
        extensionApi().runtime.lastError?.message ??
        (next as { error?: { message?: string } }).error?.message;
      if (port !== next) return;
      port = undefined;
      wire.disconnected(message ?? "Extension host disconnected");
      if (options.content && !extensionApi()?.runtime?.id) orphaned();
      else scheduleReconnect();
    });
    if (connectedBefore) {
      for (const provision of provisions)
        void provision.announce().catch(() => undefined);
      // Requests in flight may have committed before disconnect. Never replay a command.
      for (const sessionId of sessions.keys()) {
        void wire
          .request({ v: PROTOCOL_VERSION, type: "session.get", sessionId })
          .then((snapshot) => {
            if (port !== next || !record(snapshot)) return;
            const event = {
              kind: "snapshot",
              sessionId,
              sequence: snapshot.sequence,
              snapshot,
            };
            // Delivered like an event from the host, and checked like one.
            wire.receive({ type: "event", event });
          })
          .catch(() => {
            /* A session can be absent or the worker can restart again. */
          });
      }
    }
    connectedBefore = true;
    return next;
  }

  const client = createClient(wire);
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
      wire.disconnected("Extension client was disconnected");
      const current = port;
      port = undefined;
      current?.disconnect();
      sessions.clear();
      provisions.clear();
    },
  });
}
