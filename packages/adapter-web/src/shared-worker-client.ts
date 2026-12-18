import { createClient, type HarnessClient } from "@pi-web/client";
import {
  type ClientTransport,
  type Command,
  HarnessError,
  type HarnessEvent,
  isHarnessEvent,
} from "@pi-web/protocol";
import { LOCK_PREFIX, type PortLike, record } from "./worker-wire.js";

/** A `SharedWorker`, or anything with its port. */
interface WorkerLike {
  port: PortLike;
  addEventListener?(type: "error", listener: () => void): void;
}

/**
 * Connect a page to the host that `startSharedWorkerHost` runs in a
 * SharedWorker. The client has the same API as the one of `createWebHarness`,
 * and this module carries no agent runtime.
 *
 * ```ts
 * const client = connectSharedWorker(
 *   new SharedWorker(new URL("./agent-worker.ts", import.meta.url), {
 *     type: "module",
 *   }),
 * );
 * ```
 *
 * `disconnect()` leaves: runs go on in the worker, and the tools this page
 * provided are withdrawn.
 *
 * Where `SharedWorker` does not exist, use `createWebHarness` in the page.
 */
export function connectSharedWorker(
  worker: WorkerLike,
): HarnessClient & { disconnect(): void } {
  const { port } = worker;
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const listeners = new Set<(event: HarnessEvent) => void>();
  let closed = false;
  /** Lets go of the lock that tells the worker this page is alive. */
  let release: (() => void) | undefined;

  function fail(message: string) {
    const error = new HarnessError("DISCONNECTED", message);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }

  port.onmessage = ({ data }: { data: unknown }) => {
    if (!record(data)) return;
    if (data.type === "event") {
      if (isHarnessEvent(data.event))
        for (const listener of listeners) listener(data.event);
      return;
    }
    if (typeof data.id !== "string") return;
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if (data.type === "result") call.resolve(data.value);
    else call.reject(new HarnessError(String(data.code), String(data.message)));
  };
  port.start?.();
  // A worker whose script failed will never answer.
  worker.addEventListener?.("error", () =>
    fail("The agent worker could not be started"),
  );

  // A port does not tell the worker when its page is gone. A lock does: the
  // browser releases it with the page, and the worker waits for it. The
  // worker is told the name only once the lock is held.
  const lock = `${LOCK_PREFIX}${crypto.randomUUID()}`;
  const locks = globalThis.navigator?.locks;
  /**
   * Settles once the worker knows how to tell that this page is gone, or at
   * once where there is no way. Tools are offered only after that: a page
   * that left before could never have them withdrawn.
   */
  const known = locks
    ? new Promise<void>((tell) => {
        locks
          .request(lock, () => {
            if (closed) return tell();
            port.postMessage({ type: "alive", lock });
            tell();
            return new Promise<void>((resolve) => {
              release = resolve;
            });
          })
          .catch(() => tell());
      })
    : Promise.resolve();

  const transport: ClientTransport = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(command: Command) {
      if (closed)
        throw new HarnessError("DISCONNECTED", "The client was disconnected");
      // Only a page can ask the browser to keep this origin's data.
      if (command.type === "storage.persist")
        return (await globalThis.navigator?.storage?.persist?.()) ?? false;
      // Tools are offered once the worker can tell that this page is gone.
      if (command.type === "tools.provide" && command.tools.length) {
        await known;
        if (closed)
          throw new HarnessError("DISCONNECTED", "The client was disconnected");
      }
      return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        pending.set(id, { resolve, reject });
        try {
          port.postMessage({ type: "request", id, command });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
  };

  return Object.assign(createClient(transport), {
    disconnect() {
      if (closed) return;
      closed = true;
      try {
        port.postMessage({ type: "bye" });
      } catch {
        // The port is gone already.
      }
      release?.();
      fail("The client was disconnected");
      listeners.clear();
      port.onmessage = null;
      port.close();
    },
  });
}
