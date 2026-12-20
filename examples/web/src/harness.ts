import { createWebHarness } from "@pi-web-harness/adapter-web";
import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { azureOpenAI } from "@pi-web-harness/model-pi-ai/azure-openai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";
import { openAIResponses } from "@pi-web-harness/model-pi-ai/openai-responses";
import type {
  HostTool,
  ResponseFormat,
  RuntimeOptions,
} from "@pi-web-harness/runtime-host";

export interface HarnessOptions {
  /** The host's own tools. */
  tools?: HostTool[];
  /** Ways to answer with more than text. The page that wants one brings its code. */
  responseFormats?: ResponseFormat[];
  /** What the offline demo model answers to an input, instead of calling the first tool. */
  demoReply?: (input: string) => string | undefined;
  /** A model of the page's own for when no provider is set, instead of the demo model. */
  demoModel?: ReturnType<typeof createDemoModel>;
  /** Keeps the sessions of a page apart from those of the other pages. */
  database?: string;
  systemPrompt?: string;
  /** Whether a tool call runs at once or waits for the user. Default: at once. */
  toolPolicy?: RuntimeOptions["toolPolicy"];
  /** Tools found at run time, such as those of an MCP server. */
  toolSources?: RuntimeOptions["toolSources"];
  /** What the question before a tool call says about the call. */
  approvalPrompt?: RuntimeOptions["approvalPrompt"];
  /** How long a question waits before the host answers no. Default: no limit. */
  approvalTimeoutMs?: RuntimeOptions["approvalTimeoutMs"];
}

/**
 * The one tool of the integration pages: it reads the document on screen.
 * `?slow=5000` makes reading take that long, to see what a tool call that is
 * cut off in the middle looks like. Reload the page meanwhile.
 */
export function documentTool(readText: () => string): HostTool {
  const slow = Number(new URLSearchParams(location.search).get("slow")) || 0;
  return {
    name: "read_document",
    label: "读取编辑器文档",
    description: "Read the current editor document.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    // The page's card shows the counts. The model reads the text.
    shareDetails: true,
    async execute() {
      if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
      const text = readText();
      return {
        content: [{ type: "text", text }],
        details: { characters: text.length, lines: text.split("\n").length },
      };
    },
  };
}

/** Start the harness of one of the example's pages. */
export async function startHarness({
  tools = [],
  responseFormats,
  demoReply,
  demoModel,
  database = "document",
  systemPrompt,
  toolPolicy,
  toolSources,
  approvalPrompt,
  approvalTimeoutMs,
}: HarnessOptions = {}) {
  const query = new URLSearchParams(location.search);
  // `?model=` switches to gateway mode: one fixed model behind the application's own backend.
  const gatewayModel = query.get("model");
  // `?context=400` pretends the model reads that many tokens, to see a long
  // conversation being summarized without writing a long conversation.
  const contextWindow = Number(query.get("context")) || undefined;
  const { client } = createWebHarness({
    databaseName: gatewayModel
      ? `pi-web-gateway-${database === "document" ? "demo" : database}`
      : `pi-web-${database}-demo`,
    ...(gatewayModel
      ? (await import("./gateway-model")).createGatewayModel(
          gatewayModel,
          location.origin,
        )
      : {
          // Direct mode: the user adds providers in the chat's settings, and
          // requests go straight to them. The registry keeps them in the harness's database.
          models: createProviderRegistry({
            // Each kind's API loads on first use, so the ones nobody picks cost nothing.
            kinds: [
              openAICompatible,
              anthropicCompatible,
              openAIResponses,
              azureOpenAI,
            ],
            // Runs until the user picks a model, so the example works offline.
            fallback:
              demoModel ??
              createDemoModel({
                reply: (input) =>
                  demoReply?.(input) ??
                  // The demo model also plays the model that summarizes a long conversation.
                  (input.includes("<conversation>")
                    ? "演示摘要：用户此前提过问题，助手读取了当前文档并摘录了内容。"
                    : undefined),
              }),
          }),
        }),
    systemPrompt,
    tools,
    responseFormats,
    toolPolicy,
    toolSources,
    approvalPrompt,
    approvalTimeoutMs,
    ...(contextWindow ? { compaction: { contextWindow } } : {}),
  });
  return { client, gatewayModel };
}
