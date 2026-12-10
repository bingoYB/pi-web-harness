import { describe, expect, it, vi } from "vitest";
import { createMcpConnection, McpError } from "./client.js";

type Handler = (
  body: { id?: number; method: string; params?: Record<string, unknown> },
  init: RequestInit,
) => Response | Promise<Response>;

const json = (id: number | undefined, result: unknown, headers = {}) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    headers: { "content-type": "application/json", ...headers },
  });
const init = (id: number | undefined, session = "s1") =>
  json(
    id,
    { protocolVersion: "2025-03-26", capabilities: { tools: {} } },
    { "mcp-session-id": session },
  );

function connection(handler: Handler, timeoutMs = 2000) {
  const calls: { method?: string; rpc?: string; headers: Headers }[] = [];
  const fetchFake: typeof fetch = async (_url, request = {}) => {
    const body = request.body ? JSON.parse(String(request.body)) : undefined;
    calls.push({
      method: request.method,
      rpc: body?.method,
      headers: new Headers(request.headers),
    });
    if (request.method === "DELETE") return new Response(null, { status: 200 });
    if (body.id === undefined) return new Response(null, { status: 202 });
    return handler(body, request);
  };
  return {
    calls,
    mcp: createMcpConnection({
      url: "https://mcp.example.com/mcp",
      headers: { authorization: "Bearer token" },
      fetch: fetchFake,
      timeoutMs,
    }),
  };
}

describe("the MCP connection", () => {
  it("starts a session once, and carries the session and the agreed version afterwards", async () => {
    const { mcp, calls } = connection((body) =>
      body.method === "initialize"
        ? init(body.id)
        : json(body.id, { tools: [{ name: "lookup", inputSchema: {} }] }),
    );
    await Promise.all([mcp.listTools(), mcp.listTools()]);
    expect(calls.map((call) => call.rpc)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/list",
    ]);
    expect(calls[0].headers.get("mcp-session-id")).toBeNull();
    for (const call of calls.slice(1)) {
      expect(call.headers.get("mcp-session-id")).toBe("s1");
      expect(call.headers.get("mcp-protocol-version")).toBe("2025-03-26");
      expect(call.headers.get("authorization")).toBe("Bearer token");
    }
    await mcp.close();
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect(calls.at(-1)?.headers.get("mcp-session-id")).toBe("s1");
  });

  it("reads an answer that comes as a stream of events, among other messages", async () => {
    const { mcp } = connection((body) => {
      if (body.method === "initialize") return init(body.id);
      const events = [
        { jsonrpc: "2.0", method: "notifications/progress", params: {} },
        {
          jsonrpc: "2.0",
          id: body.id,
          result: { content: [{ type: "text", text: "From a stream" }] },
        },
      ];
      return new Response(
        `: comment\n\n${events
          .map((event) => `event: message\ndata: ${JSON.stringify(event)}\n\n`)
          .join("")}`,
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    expect(await mcp.callTool("lookup", {})).toEqual({
      text: "From a stream",
      isError: false,
    });
  });

  it("follows the pages of a tool list, and stops at a server that never ends", async () => {
    let pages = 0;
    const { mcp } = connection((body) => {
      if (body.method === "initialize") return init(body.id);
      pages++;
      return json(body.id, {
        tools: [{ name: `tool${pages}`, inputSchema: { type: "object" } }],
        nextCursor: pages < 3 ? `page${pages + 1}` : undefined,
      });
    });
    expect((await mcp.listTools()).map((tool) => tool.name)).toEqual([
      "tool1",
      "tool2",
      "tool3",
    ]);
    pages = 0;
    const endless = connection((body) =>
      body.method === "initialize"
        ? init(body.id)
        : json(body.id, { tools: [], nextCursor: "again" }),
    );
    await endless.mcp.listTools();
    expect(
      endless.calls.filter((call) => call.rpc === "tools/list"),
    ).toHaveLength(10);
  });

  it("starts a new session when the server forgot the old one", async () => {
    let sessions = 0;
    let forgotten = false;
    const { mcp, calls } = connection((body, request) => {
      if (body.method === "initialize") return init(body.id, `s${++sessions}`);
      const session = new Headers(request.headers).get("mcp-session-id");
      if (session === "s1" && forgotten)
        return new Response("Not found", { status: 404 });
      return json(body.id, { content: [{ type: "text", text: session }] });
    });
    expect((await mcp.callTool("lookup", {})).text).toBe("s1");
    forgotten = true;
    expect((await mcp.callTool("lookup", {})).text).toBe("s2");
    expect(calls.filter((call) => call.rpc === "initialize")).toHaveLength(2);
  });

  it("says in plain words what went wrong", async () => {
    const failing = (handler: Handler, timeoutMs?: number) =>
      connection(
        (body, request) =>
          body.method === "initialize" ? init(body.id) : handler(body, request),
        timeoutMs,
      ).mcp.callTool("lookup", {});
    await expect(
      failing(() => new Response("No", { status: 401 })),
    ).rejects.toThrow("Check its token");
    await expect(
      failing(() => new Response("Oops", { status: 500 })),
    ).rejects.toThrow("answered 500");
    await expect(
      failing(() => {
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toThrow("could not be reached");
    await expect(
      failing(
        (body) =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32602, message: "Unknown tool" },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      ),
    ).rejects.toThrow("Unknown tool");
    await expect(
      failing(
        () =>
          new Response("<html>", {
            headers: { "content-type": "application/json" },
          }),
      ),
    ).rejects.toThrow("not JSON");
    await expect(
      failing(() => json(999, { content: [] })),
    ).rejects.toBeInstanceOf(McpError);
    await expect(
      failing(
        (_body, request) =>
          new Promise((_resolve, reject) =>
            request.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          ),
        30,
      ),
    ).rejects.toThrow("did not answer in time");
    await expect(
      failing(
        (body) =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { content: [{ type: "text", text: "x".repeat(5e6) }] },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      ),
    ).rejects.toThrow("too large");
  });

  it("stops a call the run no longer waits for, and names what it leaves out of a result", async () => {
    const stop = new AbortController();
    const { mcp, calls } = connection((body, request) => {
      if (body.method === "initialize") return init(body.id);
      if (body.params?.name === "slow")
        return new Promise((_resolve, reject) =>
          request.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          ),
        );
      return json(body.id, {
        isError: body.params?.name === "broken",
        content: [
          { type: "text", text: "Text" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "resource_link", name: "Guide", uri: "https://e.com/g" },
          { type: "resource", resource: { uri: "file:///a", text: "Inline" } },
          { type: "resource", resource: { uri: "file:///b", blob: "AAAA" } },
        ],
      });
    });
    const slow = mcp.callTool("slow", {}, stop.signal);
    await vi.waitFor(() =>
      expect(calls.some((call) => call.rpc === "tools/call")).toBe(true),
    );
    stop.abort();
    await expect(slow).rejects.toMatchObject({ name: "AbortError" });
    expect(await mcp.callTool("mixed", {})).toEqual({
      isError: false,
      text: [
        "Text",
        "[An image of type image/png was left out.]",
        "[Resource: Guide https://e.com/g]",
        "Inline",
        "[A resource at file:///b was left out.]",
      ].join("\n"),
    });
    expect((await mcp.callTool("broken", {})).isError).toBe(true);
  });
});
