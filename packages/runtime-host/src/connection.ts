import {
  type ClientTransport,
  type Command,
  HarnessError,
  type HarnessEvent,
  isCommand,
  PROTOCOL_VERSION,
} from "@pi-web-harness/protocol";
import type { HostConnection } from "./types.js";

/**
 * The rules for clients that reach a host through a channel, one connection
 * each: who gets which event, who owns which tools, and what goes when a
 * client goes. `host` is the host itself, which every connection shares.
 */
export function createConnections(host: ClientTransport) {
  /** Which connection provides the tools of a provider. An invocation goes to that one only. */
  const owners = new Map<string, symbol>();
  const quietly = (command: Command) =>
    void host.request(command).catch(() => undefined);
  const withdraw = (providerId: string) =>
    quietly({
      v: PROTOCOL_VERSION,
      type: "tools.provide",
      providerId,
      tools: [],
    });

  return function connect(): HostConnection {
    const self = Symbol("connection");
    let open = true;
    /** Task invocations this connection started and still waits for. */
    const tasks = new Set<string>();
    const subscriptions = new Set<() => void>();

    /** Whether an event is meant for this connection. */
    function receives(event: HarnessEvent) {
      if ("providerId" in event) return owners.get(event.providerId) === self;
      if ("taskId" in event) return tasks.has(event.taskId);
      return true;
    }

    return {
      async request(command) {
        if (!open)
          throw new HarnessError("DISCONNECTED", "This connection is closed");
        // The host checks the command itself, and tells a client from another release so.
        const known = isCommand(command) ? command : undefined;
        const provides = known?.type === "tools.provide" ? known : undefined;
        const task = known?.type === "task.run" ? known.id : undefined;
        if (provides) {
          const owner = owners.get(provides.providerId);
          if (owner && owner !== self)
            throw new HarnessError(
              "FORBIDDEN",
              "Another connection provides these tools",
            );
        }
        if (task) tasks.add(task);
        try {
          const value = await host.request(command);
          if (provides) {
            const { providerId, tools } = provides;
            if (!open) {
              // Accepted after the client left: nothing would answer an invocation.
              if (tools.length && !owners.has(providerId)) withdraw(providerId);
            } else if (tools.length) owners.set(providerId, self);
            else if (owners.get(providerId) === self) owners.delete(providerId);
          }
          return value;
        } finally {
          if (task) tasks.delete(task);
        }
      },
      subscribe(listener) {
        if (!open) return () => undefined;
        const off = host.subscribe((event) => {
          if (receives(event)) listener(event);
        });
        subscriptions.add(off);
        return () => {
          subscriptions.delete(off);
          off();
        };
      },
      close() {
        if (!open) return;
        open = false;
        for (const off of subscriptions) off();
        subscriptions.clear();
        // What the client provided, and what it was waiting for, goes with it. Its runs do not.
        for (const [providerId, owner] of [...owners])
          if (owner === self) {
            owners.delete(providerId);
            withdraw(providerId);
          }
        for (const id of tasks)
          quietly({ v: PROTOCOL_VERSION, type: "task.cancel", id });
        tasks.clear();
      },
    };
  };
}
