import { createClient } from "@pi-web/client";
import { createIndexedDBStore } from "@pi-web/persistence";
import { isCommand } from "@pi-web/protocol";
import { createRuntimeHost } from "@pi-web/runtime-host";
import { endpointPattern, PORT_NAME, record } from "./wire.js";

export type ExtensionHostOptions = Parameters<typeof createRuntimeHost>[0] & {
  databaseName?: string;
};

/**
 * Whether the extension may call an endpoint. Pass it to a provider registry
 * as `canReach`, so that a failed connection test can name a missing permission.
 */
export function hasEndpointPermission(url: string): Promise<boolean> {
  return chrome.permissions.contains({ origins: [endpointPattern(url)] });
}

/** Register synchronously at the service worker's top level so Chrome can wake it. */
export function startExtensionHost(options: ExtensionHostOptions) {
  const { databaseName, ...hostOptions } = options;
  const host = createRuntimeHost({
    ...hostOptions,
    store: options.store ?? createIndexedDBStore(databaseName),
  });
  const ports = new Set<chrome.runtime.Port>();
  const extensionRoot = chrome.runtime.getURL("");

  function attach(port: chrome.runtime.Port) {
    if (port.name !== PORT_NAME) return;
    const sender = port.sender;
    if (
      sender?.id !== chrome.runtime.id ||
      !sender.url?.startsWith(extensionRoot)
    ) {
      port.disconnect();
      return;
    }

    ports.add(port);
    const post = (message: unknown) => {
      if (!ports.has(port)) return;
      try {
        port.postMessage(message);
      } catch {
        // A panel may close between a persisted write and its notification.
        detach();
      }
    };
    const unsubscribe = host.subscribe((event) =>
      post({ type: "event", event }),
    );
    // Task invocations this page is still waiting for.
    const tasks = new Set<string>();

    function detach() {
      ports.delete(port);
      unsubscribe();
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(detach);
      // A task result has nowhere to go once its page is gone, so stop paying for it.
      for (const id of tasks)
        void host
          .request({ v: 1, type: "task.cancel", id })
          .catch(() => undefined);
      tasks.clear();
    }

    async function onMessage(message: unknown) {
      if (
        !record(message) ||
        message.type !== "request" ||
        typeof message.id !== "string"
      )
        return;
      const { id, command } = message;
      if (!isCommand(command)) {
        post({
          type: "failure",
          id,
          code: "INVALID_COMMAND",
          message: "Invalid SDK command",
        });
        return;
      }
      if (command.type === "task.run") tasks.add(command.id);
      try {
        const value = await host.request(command);
        post({ type: "result", id, value });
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
      } finally {
        if (command.type === "task.run") tasks.delete(command.id);
      }
    }
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(detach);
  }

  chrome.runtime.onConnect.addListener(attach);
  return {
    /** The same SDK that pages use, bound to this host, for work the worker starts itself. */
    client: createClient(host),
    async dispose() {
      chrome.runtime.onConnect.removeListener(attach);
      for (const port of ports) port.disconnect();
      ports.clear();
      await host.dispose();
    },
  };
}
