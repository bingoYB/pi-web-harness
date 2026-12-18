import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { type EndpointKind, listOpenAIModels, NO_LEVEL } from "./endpoint.js";

/**
 * Endpoints that speak OpenAI's Responses API: OpenAI itself, and the few
 * gateways that offer it. The base URL is the one that ends before
 * `/responses`, such as `https://api.openai.com/v1`. A reasoning model keeps
 * its reasoning from one step of a run to the next, which Chat Completions
 * drops, and some models are offered only here. The conversation is not
 * stored with the provider: each request carries it, as with the other kinds.
 */
export const openAIResponses: EndpointKind = {
  kind: "openai-responses",
  api: "openai-responses",
  streams: openAIResponsesApi(),
  thinkingLevelMap: NO_LEVEL,
  listModels: listOpenAIModels,
};
