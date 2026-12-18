import type { HarnessClient } from "@pi-web/client";
import type { HostInfo } from "@pi-web/protocol";
import { useEffect, useState } from "react";

/** What the host supports. Null until it answered. */
export function useHostInfo(client: HarnessClient) {
  const [info, setInfo] = useState<HostInfo | null>(null);
  useEffect(() => {
    let active = true;
    setInfo(null);
    client
      .hello()
      .then((answer) => {
        if (active) setInfo(answer);
      })
      // A host that cannot say is treated as one without optional features.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client]);
  return info;
}
