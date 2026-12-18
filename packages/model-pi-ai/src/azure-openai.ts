import type { Api, Model, ProviderStreams } from "@earendil-works/pi-ai";
import { resolveAzureBaseUrl } from "@earendil-works/pi-ai/api/azure-openai-config";
import { azureOpenAIResponsesApi } from "@earendil-works/pi-ai/api/azure-openai-responses.lazy";
import { type EndpointKind, getJson, NO_LEVEL } from "./endpoint.js";

/** The API version pi-ai asks Azure for by default: the one without dated versions. */
const API_VERSION = "v1";

/**
 * pi-ai also reads the address, the API version and the deployment of an
 * Azure model from environment variables, ahead of the model's own. A browser
 * has none, but the profile is what decides wherever this runs.
 */
const pinned = (
  model: Model<Api>,
  env?: Record<string, string | undefined>,
) => ({
  ...env,
  AZURE_OPENAI_BASE_URL: model.baseUrl,
  AZURE_OPENAI_API_VERSION: API_VERSION,
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP: `${model.id}=${model.id}`,
});

function pinnedStreams(api: ProviderStreams): ProviderStreams {
  return {
    ...api,
    stream: (model, context, options) =>
      api.stream(model, context, {
        ...options,
        env: pinned(model, options?.env),
      }),
    streamSimple: (model, context, options) =>
      api.streamSimple(model, context, {
        ...options,
        env: pinned(model, options?.env),
      }),
  };
}

/**
 * The Responses API of an Azure OpenAI resource. The base URL is the
 * resource's endpoint, such as `https://my-resource.openai.azure.com`, which
 * becomes `…/openai/v1`. Another address, such as a gateway in front of the
 * resource, is used as it is. The key goes in the `api-key` header.
 *
 * A model id is the name of a deployment, which the user enters: Azure lists
 * the models a resource could deploy, not the deployments it has. So the
 * listing only checks that the address and the key work, and adds no models.
 */
export const azureOpenAI: EndpointKind = {
  kind: "azure-openai",
  api: "azure-openai-responses",
  streams: pinnedStreams(azureOpenAIResponsesApi()),
  thinkingLevelMap: NO_LEVEL,
  async listModels(request) {
    const baseUrl = resolveAzureBaseUrl(
      { baseUrl: request.baseUrl },
      { azureBaseUrl: request.baseUrl },
    );
    await getJson(
      { ...request, baseUrl },
      "models",
      request.apiKey ? { "api-key": request.apiKey } : {},
    );
    return [];
  },
};
