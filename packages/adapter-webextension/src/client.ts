import { createClient, type StopProviding } from "@pi-web/client";
import {
  type ClientTransport,
  type Command,
  HarnessError,
  type HarnessEvent,
  isHarnessEvent,
  PROTOCOL_VERSION,
} from "@pi-web/protocol";
import { endpointPattern, PORT_NAME, record } from "./wire.js";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/**
 * Ask the user to let the extension call one model endpoint. Chrome only
 * allows this from a user gesture in an extension page, so call it from the
 * click that saves the provider. The manifest must list the endpoint's scheme
 * under `optional_host_permissions`. Resolves to whether access was granted.
 */
export function requestEndpointPermission(baseUrl: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [endpointPattern(baseUrl)] });
}

export function connectExtensionClient() {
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

  function emit(event: HarnessEvent) {
    for (const listener of listeners) listener(event);
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer !== undefined) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      try {
        open();
      } catch {
        scheduleReconnect();
      }
    }, backoff);
    backoff = Math.min(backoff * 2, 5000);
  }

  function open(): chrome.runtime.Port {
    if (closed) throw new Error("Extension client was disconnected");
    if (port) return port;
    const next = chrome.runtime.connect({ name: PORT_NAME });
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
      const message = chrome.runtime.lastError?.message;
      if (port !== next) return;
      port = undefined;
      rejectPending(message ?? "Extension host disconnected");
      scheduleReconnect();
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
