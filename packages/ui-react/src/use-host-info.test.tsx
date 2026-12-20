import type { HarnessClient } from "@pi-web-harness/client";
import type { HostInfo } from "@pi-web-harness/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderSettings } from "./provider-settings.js";
import { hostInfo, useHostInfo } from "./use-host-info.js";

const INFO: HostInfo = {
  protocol: [2],
  capabilities: ["providers", "steering"],
  providerKinds: ["builtin"],
};

/** A client that counts its `hello`s, and answers them as `answers` says, in turn. */
function counting(...answers: (HostInfo | Error)[]) {
  let asked = 0;
  const client = {
    async hello() {
      const answer = answers[Math.min(asked++, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as HarnessClient;
  return { client, asked: () => asked };
}

function Capabilities({ client }: { client: HarnessClient }) {
  const info = useHostInfo(client);
  return <p>{info ? info.capabilities.join(" ") : "unknown"}</p>;
}

describe("the host's answer to hello", () => {
  it("is asked once per client, however many ask", async () => {
    const { client, asked } = counting(INFO);
    const [first, second] = await Promise.all([
      hostInfo(client),
      hostInfo(client),
    ]);
    expect(await hostInfo(client)).toBe(first);
    expect(second).toBe(first);
    expect(asked()).toBe(1);
    // Another client is another host.
    const other = counting(INFO);
    await hostInfo(other.client);
    expect(other.asked()).toBe(1);
  });

  it("is asked again after a hello that failed", async () => {
    const { client, asked } = counting(new Error("Disconnected"), INFO);
    await expect(hostInfo(client)).rejects.toThrow("Disconnected");
    expect(await hostInfo(client)).toBe(INFO);
    expect(await hostInfo(client)).toBe(INFO);
    expect(asked()).toBe(2);
  });

  it("is there at once for a component that mounts after it arrived", async () => {
    const { client } = counting(INFO);
    expect(renderToStaticMarkup(<Capabilities client={client} />)).toBe(
      "<p>unknown</p>",
    );
    await hostInfo(client);
    expect(renderToStaticMarkup(<Capabilities client={client} />)).toBe(
      "<p>providers steering</p>",
    );
    // So the settings know at once that this host takes no endpoint by URL.
    expect(
      renderToStaticMarkup(<ProviderSettings client={client} />),
    ).not.toContain('data-testid="provider-add"');
  });
});
