import {
  HarnessError,
  type HostEvent,
  type ToolSpec,
} from "@pi-web-harness/protocol";
import type { HostTool, RuntimeOptions } from "./types.js";

const DEFAULT_TIMEOUT = 60_000;
/** One client may offer this many tools. */
const MAX_TOOLS = 64;

interface Pending {
  providerId: string;
  settle(result: { text: string; isError: boolean }): void;
}

/**
 * Tools that clients provide. A provided tool runs where its client is, for
 * example in a content script that can read the page. The host sends an
 * invocation as an event and waits for `tools.result`, for a bounded time.
 *
 * The host cannot see a client leave. The transport that carries the client
 * can, and withdraws its tools then by providing an empty list.
 */
export function createToolBridge(
  options: RuntimeOptions,
  publish: (event: HostEvent) => void,
) {
  const providers = new Map<string, { tools: ToolSpec[] }>();
  const pending = new Map<string, Pending>();
  const reserved = new Set((options.tools ?? []).map((tool) => tool.name));
  const timeout = options.providedToolTimeoutMs ?? DEFAULT_TIMEOUT;

  function withdraw(providerId: string) {
    providers.delete(providerId);
    for (const [id, call] of pending)
      if (call.providerId === providerId) {
        pending.delete(id);
        call.settle({
          text: "The page that provides this tool is no longer connected.",
          isError: true,
        });
      }
  }

  function invoke(
    providerId: string,
    tool: string,
    args: unknown,
    signal?: AbortSignal,
  ) {
    return new Promise<string>((resolve, reject) => {
      if (!providers.has(providerId))
        return reject(
          new Error("The page that provides this tool is no longer connected."),
        );
      const invocationId = crypto.randomUUID();
      const cancel = () => {
        pending.delete(invocationId);
        publish({ kind: "tool.cancel", providerId, invocationId });
        finish({ text: "The tool call was cancelled.", isError: true });
      };
      const timer = setTimeout(() => {
        pending.delete(invocationId);
        publish({ kind: "tool.cancel", providerId, invocationId });
        finish({
          text: `The tool did not answer within ${Math.round(timeout / 1000)} seconds.`,
          isError: true,
        });
      }, timeout);
      function finish(result: { text: string; isError: boolean }) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (result.isError) reject(new Error(result.text));
        else resolve(result.text);
      }
      pending.set(invocationId, { providerId, settle: finish });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) return cancel();
      publish({ kind: "tool.invoke", providerId, invocationId, tool, args });
    });
  }

  return {
    /** Set the tools of a provider. An empty list withdraws it and fails what it still owes. */
    provide(providerId: string, tools: ToolSpec[]) {
      if (!tools.length) return withdraw(providerId);
      if (tools.length > MAX_TOOLS)
        throw new HarnessError(
          "INVALID_TOOL",
          `A client may provide ${MAX_TOOLS} tools at most`,
        );
      if (new Set(tools.map((tool) => tool.name)).size !== tools.length)
        throw new HarnessError("INVALID_TOOL", "Two tools have the same name");
      // A provided tool never takes the place of one of the host's own. Two
      // clients may provide a tool of the same name, as two tabs of one
      // application do: a run then uses the one of the client that started it.
      for (const tool of tools)
        if (reserved.has(tool.name))
          throw new HarnessError(
            "INVALID_TOOL",
            `A tool named "${tool.name}" already exists`,
          );
      providers.set(providerId, { tools });
    },
    result(invocationId: string, text: string, isError: boolean) {
      const call = pending.get(invocationId);
      if (!call) return;
      pending.delete(invocationId);
      call.settle({ text, isError });
    },
    has(name: string) {
      return [...providers.values()].some((provider) =>
        provider.tools.some((tool) => tool.name === name),
      );
    },
    /**
     * The provided tools as the agent uses them, from the clients that provide
     * some now. Where several provide a tool of one name, the providers in
     * `prefer` come first, and after them the one that has provided longest.
     */
    tools(prefer: readonly string[] = []): HostTool[] {
      const ordered = [
        ...prefer.flatMap((id) => {
          const provider = providers.get(id);
          return provider ? [[id, provider] as const] : [];
        }),
        ...[...providers].filter(([id]) => !prefer.includes(id)),
      ];
      const taken = new Set<string>();
      return ordered.flatMap(([providerId, provider]) =>
        provider.tools
          .filter((spec) => !taken.has(spec.name) && taken.add(spec.name))
          .map(
            (spec): HostTool => ({
              name: spec.name,
              label: spec.name,
              description: spec.description,
              parameters: spec.parameters as HostTool["parameters"],
              async execute(_callId, args, signal) {
                const text = await invoke(providerId, spec.name, args, signal);
                return { content: [{ type: "text", text }], details: null };
              },
            }),
          ),
      );
    },
    dispose() {
      for (const id of [...providers.keys()]) withdraw(id);
    },
  };
}

export type ToolBridge = ReturnType<typeof createToolBridge>;
