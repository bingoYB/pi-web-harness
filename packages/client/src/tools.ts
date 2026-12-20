import {
  type ClientTransport,
  type Command,
  PROTOCOL_VERSION,
  type ToolSpec,
} from "@pi-web-harness/protocol";

/** A tool that runs where the client is, for example in a page that can read its own DOM. */
export interface ClientTool extends ToolSpec {
  /**
   * Returns the text the model reads. Throw to report a failure. `args` are
   * what the model wrote: check them before acting on them.
   */
  execute(
    args: unknown,
    context: { signal: AbortSignal },
  ): Promise<string> | string;
}

/**
 * Stops providing. `ready` settles once the host has the tools, or rejects
 * with its reason. `providerId` is the name the host knows these tools'
 * provider by. After the transport reconnects, the tools are announced
 * again until this is called.
 */
export type StopProviding = (() => void) & {
  ready: Promise<void>;
  providerId: string;
  /** False once it was stopped, or the host refused the tools. */
  readonly active: boolean;
};

type Body = Command extends infer C
  ? C extends { v: unknown }
    ? Omit<C, "v">
    : never
  : never;

/**
 * Offer tools to the host over a transport, until the returned function is
 * called. The host asks the user before it runs one, unless its policy says
 * otherwise.
 */
export function provideTools(
  transport: ClientTransport,
  tools: ClientTool[],
): StopProviding {
  const providerId = crypto.randomUUID();
  const specs = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  const running = new Map<string, AbortController>();
  const request = (command: Body) =>
    transport.request({ v: PROTOCOL_VERSION, ...command } as Command);
  const announce = async () => {
    await request({ type: "tools.provide", providerId, tools: specs });
  };

  const off = transport.subscribe((event) => {
    if (!("providerId" in event) || event.providerId !== providerId) return;
    if (event.kind === "tool.cancel") {
      running.get(event.invocationId)?.abort();
      return;
    }
    const { invocationId, tool: name, args } = event;
    const tool = tools.find((one) => one.name === name);
    const controller = new AbortController();
    running.set(invocationId, controller);
    void (async () => {
      let text: string;
      let isError = false;
      try {
        if (!tool) throw new Error(`Unknown tool "${name}"`);
        text = String(await tool.execute(args, { signal: controller.signal }));
      } catch (error) {
        isError = true;
        text = error instanceof Error ? error.message : String(error);
      }
      running.delete(invocationId);
      // A cancelled call is answered by the host itself.
      if (!controller.signal.aborted)
        await request({
          type: "tools.result",
          invocationId,
          text,
          isError,
        }).catch(() => undefined);
    })();
  });

  const ready = announce();
  let stopped = false;
  // A host reached again may have started anew and forgotten them. Telling it
  // again is safe: the list replaces what it had.
  const offReconnect = transport.onReconnect?.(
    () => void announce().catch(() => undefined),
  );
  const stop = () => {
    if (stopped) return;
    stopped = true;
    off();
    offReconnect?.();
    for (const controller of running.values()) controller.abort();
    running.clear();
    void request({ type: "tools.provide", providerId, tools: [] }).catch(
      () => undefined,
    );
  };
  // A failed first announcement is the caller's to handle, through `ready`.
  ready.catch(stop);
  // Defined, not assigned: `Object.assign` would read the getter once and
  // copy what it returned, and `active` would say `true` for good.
  return Object.defineProperty(
    Object.assign(stop, { ready, providerId }),
    "active",
    { get: () => !stopped, enumerable: true },
  ) as StopProviding;
}
