import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";
import type { RuntimeOptions } from "@pi-web-harness/runtime-host";

/** What the offline demo model answers on this page. */
function reply(input: string) {
  // The answer to a tool result, and a request for the document: the model's own way.
  if (!input || input.includes("文档")) return undefined;
  // An answer that takes a few seconds, to try what a run survives.
  if (input.includes("慢"))
    return {
      text: `${Array.from({ length: 300 }, (_, i) => i + 1).join(" ")} 数完了。`,
      tokensPerSecond: 25,
    };
  return `收到：${input}`;
}

/**
 * The host's options, for the worker and for the page that has to run the
 * host itself where SharedWorker does not exist. Both open the same database.
 */
export function hostOptions(): RuntimeOptions & { databaseName: string } {
  return {
    databaseName: "pi-web-shared-demo",
    // Keeps the providers the user adds in the host's database.
    models: createProviderRegistry({
      kinds: [openAICompatible, anthropicCompatible],
      // Runs until the user picks a model, so the example works offline.
      fallback: createDemoModel({ reply }),
    }),
    // The page's own tool reads what the user is looking at. It may run without a question.
    toolPolicy: ({ tool }) => (tool === "read_document" ? "auto" : undefined),
  };
}
