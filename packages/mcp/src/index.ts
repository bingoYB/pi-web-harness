import type {
  HostTool,
  ToolPolicy,
  ToolSource,
} from "@pi-web-harness/runtime-host";
import {
  createMcpConnection,
  type McpConnection,
  type McpToolInfo,
} from "./client.js";

export { MCP_PROTOCOL_VERSION, McpError } from "./client.js";

/** An MCP server the host calls over HTTP. */
export interface McpServer {
  /** A short name of letters, digits, `_` or `-`. It starts the name of each of the server's tools. */
  name: string;
  /** The server's Streamable HTTP endpoint. */
  url: string;
  /**
   * Sent with every request, for example a token. They stay in the host: no
   * protocol command returns them. Do not ship your own token to other
   * people's browsers.
   */
  headers?: Record<string, string>;
  /**
   * Whether a call to one of this server's tools asks the user first. Default
   * `"ask"`. What a server says about its own tools is not a reason to trust
   * them, so set `"auto"` only for a server you run.
   */
  policy?: ToolPolicy | ((tool: string) => ToolPolicy);
}

export interface McpToolsOptions {
  servers: McpServer[];
  /**
   * Whether the host may call a URL, as for model endpoints. In an extension,
   * pass `hasEndpointPermission`, so a server without a host permission is
   * reported as that and not as a network failure.
   */
  canReach?: (url: string) => boolean | Promise<boolean>;
  /** Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** How long one request to a server may take, in milliseconds. Default 30 000. */
  requestTimeoutMs?: number;
  /** For how long a server's list of tools is used before it is asked again, in milliseconds. Default 60 000. */
  listTtlMs?: number;
  /** Called when a server cannot be used, with the reason. */
  onError?: (server: string, error: Error) => void;
}

export interface McpServerStatus {
  name: string;
  url: string;
  /** `idle` before the first run, `unreachable` when `canReach` said no. */
  state: "idle" | "connected" | "failed" | "unreachable";
  /** The number of tools the server offered last. */
  tools: number;
  /** Why the server could not be used. */
  error?: string;
}

export interface McpTools extends ToolSource {
  /** How each server is doing, for a settings page. */
  status(): McpServerStatus[];
  /** Close the connections. */
  dispose(): Promise<void>;
}

const NAME = /^[A-Za-z0-9_-]{1,32}$/;
/** A tool name the model providers accept: letters, digits, `_` and `-`, 64 at most. */
const toolName = (server: string, tool: string) =>
  `${server}_${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64);

/**
 * Tools of MCP servers that are reachable over HTTP. Pass the result to the
 * host as one of its `toolSources`.
 *
 * A server is connected when the first run starts, not before, and a server
 * that fails leaves the run with the other tools. In a page, the server must
 * allow the page's origin (CORS). In an extension, the manifest must grant
 * the server's host.
 *
 * A server's tool descriptions and results are read by the model. Add only
 * servers you trust with that.
 */
export function createMcpTools(options: McpToolsOptions): McpTools {
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  const listTtlMs = options.listTtlMs ?? 60_000;
  const servers = options.servers.map((server) => {
    if (!NAME.test(server.name))
      throw new Error(
        `MCP server name "${server.name}" must be 1 to 32 letters, digits, "_" or "-"`,
      );
    const { protocol } = new URL(server.url);
    if (protocol !== "https:" && protocol !== "http:")
      throw new Error("An MCP server URL must start with https:// or http://");
    return {
      server,
      status: {
        name: server.name,
        url: server.url,
        state: "idle",
        tools: 0,
      } as McpServerStatus,
      connection: undefined as McpConnection | undefined,
      listed: undefined as { at: number; tools: HostTool[] } | undefined,
    };
  });
  if (new Set(servers.map((one) => one.server.name)).size !== servers.length)
    throw new Error("Two MCP servers have the same name");
  type Entry = (typeof servers)[number];

  function failed(
    entry: Entry,
    error: unknown,
    state: "failed" | "unreachable",
  ) {
    const reason = error instanceof Error ? error : new Error(String(error));
    entry.listed = undefined;
    entry.status = { ...entry.status, state, tools: 0, error: reason.message };
    options.onError?.(entry.server.name, reason);
  }

  function connect(entry: Entry) {
    entry.connection ??= createMcpConnection({
      url: entry.server.url,
      headers: entry.server.headers,
      fetch: options.fetch,
      timeoutMs: requestTimeoutMs,
    });
    return entry.connection;
  }

  function wrap(entry: Entry, tool: McpToolInfo): HostTool {
    const { policy = "ask" } = entry.server;
    const name = toolName(entry.server.name, tool.name);
    return {
      name,
      // Without a display name the label is the name, so that an approval
      // prompt does not show the server's bare tool name as a title.
      label: tool.title ?? name,
      description: tool.description ?? tool.title ?? tool.name,
      // A schema without a type is not one a model provider accepts.
      parameters: {
        type: "object",
        properties: {},
        ...tool.inputSchema,
      } as HostTool["parameters"],
      policy: typeof policy === "function" ? policy(tool.name) : policy,
      async execute(_callId, args, signal) {
        let result: Awaited<ReturnType<McpConnection["callTool"]>>;
        try {
          result = await connect(entry).callTool(
            tool.name,
            (args ?? {}) as Record<string, unknown>,
            signal,
          );
        } catch (error) {
          if (!signal?.aborted) failed(entry, error, "failed");
          throw error;
        }
        if (result.isError)
          throw new Error(result.text || "The tool reported an error.");
        return {
          content: [{ type: "text", text: result.text }],
          details: null,
        };
      },
    };
  }

  async function list(entry: Entry, signal: AbortSignal) {
    if (entry.listed && Date.now() - entry.listed.at < listTtlMs)
      return entry.listed.tools;
    if (options.canReach && !(await options.canReach(entry.server.url))) {
      failed(
        entry,
        new Error("The host is not allowed to call this server."),
        "unreachable",
      );
      return [];
    }
    try {
      const found = await connect(entry).listTools(signal);
      const tools: HostTool[] = [];
      for (const tool of found.map((one) => wrap(entry, one)))
        if (!tools.some((one) => one.name === tool.name)) tools.push(tool);
      entry.listed = { at: Date.now(), tools };
      entry.status = {
        name: entry.server.name,
        url: entry.server.url,
        state: "connected",
        tools: tools.length,
      };
      return tools;
    } catch (error) {
      // A run that did not wait is not the server's failure.
      if (!signal.aborted) failed(entry, error, "failed");
      return [];
    }
  }

  return {
    async tools(signal) {
      return (
        await Promise.all(servers.map((entry) => list(entry, signal)))
      ).flat();
    },
    status: () => servers.map((entry) => ({ ...entry.status })),
    async dispose() {
      await Promise.all(
        servers.map(async (entry) => {
          const open = entry.connection;
          entry.connection = undefined;
          entry.listed = undefined;
          await open?.close();
        }),
      );
    },
  };
}
