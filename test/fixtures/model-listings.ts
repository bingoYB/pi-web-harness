/**
 * Model listings in the shapes real endpoints answer with, trimmed to a few
 * entries. The field names and nesting follow each one's documentation or
 * source, checked on 2026-12-17. The ids and numbers are made up.
 */

/** OpenAI's `GET /v1/models`, and what Ollama, DeepSeek and most local servers send. */
export const openAIListing = {
  object: "list",
  data: [
    {
      id: "chat-one",
      object: "model",
      created: 1715367049,
      owned_by: "system",
    },
  ],
};

/** A LiteLLM proxy's `GET /v1/models`, with `include_metadata=true`. Its model data stays in `/model/info`. */
export const liteLLMProxyListing = {
  data: [
    {
      id: "team-default",
      object: "model",
      created: 1677610602,
      owned_by: "openai",
      metadata: { fallbacks: ["team-backup"] },
    },
  ],
  object: "list",
};

/** OpenRouter's `GET /api/v1/models`. */
export const openRouterListing = {
  data: [
    {
      id: "lab/seer-2",
      canonical_slug: "lab/seer-2-20261109",
      hugging_face_id: null,
      name: "Lab: Seer 2",
      created: 1794253781,
      description: "A model that reads images and reasons.",
      context_length: 1_000_000,
      architecture: {
        modality: "text+image+file->text",
        input_modalities: ["text", "image", "file"],
        output_modalities: ["text"],
        tokenizer: "Other",
        instruct_type: null,
      },
      pricing: { prompt: "0.000008", completion: "0.00004" },
      top_provider: {
        context_length: 1_000_000,
        max_completion_tokens: 128_000,
        is_moderated: false,
      },
      per_request_limits: null,
      supported_parameters: [
        "include_reasoning",
        "max_tokens",
        "reasoning",
        "reasoning_effort",
        "tool_choice",
        "tools",
      ],
      default_parameters: {},
    },
    {
      id: "lab/plain-1",
      name: "Lab: Plain 1",
      created: 1700000000,
      context_length: 32_768,
      architecture: {
        modality: "text->text",
        input_modalities: ["text"],
        output_modalities: ["text"],
      },
      // Seen on real entries: a provider that states no output limit.
      top_provider: {
        context_length: 32_768,
        max_completion_tokens: null,
        is_moderated: false,
      },
      supported_parameters: ["max_tokens", "temperature", "tools"],
    },
  ],
};

/** Anthropic's `GET /v1/models`. Every capability is `{ supported: boolean }`. */
export const anthropicListing = {
  data: [
    {
      type: "model",
      id: "claude-fixture-5",
      display_name: "Claude Fixture 5",
      created_at: "2026-09-21T00:00:00Z",
      deprecated_at: null,
      retires_at: null,
      lifecycle: "active",
      line: "opus",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
      capabilities: {
        batch: { supported: true },
        citations: { supported: true },
        effort: {
          supported: true,
          low: { supported: true },
          medium: { supported: true },
          high: { supported: true },
          max: { supported: true },
          xhigh: { supported: true },
        },
        image_input: { supported: true },
        pdf_input: { supported: true },
        structured_outputs: { supported: true },
        thinking: {
          supported: true,
          types: {
            adaptive: { supported: true },
            disabled: { supported: true },
            enabled: { supported: true },
          },
        },
      },
    },
    {
      type: "model",
      id: "claude-fixture-text",
      display_name: "Claude Fixture Text",
      created_at: "2024-03-07T00:00:00Z",
      lifecycle: "deprecated",
      max_input_tokens: 200_000,
      max_tokens: 4_096,
      capabilities: {
        image_input: { supported: false },
        thinking: { supported: false, types: {} },
      },
    },
    // Both limits and the capabilities may be null.
    {
      type: "model",
      id: "claude-fixture-unknown",
      display_name: "Claude Fixture Unknown",
      created_at: "2023-01-01T00:00:00Z",
      max_input_tokens: null,
      max_tokens: null,
      capabilities: null,
    },
  ],
  has_more: false,
  first_id: "claude-fixture-5",
  last_id: "claude-fixture-unknown",
};

/** Groq's `GET /openai/v1/models`. */
export const groqListing = {
  object: "list",
  data: [
    {
      id: "fast-70b",
      object: "model",
      created: 1693721698,
      owned_by: "Meta",
      active: true,
      context_window: 131_072,
      public_apps: null,
      max_completion_tokens: 32_768,
    },
  ],
};

/** Mistral's `GET /v1/models`. */
export const mistralListing = {
  object: "list",
  data: [
    {
      id: "breeze-medium",
      object: "model",
      created: 1747094400,
      owned_by: "mistralai",
      capabilities: {
        completion_chat: true,
        completion_fim: false,
        function_calling: true,
        fine_tuning: false,
        vision: true,
        reasoning: false,
        classification: false,
      },
      name: "breeze-medium",
      description: "A model that reads images.",
      max_context_length: 131_072,
      aliases: [],
      deprecation: null,
      default_model_temperature: 0.3,
      type: "base",
    },
  ],
};

/** vLLM's `GET /v1/models`. */
export const vllmListing = {
  object: "list",
  data: [
    {
      id: "org/open-model-8b",
      object: "model",
      created: 1765000000,
      owned_by: "vllm",
      root: "org/open-model-8b",
      parent: null,
      max_model_len: 32_768,
      permission: [{ id: "modelperm-1", object: "model_permission" }],
    },
  ],
};

/**
 * A gateway that adds LiteLLM's field names and a `capabilities` object to an
 * OpenAI listing, as one in front of hosted models was seen to on 2026-12-16.
 */
export const gatewayListing = {
  object: "list",
  data: [
    {
      id: "seer",
      object: "model",
      created: 1765000000,
      owned_by: "gateway",
      permission: [],
      root: "seer",
      parent: null,
      name: "Seer",
      context_length: 400_000,
      max_input_tokens: 400_000,
      max_output_tokens: 65_536,
      input_modalities: ["text", "image", "pdf"],
      output_modalities: ["text"],
      capabilities: {
        vision: true,
        tool_calling: true,
        reasoning: true,
        thinking: true,
        effort_tiers: ["low", "medium", "high"],
      },
      pricing: { prompt: "0.000001", completion: "0.000004" },
    },
    // Real entries disagree with themselves. The list of input kinds is read first.
    {
      id: "mixed",
      object: "model",
      context_length: 200_000,
      max_output_tokens: 32_000,
      input_modalities: ["text", "image"],
      capabilities: { vision: false, reasoning: true, thinking: false },
    },
    // LiteLLM's own names, flat on the entry.
    {
      id: "litellm-style",
      object: "model",
      max_input_tokens: 128_000,
      max_output_tokens: 16_384,
      // LiteLLM's legacy field: here the input limit, so it is not read as the output limit.
      max_tokens: 128_000,
      supports_vision: true,
      supports_reasoning: false,
      mode: "chat",
    },
    // Only the window is known.
    {
      id: "plain",
      object: "model",
      context_length: 8_192,
      capabilities: { tool_calling: true },
    },
  ],
};
