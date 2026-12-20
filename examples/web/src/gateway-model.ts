import { createModels, createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createPiModel } from "@pi-web-harness/model-pi-ai";

/** The host's backend issues short-lived credentials scoped to its own gateway. */
export function createGatewayModel(modelId: string, origin: string) {
  const baseUrl = new URL("/api/agent/v1", origin).href;
  const models = createModels();
  const provider = "app-gateway";
  models.setProvider(
    createProvider({
      id: provider,
      baseUrl,
      api: openAICompletionsApi(),
      models: [
        {
          id: modelId,
          name: modelId,
          provider,
          baseUrl,
          api: "openai-completions",
          input: ["text"],
          reasoning: false,
          contextWindow: 16384,
          maxTokens: 2048,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
      auth: {
        apiKey: {
          name: "Application session",
          async resolve({ signal }) {
            const response = await fetch(new URL("/api/agent/token", origin), {
              method: "POST",
              credentials: "same-origin",
              signal,
            });
            if (!response.ok)
              throw new Error(`获取模型访问凭证失败 (HTTP ${response.status})`);
            const { token } = await response.json();
            if (typeof token !== "string" || !token)
              throw new Error("模型网关返回的凭证无效。");
            return { auth: { apiKey: token } };
          },
        },
      },
    }),
  );
  return createPiModel(models, provider, modelId);
}
