import { getCurrentTools } from "@earendil-works/pi-ai";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";

/** An answer of the demo model, and how fast it is written. */
export interface DemoReply {
  text: string;
  /** Default 200. A low number makes a run that lasts, to try what happens during one. */
  tokensPerSecond?: number;
}

/**
 * A local, deterministic provider for the examples and contract tests. It
 * reads the document through the first tool and quotes it. `reply` gives an
 * input an answer of the application's own instead.
 */
export function createDemoModel(
  custom: { reply?: (input: string) => string | DemoReply | undefined } = {},
) {
  const factory = (tokensPerSecond = 200) =>
    createFauxCore({
      api: "harness-demo",
      provider: "local-demo",
      tokensPerSecond,
      tokenSize: { min: 3, max: 6 },
    });
  const model = factory().getModel();
  const streamFn: ReturnType<typeof factory>["streamSimple"] = (
    requested,
    context,
    options,
  ) => {
    const last = context.messages.at(-1);
    const tool = getCurrentTools(context.messages)[0];
    const asked = last?.role === "user" ? last.content : "";
    const own = custom.reply?.(
      typeof asked === "string"
        ? asked
        : asked.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(" "),
    );
    const answer = typeof own === "string" ? { text: own } : own;
    const faux = factory(answer?.tokensPerSecond);
    if (answer) {
      faux.setResponses([fauxAssistantMessage(answer.text)]);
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
