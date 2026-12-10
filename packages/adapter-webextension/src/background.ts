import { createClient } from "@pi-web/client";
import { createIndexedDBStore } from "@pi-web/persistence";
import { type Command, isCommand, PROTOCOL_VERSION } from "@pi-web/protocol";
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
    // Task invocations this page is still waiting for.
    const tasks = new Set<string>();
    const unsubscribe = host.subscribe((event) => {
      // A task's progress goes to the page that started it.
      if ("taskId" in event && !tasks.has(event.taskId)) return;
      post({ type: "event", event });
    });

    function detach() {
      ports.delete(port);
      unsubscribe();
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(detach);
      // A task result has nowhere to go once its page is gone, so stop paying for it.
      for (const id of tasks)
        void host
          .request({ v: PROTOCOL_VERSION, type: "task.cancel", id })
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
      const { id } = message;
      // The host checks the command, and tells a page from another release so.
      const command = message.command as Command;
      const task =
        isCommand(command) && command.type === "task.run"
          ? command.id
          : undefined;
      if (task) tasks.add(task);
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
        if (task) tasks.delete(task);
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
