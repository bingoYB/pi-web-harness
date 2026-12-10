import { createWebHarness } from "@pi-web/adapter-web";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { anthropicCompatible } from "@pi-web/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import type { HostTool } from "@pi-web/runtime-host";

/**
 * Start the harness of the example pages. `readText` is the page's side of
 * the one tool the agent has: it returns the document on screen.
 */
export async function startHarness(readText: () => string) {
  const readDocument: HostTool = {
    name: "read_document",
    label: "读取编辑器文档",
    description: "Read the current editor document.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: readText() }], details: null };
    },
  };
  // `?model=` switches to gateway mode: one fixed model behind the application's own backend.
  const gatewayModel = new URLSearchParams(location.search).get("model");
  const store = createIndexedDBStore(
    gatewayModel ? "pi-web-gateway-demo" : "pi-web-document-demo",
  );
  const { client } = await createWebHarness({
    ...(gatewayModel
      ? (await import("./gateway-model")).createGatewayModel(
          gatewayModel,
          location.origin,
        )
      : {
          // Direct mode: the user adds providers in the chat's settings, and requests go straight to them.
          models: createProviderRegistry({
            store,
            kinds: [openAICompatible, anthropicCompatible],
            // Runs until the user picks a model, so the example works offline.
            fallback: createDemoModel(),
          }),
        }),
    store,
    tools: [readDocument],
  });
  return { client, gatewayModel };
}
