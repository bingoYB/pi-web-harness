import type { HarnessClient } from "@pi-web-harness/client";
import type { HostInfo, ProviderKind } from "@pi-web-harness/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { offeredKinds, ProviderSettings } from "./provider-settings.js";

/** A client whose host answers `hello` with `fields`, and nothing else. */
function hostThatSays(fields: Partial<HostInfo> = {}) {
  const info: HostInfo = {
    protocol: [2],
    capabilities: ["providers"],
    ...fields,
  };
  return { hello: async () => info } as unknown as HarnessClient;
}

describe("the kinds of endpoint the settings offer", () => {
  it("are the ones the host reports, without built-in providers", async () => {
    const client = hostThatSays({
      // A newer host may report a kind this build does not know.
      providerKinds: [
        "builtin",
        "openai-responses",
        "google-genai" as ProviderKind,
      ],
    });
    expect(offeredKinds(undefined, await client.hello())).toEqual([
      "openai-responses",
      // A kind this build has no name for is offered too, under its own.
      "google-genai",
    ]);
  });

  it("are both compatible kinds at a host that does not say", async () => {
    expect(offeredKinds(undefined, await hostThatSays().hello())).toEqual([
      "openai-compatible",
      "anthropic-compatible",
    ]);
    // Nor until it answered.
    expect(offeredKinds(undefined, null)).toEqual([
      "openai-compatible",
      "anthropic-compatible",
    ]);
  });

  it("are none at a host that takes built-in providers only", async () => {
    const client = hostThatSays({ providerKinds: ["builtin"] });
    expect(offeredKinds(undefined, await client.hello())).toEqual([]);
  });

  it("are the application's, when it passes them", async () => {
    const client = hostThatSays({
      providerKinds: ["openai-compatible", "azure-openai"],
    });
    expect(offeredKinds(["azure-openai"], await client.hello())).toEqual([
      "azure-openai",
    ]);
  });

  it("leave no button to add a provider when there are none", () => {
    const page = (kinds?: []) =>
      renderToStaticMarkup(
        <ProviderSettings client={hostThatSays()} kinds={kinds} />,
      );
    expect(page()).toContain('data-testid="provider-add"');
    expect(page([])).not.toContain('data-testid="provider-add"');
  });
});
