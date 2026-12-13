/**
 * A small MCP client for the Streamable HTTP transport: enough to list a
 * server's tools and call them. It uses `fetch` and nothing else, so it runs
 * in a page and in a service worker.
 */

/** The protocol revision this client asks for. A server may answer with an older one. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";
/** A server's answer larger than this is refused, in bytes. */
const MAX_RESPONSE = 4_000_000;

export interface McpToolInfo {
  name: string;
  /** The display name: the tool's `title`, or else the title among its annotations. */
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpCallResult {
  /** Text the model reads. An image or a binary resource is named, not kept. */
  text: string;
  isError: boolean;
}

export interface McpConnectionOptions {
  url: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  /** How long one request may take, in milliseconds. */
  timeoutMs: number;
}

/** A failure the server or the network reported, with the HTTP status when there was one. */
export class McpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "McpError";
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Read a body as text, giving up when it is larger than the limit. */
async function bounded(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_RESPONSE) {
      await reader.cancel().catch(() => undefined);
      throw new McpError("The server's answer is too large.");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The JSON-RPC messages of a body: one JSON document, or a stream of events. */
function messages(body: string, type: string): unknown[] {
  if (!type.includes("text/event-stream"))
    return body ? [JSON.parse(body)] : [];
  const found: unknown[] = [];
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      found.push(JSON.parse(data));
    } catch {
      // A line that is not JSON is not for this client.
    }
  }
  return found;
}

/** What a tool returned, as text. */
function resultText(result: Record<string, unknown>) {
  const parts = Array.isArray(result.content) ? result.content : [];
  const lines = parts.flatMap((part): string[] => {
    if (!record(part)) return [];
    if (part.type === "text" && typeof part.text === "string")
      return [part.text];
    if (part.type === "image" || part.type === "audio")
      return [
        `[${part.type === "image" ? "An image" : "Audio"} of type ${String(part.mimeType)} was left out.]`,
      ];
    if (part.type === "resource_link")
      return [`[Resource: ${String(part.name ?? "")} ${String(part.uri)}]`];
    if (part.type === "resource" && record(part.resource))
      return [
        typeof part.resource.text === "string"
          ? part.resource.text
          : `[A resource at ${String(part.resource.uri)} was left out.]`,
      ];
    return [];
  });
  if (!lines.length && result.structuredContent !== undefined)
    lines.push(JSON.stringify(result.structuredContent));
  return lines.join("\n");
}

export function createMcpConnection(options: McpConnectionOptions) {
  const call = options.fetch ?? ((...args) => fetch(...args));
  let next = 1;
  let session: string | undefined;
  let version: string | undefined;
  let ready: Promise<void> | undefined;

  async function post(
    message: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ response: Response; body: string }> {
    const patience = AbortSignal.timeout(options.timeoutMs);
    let response: Response;
    let body: string;
    try {
      response = await call(options.url, {
        method: "POST",
        headers: {
          ...options.headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(session ? { "mcp-session-id": session } : {}),
          ...(version ? { "mcp-protocol-version": version } : {}),
        },
        body: JSON.stringify(message),
        signal: signal ? AbortSignal.any([signal, patience]) : patience,
        // A redirect could carry the headers to another host.
        redirect: "error",
      });
      body = await bounded(response);
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (signal?.aborted) throw error;
      throw new McpError(
        patience.aborted
          ? "The server did not answer in time."
          : "The server could not be reached. In a page, it must allow this origin.",
      );
    }
    return { response, body };
  }

  async function request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const id = next++;
    const { response, body } = await post(
      { jsonrpc: "2.0", id, method, params },
      signal,
    );
    if (!response.ok)
      throw new McpError(
        response.status === 401 || response.status === 403
          ? "The server refused the request. Check its token."
          : `The server answered ${response.status}.`,
        response.status,
      );
    let answer: unknown;
    try {
      answer = messages(body, response.headers.get("content-type") ?? "").find(
        (message) => record(message) && message.id === id,
      );
    } catch {
      throw new McpError("The server's answer is not JSON.");
    }
    if (!record(answer))
      throw new McpError("The server did not answer the request.");
    if (record(answer.error))
      throw new McpError(String(answer.error.message ?? "The server failed."));
    if (!record(answer.result))
      throw new McpError("The server's answer has no result.");
    if (method === "initialize")
      session = response.headers.get("mcp-session-id") ?? undefined;
    return answer.result;
  }

  function connect(signal?: AbortSignal) {
    ready ??= (async () => {
      session = undefined;
      version = undefined;
      const result = await request(
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "pi-web-harness", version: "0.1.0" },
        },
        signal,
      );
      version =
        typeof result.protocolVersion === "string"
          ? result.protocolVersion
          : MCP_PROTOCOL_VERSION;
      await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    })();
    // A failed start is tried again by the next call.
    ready.catch(() => {
      ready = undefined;
    });
    return ready;
  }

  /** One request in a session. A server that forgot the session gets a new one, once. */
  async function inSession(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    await connect(signal);
    try {
      return await request(method, params, signal);
    } catch (error) {
      if (!(error instanceof McpError) || error.status !== 404 || !session)
        throw error;
      ready = undefined;
      await connect(signal);
      return request(method, params, signal);
    }
  }

  return {
    async listTools(signal?: AbortSignal): Promise<McpToolInfo[]> {
      const tools: McpToolInfo[] = [];
      let cursor: string | undefined;
      // A server pages its list. Ten pages are plenty, and a bound on a server that never ends.
      for (let page = 0; page < 10; page++) {
        const result = await inSession(
          "tools/list",
          cursor ? { cursor } : {},
          signal,
        );
        for (const tool of Array.isArray(result.tools) ? result.tools : [])
          if (record(tool) && typeof tool.name === "string")
            tools.push({
              name: tool.name,
              // The display name: `title`, then the title among the annotations.
              ...(typeof tool.title === "string"
                ? { title: tool.title }
                : record(tool.annotations) &&
                    typeof tool.annotations.title === "string"
                  ? { title: tool.annotations.title }
                  : {}),
              ...(typeof tool.description === "string"
                ? { description: tool.description }
                : {}),
              inputSchema: record(tool.inputSchema) ? tool.inputSchema : {},
            });
        if (typeof result.nextCursor !== "string" || !result.nextCursor) break;
        cursor = result.nextCursor;
      }
      return tools;
    },
    async callTool(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<McpCallResult> {
      const result = await inSession(
        "tools/call",
        { name, arguments: args },
        signal,
      );
      return { text: resultText(result), isError: result.isError === true };
    },
    /** Tell the server the session is over. Best effort. */
    async close() {
      const open = ready;
      ready = undefined;
      await open?.catch(() => undefined);
      if (!session) return;
      const id = session;
      session = undefined;
      await call(options.url, {
        method: "DELETE",
        headers: {
          ...options.headers,
          "mcp-session-id": id,
          ...(version ? { "mcp-protocol-version": version } : {}),
        },
        signal: AbortSignal.timeout(options.timeoutMs),
        redirect: "error",
      }).catch(() => undefined);
    },
  };
}

export type McpConnection = ReturnType<typeof createMcpConnection>;
