import type { Models } from "@earendil-works/pi-ai";

/** Bind a pi-ai provider collection whose credentials and routes are chosen by the host. */
export function createPiModel(models: Models, provider: string, id: string) {
  const model = models.getModel(provider, id);
  if (!model) throw new Error(`Unknown pi-ai model: ${provider}/${id}`);
  return { model, streamFn: models.streamSimple.bind(models) };
}
