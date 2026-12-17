import { describe, expect, it } from "vitest";
import {
  anthropicListing,
  gatewayListing,
  groqListing,
  liteLLMProxyListing,
  mistralListing,
  openAIListing,
  openRouterListing,
  vllmListing,
} from "../../../test/fixtures/model-listings.js";
import { modelsFrom } from "./endpoint.js";

const vision = ["text", "image"];
const text = ["text"];

describe("reading a model listing", () => {
  it("keeps only the id of a bare entry, so the defaults apply", () => {
    expect(modelsFrom(openAIListing)).toEqual([{ id: "chat-one" }]);
    expect(modelsFrom(liteLLMProxyListing)).toEqual([{ id: "team-default" }]);
  });

  it("reads OpenRouter's architecture, parameters and top provider", () => {
    expect(modelsFrom(openRouterListing)).toEqual([
      {
        id: "lab/seer-2",
        name: "Lab: Seer 2",
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        input: vision,
        reasoning: true,
      },
      // No output limit stated: the default applies.
      {
        id: "lab/plain-1",
        name: "Lab: Plain 1",
        contextWindow: 32_768,
        input: text,
        reasoning: false,
      },
    ]);
  });

  it("reads Anthropic's limits and `{ supported }` capabilities", () => {
    expect(modelsFrom(anthropicListing, "anthropic")).toEqual([
      {
        id: "claude-fixture-5",
        name: "Claude Fixture 5",
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        input: vision,
        reasoning: true,
      },
      {
        id: "claude-fixture-text",
        name: "Claude Fixture Text",
        contextWindow: 200_000,
        maxTokens: 4_096,
        input: text,
        reasoning: false,
      },
      { id: "claude-fixture-unknown", name: "Claude Fixture Unknown" },
    ]);
  });

  it("reads `max_tokens` as the output limit only in Anthropic's listing", () => {
    const [entry] = modelsFrom(anthropicListing);
    expect(entry.maxTokens).toBeUndefined();
    const litellm = modelsFrom(gatewayListing).find(
      (model) => model.id === "litellm-style",
    );
    expect(litellm?.maxTokens).toBe(16_384);
  });

  it("reads Groq's, Mistral's and vLLM's fields", () => {
    expect(modelsFrom(groqListing)).toEqual([
      { id: "fast-70b", contextWindow: 131_072, maxTokens: 32_768 },
    ]);
    expect(modelsFrom(mistralListing)).toEqual([
      {
        id: "breeze-medium",
        name: "breeze-medium",
        contextWindow: 131_072,
        input: vision,
        reasoning: false,
      },
    ]);
    expect(modelsFrom(vllmListing)).toEqual([
      { id: "org/open-model-8b", contextWindow: 32_768 },
    ]);
  });

  it("reads a gateway's LiteLLM names and capabilities, the list of input kinds first", () => {
    expect(modelsFrom(gatewayListing)).toEqual([
      {
        id: "seer",
        name: "Seer",
        contextWindow: 400_000,
        maxTokens: 65_536,
        input: vision,
        reasoning: true,
      },
      {
        id: "mixed",
        contextWindow: 200_000,
        maxTokens: 32_000,
        input: vision,
        reasoning: true,
      },
      {
        id: "litellm-style",
        contextWindow: 128_000,
        maxTokens: 16_384,
        input: vision,
        reasoning: false,
      },
      { id: "plain", contextWindow: 8_192 },
    ]);
  });

  it("ignores values that are not what the field should hold", () => {
    expect(
      modelsFrom({
        data: [
          null,
          { id: "" },
          {
            id: "odd",
            context_length: "128000",
            max_output_tokens: -1,
            max_completion_tokens: 1.5,
            input_modalities: "image",
            supports_vision: "yes",
            capabilities: { vision: { supported: "yes" }, reasoning: 1 },
            supported_parameters: null,
          },
        ],
      }),
    ).toEqual([{ id: "odd" }]);
    expect(() => modelsFrom({ models: [] })).toThrow(/model list/);
  });
});
