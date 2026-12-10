import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { type EndpointKind, getJson, modelsFrom } from "./endpoint.js";

/**
 * Endpoints that speak OpenAI's Chat Completions API: OpenAI, most gateways,
 * and local servers such as Ollama, LM Studio, vLLM and llama.cpp. The base
 * URL is the one that ends before `/chat/completions`, usually with `/v1`.
 */
export const openAICompatible: EndpointKind = {
  kind: "openai-compatible",
  api: "openai-completions",
  streams: openAICompletionsApi(),
  async listModels(request) {
    return modelsFrom(
      await getJson(
        request,
        "models",
        request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {},
      ),
    );
  },
};
