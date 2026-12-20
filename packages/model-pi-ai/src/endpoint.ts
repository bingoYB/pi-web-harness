import type {
  Api,
  ProviderStreams,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import type { ModelProfile, ProviderKind } from "@pi-web-harness/protocol";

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
  kind: Exclude<ProviderKind, "builtin">;
  /** The pi-ai API that models of this kind speak. */
  api: Api;
  streams: ProviderStreams;
  /**
   * How pi-ai sends each thinking level to a model of this kind that reasons.
   * `off: null` sends no reasoning field without a level, so the model reasons
   * as it does by default, as with the compatible kinds.
   */
  thinkingLevelMap?: ThinkingLevelMap;
  /** Ask the endpoint which models it serves. Rejects when it has no such listing. */
  listModels(request: ListModelsRequest): Promise<ModelProfile[]>;
}

type Entry = Record<string, unknown>;

const limit = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
const object = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Entry)
    : undefined;
const strings = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
/** A yes or a no, also as Anthropic's `{ supported: boolean }`. */
const said = (value: unknown) => {
  const answer = object(value)?.supported ?? value;
  return typeof answer === "boolean" ? answer : undefined;
};
const first = <T>(...answers: (T | undefined)[]) =>
  answers.find((answer) => answer !== undefined);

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

/**
 * For the Responses API. Without a level pi-ai asks a reasoning model for the
 * effort `none`, which only newer models take: older ones, such as o3, refuse
 * it. No field leaves the model at its own default, as the compatible kinds do.
 */
export const NO_LEVEL: ThinkingLevelMap = { off: null };

/** OpenAI's `GET /models`, with the key as a bearer token. */
export async function listOpenAIModels(request: ListModelsRequest) {
  return modelsFrom(
    await getJson(
      request,
      "models",
      request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {},
    ),
  );
}

/**
 * Read the `{ data: [{ id }] }` listing that both API families use. Some
 * listings also say what a model can do, each in its own fields:
 * docs/compatibility.md has which are read. The first field present decides.
 */
export function modelsFrom(
  body: unknown,
  family: "openai" | "anthropic" = "openai",
): ModelProfile[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data))
    throw new Error("The endpoint did not answer with a model list");
  return data.flatMap((item: unknown) => {
    const entry = object(item);
    if (typeof entry?.id !== "string" || !entry.id) return [];
    const name = entry.display_name ?? entry.name;
    const has = object(entry.capabilities);
    const parameters = strings(entry.supported_parameters);
    const kinds =
      strings(object(entry.architecture)?.input_modalities) ??
      strings(entry.input_modalities);
    const images = first(
      kinds?.includes("image"),
      said(entry.supports_vision),
      said(has?.vision),
      said(has?.image_input),
    );
    const profile: ModelProfile = {
      id: entry.id,
      name: typeof name === "string" && name ? name : undefined,
      contextWindow: first(
        limit(entry.context_length),
        limit(entry.context_window),
        limit(entry.max_context_length),
        limit(entry.max_model_len),
        limit(entry.max_input_tokens),
      ),
      maxTokens: first(
        limit(object(entry.top_provider)?.max_completion_tokens),
        limit(entry.max_completion_tokens),
        limit(entry.max_output_tokens),
        // LiteLLM's `max_tokens` may be the input limit. Anthropic's is the output.
        family === "anthropic" ? limit(entry.max_tokens) : undefined,
      ),
      input: images
        ? ["text", "image"]
        : images === false
          ? ["text"]
          : undefined,
      reasoning: first(
        parameters &&
          (parameters.includes("reasoning") ||
            parameters.includes("reasoning_effort")),
        said(entry.supports_reasoning),
        said(has?.reasoning),
        said(has?.thinking),
      ),
    };
    // What the entry does not say stays unset, so the profile's value or the default applies.
    return [
      Object.fromEntries(
        Object.entries(profile).filter(([, value]) => value !== undefined),
      ) as ModelProfile,
    ];
  });
}
