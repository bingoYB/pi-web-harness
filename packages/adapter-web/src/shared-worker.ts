import { createClient, type HarnessClient } from "@pi-web/client";
import { createIndexedDBStore } from "@pi-web/persistence";
import type { Command } from "@pi-web/protocol";
import { createRuntimeHost, type RuntimeOptions } from "@pi-web/runtime-host";
import { LOCK_PREFIX, type PortLike, record } from "./worker-wire.js";

export type SharedWorkerHostOptions = RuntimeOptions & {
  /** The IndexedDB database of sessions, providers and keys. Default `"pi-web-harness"`. */
  databaseName?: string;
};

/** The host in a SharedWorker. */
export interface SharedWorkerHost {
  /** The same SDK that pages use, bound to this host, for work the worker starts itself. */
  client: HarnessClient;
  /** Close every page's port and stop the host. */
  dispose(): Promise<void>;
}

/** The part of a SharedWorker's global scope this needs. */
interface Scope {
  onconnect: ((event: { ports: readonly PortLike[] }) => void) | null;
}

/**
 * Run the host in a SharedWorker, one for every tab of the origin. Call it at
 * the top level of the worker's script. Pages connect with
 * `connectSharedWorker`.
 *
 * A run belongs to the worker, not to the tab that started it, so it goes on
 * for as long as any tab of the application is open. The worker has no DOM: a
 * tool that needs the page is one a page provides, with
 * `client.tools.provide`.
 */
export function startSharedWorkerHost(
  options: SharedWorkerHostOptions,
  scope: Scope = globalThis as unknown as Scope,
): SharedWorkerHost {
  const { databaseName, ...hostOptions } = options;
  const host = createRuntimeHost({
    ...hostOptions,
    store: options.store ?? createIndexedDBStore(databaseName),
  });
  /** Every page's port, and how to let it go. */
  const ports = new Map<PortLike, () => void>();

  function attach(port: PortLike) {
    // The host's rules for one client: which events reach it, which tools it owns.
    const connection = host.connect();
    const post = (message: unknown) => {
      if (!ports.has(port)) return;
      try {
        port.postMessage(message);
      } catch {
        detach();
      }
    };
    ports.set(port, detach);
    connection.subscribe((event) => post({ type: "event", event }));

    function detach() {
      if (!ports.delete(port)) return;
      port.onmessage = null;
      // What the page provided, and what it was waiting for, goes with it. Its runs do not.
      connection.close();
      try {
        port.close();
      } catch {
        // Already closed.
      }
    }

    async function serve(id: string, command: Command) {
      try {
        // The host checks the command, and tells a page from another release so.
        post({ type: "result", id, value: await connection.request(command) });
      } catch (error) {
        post({
          type: "failure",
          id,
          code:
            record(error) && typeof error.code === "string"
              ? error.code
              : "HOST_ERROR",
          message:
            error instanceof Error ? error.message : "Host request failed",
        });
      }
    }

    port.onmessage = ({ data }: { data: unknown }) => {
      if (!record(data)) return;
      if (data.type === "bye") return detach();
      if (data.type === "alive") {
        // A port does not say when its page is gone. The page holds a lock
        // for as long as it lives, so getting that lock here means it has left.
        if (typeof data.lock === "string" && data.lock.startsWith(LOCK_PREFIX))
          void globalThis.navigator?.locks
            ?.request(data.lock, () => detach())
            .catch(() => undefined);
        return;
      }
      if (data.type === "request" && typeof data.id === "string")
        void serve(data.id, data.command as Command);
    };
    port.start?.();
  }

  scope.onconnect = (event) => {
    for (const port of event.ports) attach(port);
  };
  return {
    client: createClient(host),
    async dispose() {
      scope.onconnect = null;
      for (const detach of [...ports.values()]) detach();
      await host.dispose();
    },
  };
}
