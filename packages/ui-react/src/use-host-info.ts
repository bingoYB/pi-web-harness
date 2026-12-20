import type { HarnessClient } from "@pi-web-harness/client";
import type { HostInfo } from "@pi-web-harness/protocol";
import { useEffect, useState } from "react";

/** The `hello` of each client, and its answer once there is one. */
const asked = new WeakMap<
  HarnessClient,
  { answer: Promise<HostInfo>; info?: HostInfo }
>();

/**
 * The host's answer to `hello`. Every hook of one client shares one, so a
 * chat asks once however many parts of it need to know. A failed one is
 * asked again next time.
 */
export function hostInfo(client: HarnessClient): Promise<HostInfo> {
  const known = asked.get(client);
  if (known) return known.answer;
  const entry: { answer: Promise<HostInfo>; info?: HostInfo } = {
    answer: client.hello().then(
      (info) => {
        entry.info = info;
        return info;
      },
      (reason: unknown) => {
        if (asked.get(client) === entry) asked.delete(client);
        throw reason;
      },
    ),
  };
  asked.set(client, entry);
  return entry.answer;
}

/**
 * What the host supports. Null until it answered, and on a host that could
 * not say. A component that mounts after the answer has it at once.
 */
export function useHostInfo(client: HarnessClient) {
  const [state, setState] = useState<{
    client: HarnessClient;
    info: HostInfo | null;
  }>(() => ({ client, info: asked.get(client)?.info ?? null }));
  useEffect(() => {
    let active = true;
    hostInfo(client)
      .then((info) => {
        if (active) setState({ client, info });
      })
      // A host that cannot say is treated as one without optional features.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  // Another client is another host: nothing of the last one's answer applies.
  return state.client === client
    ? state.info
    : (asked.get(client)?.info ?? null);
}
