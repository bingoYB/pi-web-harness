import { createIndexedDBStore } from "@pi-web/persistence";
import { isCommand } from "@pi-web/protocol";
import { createRuntimeHost } from "@pi-web/runtime-host";
import { PORT_NAME, record } from "./wire.js";

export type ExtensionHostOptions = Parameters<typeof createRuntimeHost>[0] & {
  databaseName?: string;
};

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
    if (sender?.id !== chrome.runtime.id || !sender.url?.startsWith(extensionRoot)) {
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
    const unsubscribe = host.subscribe(event => post({ type: "event", event }));

    function detach() {
      ports.delete(port);
      unsubscribe();
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(detach);
    }

    async function onMessage(message: unknown) {
      if (!record(message) || message.type !== "request" || typeof message.id !== "string") return;
      const { id, command } = message;
      if (!isCommand(command)) {
        post({ type: "failure", id, code: "INVALID_COMMAND", message: "Invalid SDK command" });
        return;
      }
      try {
        const value = await host.request(command);
        post({ type: "result", id, value });
      } catch (error) {
        post({ type: "failure", id,
          code: record(error) && typeof error.code === "string" ? error.code : "HOST_ERROR",
          message: error instanceof Error ? error.message : "Host request failed" });
      }
    }
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(detach);
  }

  chrome.runtime.onConnect.addListener(attach);
  return {
    async dispose() {
      chrome.runtime.onConnect.removeListener(attach);
      for (const port of ports) port.disconnect();
      ports.clear();
      await host.dispose();
    },
  };
}
