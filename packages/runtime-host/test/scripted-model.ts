import type { Context } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";

/**
 * A model that gives the scripted replies in order and records every request
 * it gets. Without `tokensPerSecond` a reply streams as fast as the event loop
 * allows, with no timer in between.
 */
export function createScriptedModel(
  replies: FauxResponseStep[],
  options: { tokensPerSecond?: number } = {},
) {
  const faux = createFauxCore({
    api: "harness-scripted",
    provider: "scripted",
    tokenSize: { min: 3, max: 6 },
    ...options,
  });
  faux.setResponses(replies);
  /** The context of each model request, as it was when the request was made. */
  const requests: Context[] = [];
  const streamFn: typeof faux.streamSimple = (
    model,
    context,
    streamOptions,
  ) => {
    requests.push(structuredClone(context));
    return faux.streamSimple(model, context, streamOptions);
  };
  return { model: faux.getModel(), streamFn, requests };
}
