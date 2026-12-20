import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createIndexedDBStore } from "@pi-web-harness/persistence";
import {
  type ClientTransport,
  HarnessError,
  type HarnessEvent,
  isCommand,
  isHarnessEvent,
  PROTOCOL_VERSION,
} from "@pi-web-harness/protocol";
import {
  createRuntimeHost,
  type RuntimeOptions,
} from "@pi-web-harness/runtime-host";

export type WebHarnessOptions = RuntimeOptions & {
  /**
   * The IndexedDB database of sessions, providers and keys. Tabs using this
   * database also share run notifications and cancellation. Defaults to the
   * name of `store` when one is passed, and to `"pi-web-harness"` otherwise.
   */
  databaseName?: string;
};

/** The host of one tab, and the client that talks to it. */
export interface WebHarness {
  client: HarnessClient;
  /** Stop the host and the runs it carries out. The client then fails with `DISPOSED`. */
  dispose(): Promise<void>;
}

/**
 * Run the host in the page, with every other tab that opens the same
 * database as a peer. Throws `WEB_LOCKS_REQUIRED` outside a secure context,
 * and `INVALID_OPTIONS` for options the host refuses.
 */
export function createWebHarness(options: WebHarnessOptions): WebHarness {
  const {
    databaseName = options.store?.name ?? "pi-web-harness",
    ...hostOptions
  } = options;
  if (!navigator.locks) {
    throw new HarnessError(
      "WEB_LOCKS_REQUIRED",
      "The web harness needs Web Locks. Use HTTPS or localhost.",
    );
  }
  const host = createRuntimeHost({
    ...hostOptions,
    store: options.store ?? createIndexedDBStore(databaseName),
  });
  // Named for the protocol version, so that a tab running another release is not sent events it cannot read.
  const channel = new BroadcastChannel(
    `pi-web/v${PROTOCOL_VERSION}/${databaseName}`,
  );
  const listeners = new Set<(event: HarnessEvent) => void>();
  const cancellations = new Map<string, (ok: boolean) => void>();
  let disposed = false;

  function emit(event: HarnessEvent) {
    for (const listener of listeners) listener(event);
  }
  const off = host.subscribe((event) => {
    // Other tabs follow sessions and settings. A task's progress concerns the
    // tab that started it, and a tool invocation the client in this tab that provides the tool.
    if (!("taskId" in event) && !("providerId" in event))
      channel.postMessage({ type: "event", event });
    emit(event);
  });
  channel.onmessage = async ({ data }: MessageEvent<unknown>) => {
    if (typeof data !== "object" || data === null || !("type" in data)) return;
    if (
      data.type === "event" &&
      "event" in data &&
      isHarnessEvent(data.event) &&
      !("taskId" in data.event) &&
      !("providerId" in data.event)
    ) {
      emit(data.event);
      return;
    }
    if (!("id" in data) || typeof data.id !== "string") return;
    if (data.type === "cancelled") {
      cancellations.get(data.id)?.(true);
    } else if (
      data.type === "cancel" &&
      "runId" in data &&
      typeof data.runId === "string"
    ) {
      try {
        await host.request({
          v: PROTOCOL_VERSION,
          type: "run.cancel",
          runId: data.runId,
        });
        if (!disposed) channel.postMessage({ type: "cancelled", id: data.id });
      } catch {
        // Only the owner acknowledges a cancellation. Other tabs keep listening.
      }
    } else if (
      data.type === "approve" &&
      "command" in data &&
      isCommand(data.command) &&
      data.command.type === "approval.resolve"
    ) {
      try {
        await host.request(data.command);
        if (!disposed) channel.postMessage({ type: "cancelled", id: data.id });
      } catch {
        // Only the tab whose run waits for the answer acknowledges it.
      }
    }
  };

  const transport: ClientTransport = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(command) {
      if (disposed)
        throw new HarnessError("DISPOSED", "The web harness is closed");
      try {
        return await host.request(command);
      } catch (error) {
        // Two commands concern a run that another tab may own: that tab carries them out.
        const elsewhere =
          error instanceof HarnessError &&
          ((command.type === "run.cancel" && error.code === "NOT_OWNER") ||
            (command.type === "approval.resolve" &&
              error.code === "APPROVAL_NOT_FOUND"));
        if (!elsewhere) throw error;
        const id = crypto.randomUUID();
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => finish(false), 5000);
          function finish(ok: boolean) {
            clearTimeout(timeout);
            cancellations.delete(id);
            if (ok) resolve();
            else
              reject(
                new HarnessError(
                  "OWNER_UNAVAILABLE",
                  "The tab running this agent did not answer",
                ),
              );
          }
          cancellations.set(id, finish);
          channel.postMessage(
            command.type === "run.cancel"
              ? { type: "cancel", id, runId: command.runId }
              : { type: "approve", id, command },
          );
        });
      }
    },
  };

  return {
    client: createClient(transport),
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        await host.dispose();
      } finally {
        off();
        channel.close();
        listeners.clear();
        for (const finish of cancellations.values()) finish(false);
      }
    },
  };
}
