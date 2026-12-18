import { HarnessError } from "./errors.js";
import { isHarnessEvent } from "./guards.js";
import type { ClientTransport, Command, HarnessEvent } from "./types.js";

/**
 * What a client and a host behind a channel send each other: a port, a
 * `postMessage` target, a WebSocket. Every message can be cloned and turned
 * into JSON. The shapes are part of protocol version 2, so builds of
 * different releases can talk.
 */
export type WireMessage =
  /** Client to host: run a command, and answer with its `id`. */
  | { type: "request"; id: string; command: Command }
  /** Host to client: the command succeeded. */
  | { type: "result"; id: string; value: unknown }
  /** Host to client: the command failed. `code` is a `HarnessError` code, or `HOST_ERROR`. */
  | { type: "failure"; id: string; code: string; message: string }
  /** Host to client: something happened. */
  | { type: "event"; event: HarnessEvent };

/** The host's end of a wire. */
export interface WireServer {
  /**
   * Hand it what arrived from the client. A request is answered through
   * `post`; anything else is ignored, so a channel can carry messages of
   * its own as well.
   */
  receive(message: unknown): void;
  /** The client is gone: answers still on their way and later events are dropped. A second call does nothing. */
  close(): void;
}

/** The client's end of a wire: a transport to pass to `createClient`. */
export interface WireTransport extends ClientTransport {
  /** Hand it what arrived from the host. Anything that is not an answer to a request of this wire, or a valid event, is ignored. */
  receive(message: unknown): void;
  /**
   * The channel was lost: every request still waiting for its answer
   * rejects with `DISCONNECTED` and `reason`. Requests made afterwards are
   * posted as usual, for a channel that was opened again.
   */
  disconnected(reason?: string): void;
  /** The channel was opened again: tells the client, through `onReconnect`, to restore what it follows and provides. */
  reconnected(): void;
  onReconnect(listener: () => void): () => void;
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/**
 * Serve a transport, usually a `HostConnection` from `host.connect()`, to
 * one client behind a channel. It forwards every event the transport gives
 * and answers every request handed to `receive`.
 *
 * `post` sends a message to the client. If the channel can fail, catch the
 * failure there and close the server and the connection.
 */
export function serveWire(
  transport: ClientTransport,
  post: (message: WireMessage) => void,
): WireServer {
  let open = true;
  const send = (message: WireMessage) => {
    if (open) post(message);
  };
  const unsubscribe = transport.subscribe((event) =>
    send({ type: "event", event }),
  );
  return {
    receive(message) {
      if (
        !open ||
        !record(message) ||
        message.type !== "request" ||
        typeof message.id !== "string"
      )
        return;
      const { id } = message;
      // The transport checks the command, and tells a client from another release so.
      new Promise((resolve) =>
        resolve(transport.request(message.command as Command)),
      ).then(
        (value) => send({ type: "result", id, value }),
        (error: unknown) =>
          send({
            type: "failure",
            id,
            code:
              record(error) && typeof error.code === "string"
                ? error.code
                : "HOST_ERROR",
            message:
              error instanceof Error ? error.message : "Host request failed",
          }),
      );
    },
    close() {
      if (!open) return;
      open = false;
      unsubscribe();
    },
  };
}

/**
 * A transport over anything that carries messages to a host that serves it
 * with `serveWire`. `post` sends a message to the host; hand what comes back
 * to `receive`, call `disconnected` when the channel is lost, and
 * `reconnected` when it is open again.
 *
 * ```ts
 * const wire = connectWire((message) => socket.send(JSON.stringify(message)));
 * socket.onmessage = (event) => wire.receive(JSON.parse(event.data));
 * socket.onclose = () => wire.disconnected();
 * // For a socket that opens again: socket.onopen = () => wire.reconnected();
 * const client = createClient(wire);
 * ```
 */
export function connectWire(
  post: (message: WireMessage) => void,
): WireTransport {
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const listeners = new Set<(event: HarnessEvent) => void>();
  const reconnects = new Set<() => void>();
  let next = 0;
  return {
    request(command) {
      return new Promise((resolve, reject) => {
        const id = String(++next);
        pending.set(id, { resolve, reject });
        try {
          post({ type: "request", id, command });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    receive(message) {
      if (!record(message)) return;
      if (message.type === "event") {
        // A host is trusted to send events, not to send them well formed.
        if (isHarnessEvent(message.event))
          for (const listener of [...listeners]) listener(message.event);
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
    },
    disconnected(reason = "The host is no longer connected") {
      const error = new HarnessError("DISCONNECTED", reason);
      const calls = [...pending.values()];
      pending.clear();
      for (const call of calls) call.reject(error);
    },
    reconnected() {
      for (const listener of [...reconnects])
        try {
          listener();
        } catch (error) {
          console.error("Reconnect listener failed", error);
        }
    },
    onReconnect(listener) {
      reconnects.add(listener);
      return () => {
        reconnects.delete(listener);
      };
    },
  };
}
