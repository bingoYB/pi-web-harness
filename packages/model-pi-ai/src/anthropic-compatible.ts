import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { type EndpointKind, getJson, modelsFrom } from "./endpoint.js";

/**
 * Endpoints that speak Anthropic's Messages API. The base URL is the one that
 * ends before `/v1/messages`, such as `https://api.anthropic.com`.
 */
export const anthropicCompatible: EndpointKind = {
  kind: "anthropic-compatible",
  api: "anthropic-messages",
  streams: anthropicMessagesApi(),
  async listModels(request) {
    return modelsFrom(
      await getJson(request, "v1/models?limit=1000", {
        "anthropic-version": "2023-06-01",
        // Anthropic refuses browser origins unless the caller states that the key is the user's own.
        "anthropic-dangerous-direct-browser-access": "true",
        ...(request.apiKey ? { "x-api-key": request.apiKey } : {}),
      }),
      "anthropic",
    );
  },
};
