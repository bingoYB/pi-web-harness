import { createWebHarness } from "@pi-web/adapter-web";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { anthropicCompatible } from "@pi-web/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import type {
  HostTool,
  ResponseFormat,
  RuntimeOptions,
} from "@pi-web/runtime-host";

interface Extras {
  /** Ways to answer with more than text. The page that wants one brings its code. */
  responseFormats?: ResponseFormat[];
  /** What the offline demo model answers to an input, instead of reading the document. */
  demoReply?: (input: string) => string | undefined;
  /** Keeps the sessions of a page apart from those of the other pages. */
  database?: string;
  /** Whether a tool call runs at once or waits for the user. Default: at once. */
  toolPolicy?: RuntimeOptions["toolPolicy"];
  /** Tools found at run time, such as those of an MCP server. */
  toolSources?: RuntimeOptions["toolSources"];
}

/**
 * Start the harness of the example pages. `readText` is the page's side of
 * the one tool the agent has: it returns the document on screen.
 */
export async function startHarness(
  readText: () => string,
  {
    responseFormats,
    demoReply,
    database = "document",
    toolPolicy,
    toolSources,
  }: Extras = {},
) {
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
    gatewayModel
      ? `pi-web-gateway-${database === "document" ? "demo" : database}`
      : `pi-web-${database}-demo`,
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
            fallback: createDemoModel({ reply: demoReply }),
          }),
        }),
    store,
    tools: [readDocument],
    responseFormats,
    toolPolicy,
    toolSources,
  });
  return { client, gatewayModel };
}
