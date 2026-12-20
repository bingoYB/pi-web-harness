import { HarnessError } from "@pi-web-harness/protocol";
import type {
  ModelBinding,
  ModelResolver,
  ProviderRegistry,
  RuntimeOptions,
} from "./types.js";

/** The host's one way to a model: the application's resolver, or its fixed binding wrapped as one. */
export function modelResolver(options: RuntimeOptions): ModelResolver {
  const fixed = options.model !== undefined || options.streamFn !== undefined;
  if (options.models) {
    if (fixed)
      throw new HarnessError(
        "INVALID_OPTIONS",
        "Pass either `models`, or `model` with `streamFn`, not both",
      );
    return options.models;
  }
  const { model, streamFn } = options;
  if (!model || !streamFn)
    throw new HarnessError(
      "INVALID_OPTIONS",
      "A host needs `models`, or `model` with `streamFn`",
    );
  return {
    async resolve(ref) {
      if (ref)
        throw new HarnessError(
          "MODEL_NOT_FOUND",
          `This host runs one fixed model and cannot select "${ref.providerId}/${ref.modelId}"`,
        );
      return { model, streamFn };
    },
  };
}

/** The registry behind the provider commands, when the host has one. */
export function providerRegistry(
  options: RuntimeOptions,
): ProviderRegistry | undefined {
  const models = options.models;
  return models && "putProvider" in models ? models : undefined;
}

/** A provider's error message, safe to store and to show. */
export async function publicError(
  binding: Pick<ModelBinding, "redact">,
  message: string,
) {
  if (!binding.redact) return message;
  try {
    return await binding.redact(message);
  } catch {
    // Without a way to check the message for secrets, its text is not passed on.
    return "The model provider reported an error";
  }
}
