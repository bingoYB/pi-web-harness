import type { ModelRef, RunErrorCode, Usage } from "@pi-web-harness/protocol";
import type { RuntimeOptions } from "./types.js";

/**
 * One thing the host did, as `onTrace` hears of it. An event is reported once
 * the thing has ended, with the time it began. It carries names, ids, times
 * and token counts, and never what was said: no input, no reply, no tool
 * argument and no tool result. Times are milliseconds since the epoch.
 */
export type TraceEvent =
  | {
      type: "run";
      sessionId: string;
      runId: string;
      /** `interrupted` is reported by the host that found the run without an owner. */
      status: "completed" | "failed" | "cancelled" | "interrupted";
      startedAt: number;
      endedAt: number;
      model?: ModelRef;
      usage?: Usage;
      error?: RunErrorCode;
      /** The interrupted run this one went on from. */
      resumes?: string;
    }
  | {
      type: "model.request";
      sessionId: string;
      runId: string;
      startedAt: number;
      endedAt: number;
      model?: ModelRef;
      usage?: Usage;
      /** Why the model stopped, in pi's words: `stop`, `toolUse`, `length`, `error` or `aborted`. */
      stopReason: string;
    }
  | {
      type: "tool";
      sessionId: string;
      runId: string;
      toolCallId: string;
      tool: string;
      /** From the model's call to the result, which includes waiting for the user's answer. */
      startedAt: number;
      endedAt: number;
      status: "completed" | "failed";
    }
  | {
      type: "compaction";
      sessionId: string;
      runId: string;
      startedAt: number;
      endedAt: number;
      /** The estimated size of the request that did not fit. */
      tokens: number;
      /** False when no summary could be written and the older part was dropped without one. */
      summarized: boolean;
    }
  | {
      type: "task";
      taskId: string;
      task: string;
      status: "completed" | "failed" | "cancelled";
      startedAt: number;
      endedAt: number;
      usage?: Usage;
      /** The error code of a task that failed. */
      error?: string;
    };

/** Report to the application's hook. A hook that throws does not disturb the host. */
export function tracer(options: Pick<RuntimeOptions, "onTrace">) {
  const hook = options.onTrace;
  if (!hook) return undefined;
  return (event: TraceEvent) => {
    try {
      hook(event);
    } catch (error) {
      console.error("onTrace failed", error);
    }
  };
}
