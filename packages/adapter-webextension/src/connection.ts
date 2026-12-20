import { createClient } from "@pi-web-harness/client";
import { connectWire, HarnessError } from "@pi-web-harness/protocol";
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
    // The background may have started anew. The client loads what it follows
    // and announces its tools again; it never replays a command, so a request
    // in flight at the disconnect stays rejected.
    if (connectedBefore) wire.reconnected();
    connectedBefore = true;
    return next;
  }

  const client = createClient(wire);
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
    },
  });
}
