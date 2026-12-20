import type { ThinkingLevel as AgentThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ThinkingLevel } from "@pi-web-harness/protocol";
import type { HostModel } from "./types.js";

/**
 * The level the agent asks the model for. The protocol's levels are pi's, so
 * a level passes as it is: pi maps it to what the provider takes, and lowers
 * one the model does not have. A model that does not reason is asked for
 * none, because a provider may change the request for a level even then.
 * `"off"` is what pi's agent starts with, and sends no reasoning field.
 */
export function thinkingFor(
  model: HostModel,
  level: ThinkingLevel | undefined,
): AgentThinkingLevel {
  return level !== undefined && model.reasoning ? level : "off";
}
