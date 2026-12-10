import type { Api, ProviderStreams } from "@earendil-works/pi-ai";
import type { ModelProfile } from "@pi-web/protocol";

export interface ListModelsRequest {
  baseUrl: string;
  apiKey?: string;
  /** The profile's extra headers. */
  headers: Record<string, string>;
  fetch: typeof fetch;
  signal: AbortSignal;
}

/**
 * One family of endpoints that users can add by URL. A host lists the kinds it
 * supports, and only those reach its bundle. That matters in an extension
 * service worker, which cannot load an API implementation on demand.
 */
export interface EndpointKind {
  kind: "openai-compatible" | "anthropic-compatible";
  /** The pi-ai API that models of this kind speak. */
  api: Api;
  streams: ProviderStreams;
  /** Ask the endpoint which models it serves. Rejects when it has no such listing. */
  listModels(request: ListModelsRequest): Promise<ModelProfile[]>;
}

const limit = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

/** GET a JSON document. A status outside 2xx rejects with the start of the body. */
export async function getJson(
  request: ListModelsRequest,
  path: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await request.fetch(
    `${request.baseUrl.replace(/\/+$/, "")}/${path}`,
    {
      headers: { accept: "application/json", ...request.headers, ...headers },
      signal: request.signal,
    },
  );
  const body = await response.text();
  if (!response.ok)
    throw new Error(`HTTP ${response.status}: ${body.slice(0, 300)}`);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("The endpoint did not answer with JSON");
  }
}

/** Read the `{ data: [{ id }] }` listing that both API families use. */
export function modelsFrom(body: unknown): ModelProfile[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data))
    throw new Error("The endpoint did not answer with a model list");
  return data.flatMap((entry: Record<string, unknown> | null) => {
    if (typeof entry?.id !== "string" || !entry.id) return [];
    const profile: ModelProfile = { id: entry.id };
    const name = entry.display_name ?? entry.name;
    if (typeof name === "string" && name) profile.name = name;
    // Limits are not part of either API. Some gateways add them, and then they are worth keeping.
    const window = limit(entry.context_length ?? entry.context_window);
    if (window) profile.contextWindow = window;
    const output = limit(
      (entry.top_provider as Record<string, unknown> | undefined)
        ?.max_completion_tokens ?? entry.max_completion_tokens,
    );
    if (output) profile.maxTokens = output;
    return [profile];
  });
}
