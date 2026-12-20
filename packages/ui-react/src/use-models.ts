import type { HarnessClient } from "@pi-web-harness/client";
import {
  HarnessError,
  type ModelInfo,
  type ModelRef,
  type ProviderInfo,
} from "@pi-web-harness/protocol";
import { useCallback, useEffect, useState } from "react";
import { messageOf } from "./use-session.js";

// The hooks of one client share their reloads: a change one component makes shows in the others at once.
const watchers = new WeakMap<HarnessClient, Set<() => void>>();

/** Make every provider and model hook of this client load again. */
export function invalidateModels(client: HarnessClient) {
  for (const reload of watchers.get(client) ?? []) reload();
}

/**
 * Load a list from the host, and load it again when the host says that
 * providers changed, when a component reports a change, or when the page
 * regains focus. The first covers settings edited in another tab or in an
 * extension's options page.
 */
function useHostList<T>(client: HarnessClient, load: () => Promise<T[]>) {
  const [items, setItems] = useState<T[]>([]);
  const [status, setStatus] = useState<
    "loading" | "ready" | "unavailable" | "error"
  >("loading");
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      setItems(await load());
      setStatus("ready");
      setError("");
    } catch (reason) {
      const unavailable =
        reason instanceof HarnessError &&
        reason.code === "PROVIDERS_UNAVAILABLE";
      setItems([]);
      setStatus(unavailable ? "unavailable" : "error");
      setError(unavailable ? "" : messageOf(reason));
    }
  }, [load]);
  useEffect(() => {
    let active = true;
    const run = () => {
      if (active) void reload();
    };
    const set = watchers.get(client) ?? new Set();
    watchers.set(client, set);
    set.add(run);
    window.addEventListener("focus", run);
    const off = client.subscribe((event) => {
      if (event.kind === "providers.changed") run();
    });
    run();
    return () => {
      active = false;
      set.delete(run);
      window.removeEventListener("focus", run);
      off();
    };
  }, [client, reload]);
  return { items, status, error, reload };
}

/**
 * The providers the user configured. `status` is `"unavailable"` on a host
 * that runs one fixed model and has nothing to configure.
 */
export function useProviders(client: HarnessClient) {
  const load = useCallback(() => client.providers.list(), [client]);
  const { items, ...state } = useHostList<ProviderInfo>(client, load);
  return { providers: items, ...state };
}

/** The models a run can name, and which of them is the default. */
export function useModels(client: HarnessClient) {
  const load = useCallback(() => client.models.list(), [client]);
  const { items, ...state } = useHostList<ModelInfo>(client, load);
  const chosen = items.find((model) => model.isDefault);
  const defaultModel: ModelRef | null = chosen
    ? { providerId: chosen.providerId, modelId: chosen.id }
    : null;
  return { models: items, defaultModel, ...state };
}

/** A model reference as one string, for form controls. Provider ids contain no slash. */
export const modelKey = (ref: ModelRef) => `${ref.providerId}/${ref.modelId}`;

export function parseModelKey(key: string): ModelRef | undefined {
  const at = key.indexOf("/");
  if (at < 1 || at === key.length - 1) return undefined;
  return { providerId: key.slice(0, at), modelId: key.slice(at + 1) };
}
