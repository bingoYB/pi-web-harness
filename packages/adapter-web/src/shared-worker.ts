import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createIndexedDBStore } from "@pi-web-harness/persistence";
import { serveWire } from "@pi-web-harness/protocol";
import {
  createRuntimeHost,
  type RuntimeOptions,
} from "@pi-web-harness/runtime-host";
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
    const wire = serveWire(connection, (message) => {
      try {
        port.postMessage(message);
      } catch {
        detach();
      }
    });
    ports.set(port, detach);

    function detach() {
      if (!ports.delete(port)) return;
      port.onmessage = null;
      wire.close();
      // What the page provided, and what it was waiting for, goes with it. Its runs do not.
      connection.close();
      try {
        port.close();
      } catch {
        // Already closed.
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
      wire.receive(data);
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
