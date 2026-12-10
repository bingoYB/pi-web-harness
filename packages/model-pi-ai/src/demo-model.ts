import { getCurrentTools } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";

/**
 * A local, deterministic provider for the examples and contract tests. It
 * reads the document through the first tool and quotes it. `reply` gives an
 * input an answer of the application's own instead.
 */
export function createDemoModel(
  custom: { reply?: (input: string) => string | undefined } = {},
) {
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
    const asked = last?.role === "user" ? last.content : "";
    const own = custom.reply?.(
      typeof asked === "string"
        ? asked
        : asked.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" "),
    );
    if (own !== undefined) {
      faux.setResponses([fauxAssistantMessage(own)]);
    } else if (last?.role === "toolResult") {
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
