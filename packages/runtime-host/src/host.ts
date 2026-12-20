import { createMemoryStore } from "@pi-web-harness/persistence";
import {
  HarnessError,
  type HarnessEvent,
  type HostInfo,
  isCommand,
  isThinkingLevel,
  PROTOCOL_VERSION,
  type StorageUsage,
} from "@pi-web-harness/protocol";
import { createConnections } from "./connection.js";
import { modelResolver, providerRegistry } from "./models.js";
import { createRuns } from "./runs.js";
import { createTaskRunner } from "./tasks.js";
import { createToolBridge } from "./tool-bridge.js";
import type { RuntimeHost, RuntimeOptions } from "./types.js";

/** Create the agent runtime: command dispatch, run ownership, persistence and events. */
export function createRuntimeHost(options: RuntimeOptions): RuntimeHost {
  const { thinkingLevel, temperature, maxTurns } = options;
  const invalid = (what: string) => new HarnessError("INVALID_OPTIONS", what);
  if (thinkingLevel !== undefined && !isThinkingLevel(thinkingLevel))
    throw invalid(`Unknown thinking level "${String(thinkingLevel)}"`);
  if (temperature !== undefined && !(temperature >= 0))
    throw invalid("`temperature` must be a number, 0 or more");
  if (maxTurns !== undefined && !(Number.isInteger(maxTurns) && maxTurns > 0))
    throw invalid("`maxTurns` must be a positive integer");
  const store = options.store ?? createMemoryStore();
  const listeners = new Set<(event: HarnessEvent) => void>();
  const resolver = modelResolver(options);
  const registry = providerRegistry(options);
  // Before anything can ask for a model: a registry without a store of its own keeps its data in this one.
  options.models?.attach?.({
    store,
    ...(options.canReach ? { canReach: options.canReach } : {}),
  });
  // Aborted on dispose. Covers work that belongs to no run: model resolution and provider tests.
  const lifetime = new AbortController();
  let disposed = false;
  function publish(event: HarnessEvent) {
    for (const listener of listeners) {
      try {
        // Each listener gets its own copy, so none can change what another sees.
        listener(structuredClone(event));
      } catch (e) {
        console.error("Event subscriber failed", e);
      }
    }
  }
  const bridge = createToolBridge(options, publish);
  /** Runs and tasks in progress. The adapter hears of the first and of the last. */
  let working = 0;
  function work() {
    if (working++ === 0) notify(true);
    let left = false;
    return () => {
      if (left) return;
      left = true;
      if (--working === 0) notify(false);
    };
  }
  function notify(busy: boolean) {
    try {
      options.onBusy?.(busy);
    } catch (e) {
      console.error("onBusy failed", e);
    }
  }
  const runs = createRuns(
    options,
    store,
    resolver,
    publish,
    lifetime.signal,
    bridge,
    work,
  );
  const tasks = createTaskRunner(options, resolver, publish);
  function providers() {
    if (!registry)
      throw new HarnessError(
        "PROVIDERS_UNAVAILABLE",
        "This host has no provider registry",
      );
    return registry;
  }
  /** Tell every client that what it read about providers and models is out of date. */
  function changed<T>(_done: unknown, result?: T): T {
    publish({ kind: "providers.changed" });
    return (result === undefined ? _done : result) as T;
  }
  const info: HostInfo = {
    protocol: [PROTOCOL_VERSION],
    capabilities: [
      "task-progress",
      "approvals",
      "provided-tools",
      "steering",
      "resume",
      "compaction",
      "images",
      "thinking",
      ...(registry ? ["providers"] : []),
      ...(options.tasks?.length ? ["tasks"] : []),
    ],
  };
  const a2ui = options.responseFormats?.find(
    (format) => format.id === "a2ui",
  )?.info;
  if (a2ui) info.a2ui = a2ui;
  if (registry?.providerKinds) info.providerKinds = [...registry.providerKinds];
  const host: RuntimeHost = {
    connect: () => connect(),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async request(c) {
      if (disposed)
        throw new HarnessError("HOST_CLOSED", "Runtime host is closed");
      if (!isCommand(c)) {
        const sent = (c as { v?: unknown } | null)?.v;
        // A client from another release gets an answer it can act on.
        if (typeof sent === "number" && sent !== PROTOCOL_VERSION)
          throw new HarnessError(
            "UNSUPPORTED_VERSION",
            `This host speaks protocol ${PROTOCOL_VERSION}, not ${sent}. Reload the page.`,
          );
        throw new HarnessError("INVALID_COMMAND", "Invalid protocol command");
      }
      switch (c.type) {
        case "hello":
          return info;
        case "session.create":
          return runs.create();
        case "session.get":
          return runs.snapshot(c.sessionId);
        case "session.list":
          return runs.list(c);
        case "session.rename":
          await runs.rename(c.sessionId, c.title.trim());
          return null;
        case "session.delete":
          await runs.remove(c.sessionId);
          return null;
        case "run.start":
        case "run.resume":
          return runs.start(c);
        case "attachment.get":
          return runs.attachment(c.sessionId, c.attachmentId);
        case "run.cancel":
          await runs.cancel(c.runId);
          return null;
        case "memory.put":
          await store.memory.put(c.entry);
          return null;
        case "memory.search":
          return store.memory.search(c.scope, c.query, c.tags);
        case "memory.delete":
          await store.memory.delete(c.scope, c.id);
          return null;
        case "task.list":
          return tasks.list();
        case "task.run": {
          const done = work();
          try {
            return await tasks.run(c);
          } finally {
            done();
          }
        }
        case "task.cancel":
          tasks.cancel(c.id);
          return null;
        case "provider.list":
          return providers().listProviders();
        case "provider.put":
          return changed(await providers().putProvider(c.provider));
        case "provider.delete":
          return changed(await providers().deleteProvider(c.providerId), null);
        case "provider.test":
          // A test that passes may have learned which models the endpoint has.
          return changed(
            await providers().testProvider(
              c.providerId,
              c.modelId,
              lifetime.signal,
            ),
          );
        case "credential.set":
          return changed(
            await providers().setCredential(c.providerId, c.apiKey),
            null,
          );
        case "credential.clear":
          return changed(await providers().clearCredential(c.providerId), null);
        // A host with one fixed model has nothing to choose from, which is not an error.
        case "model.list":
          return (
            registry?.listModels(
              c.providerId,
              c.refresh === true,
              lifetime.signal,
            ) ?? []
          );
        case "model.default":
          return registry?.getDefaultModel() ?? null;
        case "model.setDefault":
          return changed(await providers().setDefaultModel(c.model), null);
        case "storage.usage":
          return storageUsage();
        case "approval.resolve":
          runs.resolveApproval(c);
          return null;
        case "tools.provide":
          bridge.provide(c.providerId, c.tools);
          return null;
        case "tools.result":
          bridge.result(c.invocationId, c.text, c.isError);
          return null;
        case "storage.persist":
          // Without the API the data is best-effort, which is what `false` says.
          return (await globalThis.navigator?.storage?.persist?.()) ?? false;
      }
    },
    async dispose() {
      disposed = true;
      lifetime.abort();
      bridge.dispose();
      await Promise.all([runs.dispose(), tasks.dispose()]);
      listeners.clear();
    },
  };
  const connect = createConnections(host);
  return host;
}

/** What the browser says about the origin's storage. A context without the API reports nothing. */
async function storageUsage(): Promise<StorageUsage> {
  const storage = globalThis.navigator?.storage;
  const estimate = await storage?.estimate?.();
  return {
    ...(estimate?.usage === undefined ? {} : { usage: estimate.usage }),
    ...(estimate?.quota === undefined ? {} : { quota: estimate.quota }),
    persisted: (await storage?.persisted?.()) ?? false,
  };
}
