import { createClient, type HarnessClient } from "@pi-web-harness/client";
import {
  type ClientTransport,
  type Command,
  connectWire,
  HarnessError,
} from "@pi-web-harness/protocol";
import { LOCK_PREFIX, type PortLike } from "./worker-wire.js";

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
  const wire = connectWire((message) => port.postMessage(message));
  let closed = false;
  /** Lets go of the lock that tells the worker this page is alive. */
  let release: (() => void) | undefined;

  port.onmessage = ({ data }: { data: unknown }) => wire.receive(data);
  port.start?.();
  // A worker whose script failed will never answer.
  worker.addEventListener?.("error", () =>
    wire.disconnected("The agent worker could not be started"),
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
    subscribe: wire.subscribe,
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
      return wire.request(command);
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
      wire.disconnected("The client was disconnected");
      port.onmessage = null;
      port.close();
    },
  });
}
