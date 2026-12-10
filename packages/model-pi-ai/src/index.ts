import { getCurrentTools, type Models } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";

/** Bind a pi-ai provider collection whose credentials and routes are chosen by the host. */
export function createPiModel(models: Models, provider: string, id: string) {
  const model = models.getModel(provider, id);
  if (!model) throw new Error(`Unknown pi-ai model: ${provider}/${id}`);
  return { model, streamFn: models.streamSimple.bind(models) };
}

/** A local, deterministic provider for the examples and contract tests. */
export function createDemoModel() {
  const factory = () =>
    createFauxCore({
      api: "harness-demo",
      provider: "local-demo",
      tokensPerSecond: 200,
      tokenSize: { min: 3, max: 6 },
    });
  const model = factory().getModel();
  const streamFn: ReturnType<typeof factory>["streamSimple"] = (
    requested,
    context,
    options,
  ) => {
    const faux = factory();
    const last = context.messages.at(-1);
    const tool = getCurrentTools(context.messages)[0];
    if (last?.role === "toolResult") {
      const excerpt = last.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(" ")
        .slice(0, 240);
      faux.setResponses([fauxAssistantMessage(`Document excerpt: ${excerpt}`)]);
    } else if (tool) {
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall(tool.name, {}), {
          stopReason: "toolUse",
        }),
      ]);
    } else {
      const input = last?.role === "user" ? last.content : "";
      const text =
        typeof input === "string"
          ? input
          : input.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" ");
      faux.setResponses([fauxAssistantMessage(`Local demo received: ${text}`)]);
    }
    return faux.streamSimple(requested, context, options);
  };
  return { model, streamFn };
}
