import {
  type ClientTool,
  provideTools,
  type StopProviding,
} from "@pi-web/client";
import {
  type ClientTransport,
  HarnessError,
  type HarnessEvent,
  isHarnessEvent,
} from "@pi-web/protocol";
import { INVITE, record, TOOLS_PORT } from "./wire.js";

export type { ClientTool } from "@pi-web/client";

/**
 * Offer tools from a content script, which is the one place that can read the
 * page's DOM. Call it once when the script loads. Returns the function that
 * stops it.
 *
 * Nothing is connected until the background asks, which it does when a run
 * starts while this tab is in front, so the script does not keep the service
 * worker awake. The connection carries tool provision only: the background
 * refuses every other command, and sends no session or setting here.
 *
 * What a tool returns is page content. The model reads it, and a page can be
 * written to mislead a model, so keep to tools that read, and let the host ask
 * the user before it runs one.
 */
export function provideContentTools(tools: ClientTool[]) {
  const listeners = new Set<(event: HarnessEvent) => void>();
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  let port: chrome.runtime.Port | undefined;
  let provision: StopProviding | undefined;

  function drop() {
    port = undefined;
    // The background forgets the tools with the connection. Stop quietly.
    provision?.();
    provision = undefined;
    const error = new HarnessError("DISCONNECTED", "The extension is asleep");
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }

  const transport: ClientTransport = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    request(command) {
      return new Promise((resolve, reject) => {
        // Never connect to answer: only an invitation opens the port.
        if (!port)
          return reject(
            new HarnessError("DISCONNECTED", "The extension is asleep"),
          );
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

  function offer() {
    if (port && provision) return provision.ready;
    const next = chrome.runtime.connect({ name: TOOLS_PORT });
    port = next;
    next.onMessage.addListener((message: unknown) => {
      if (port !== next || !record(message)) return;
      if (message.type === "event") {
        if (isHarnessEvent(message.event))
          for (const listener of listeners) listener(message.event);
        return;
      }
      const call =
        typeof message.id === "string" ? pending.get(message.id) : undefined;
      if (!call || typeof message.id !== "string") return;
      pending.delete(message.id);
      if (message.type === "result") call.resolve(message.value);
      else
        call.reject(
          new HarnessError(String(message.code), String(message.message)),
        );
    });
    next.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === next) drop();
    });
    provision = provideTools(transport, tools);
    return provision.ready;
  }

  const onInvite = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (offered: boolean) => void,
  ) => {
    // Only this extension's own background invites.
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      !record(message) ||
      message.type !== INVITE
    )
      return;
    offer().then(
      () => respond(true),
      () => respond(false),
    );
    // The answer comes later.
    return true;
  };
  chrome.runtime.onMessage.addListener(onInvite);
  return () => {
    chrome.runtime.onMessage.removeListener(onInvite);
    const current = port;
    provision?.();
    drop();
    current?.disconnect();
  };
}
