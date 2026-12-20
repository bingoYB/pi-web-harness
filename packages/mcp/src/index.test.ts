import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient } from "@pi-web-harness/client";
import { createMemoryStore } from "@pi-web-harness/persistence";
import { createRuntimeHost } from "@pi-web-harness/runtime-host";
import { describe, expect, it, vi } from "vitest";
import { createScriptedModel } from "../../runtime-host/test/scripted-model.js";
import { createMcpTools } from "./index.js";

/** A small MCP server behind `fetch`, answering with plain JSON. */
function server(
  tools: {
    name: string;
    title?: string;
    annotations?: Record<string, unknown>;
    description?: string;
    reply: (args: Record<string, unknown>) => unknown;
  }[] = [
    {
      name: "lookup",
      description: "Look something up",
      reply: (args) => ({
        content: [{ type: "text", text: `Result for ${args.q}` }],
      }),
    },
  ],
) {
  const calls: { method: string; rpc?: string; headers: Headers }[] = [];
  let down = false;
  const fetchFake: typeof fetch = async (_url, init = {}) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? "GET", rpc: body?.method, headers });
    if (down) throw new TypeError("Failed to fetch");
    if (init.method !== "POST") return new Response(null, { status: 405 });
    if (body.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        headers: {
          "content-type": "application/json",
          "mcp-session-id": "session-1",
        },
      });
    if (body.method === "initialize")
      return reply({
        protocolVersion: body.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      });
    if (body.method === "tools/list")
      return reply({
        tools: tools.map(({ name, title, annotations, description }) => ({
          name,
          title,
          annotations,
          description,
          inputSchema: {
            type: "object",
            properties: { q: { type: "string" } },
          },
        })),
      });
    if (body.method === "tools/call") {
      const tool = tools.find((one) => one.name === body.params.name);
      return reply(tool?.reply(body.params.arguments));
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: "Method not found" },
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  return {
    fetch: fetchFake,
    calls,
    rpcs: () => calls.flatMap((call) => (call.rpc ? [call.rpc] : [])),
    setDown(value: boolean) {
      down = value;
    },
  };
}
const signal = () => new AbortController().signal;

describe("MCP tools", () => {
  it("connects when first asked, names the tools after the server, and asks before a call by default", async () => {
    const fake = server();
    const mcp = createMcpTools({
      servers: [
        {
          name: "docs",
          url: "https://mcp.example.com/mcp",
          headers: { authorization: "Bearer token" },
        },
      ],
      fetch: fake.fetch,
    });
    expect(fake.calls).toHaveLength(0);
    expect(mcp.status()).toMatchObject([{ name: "docs", state: "idle" }]);
    const tools = await mcp.tools(signal());
    expect(tools).toMatchObject([
      {
        name: "docs_lookup",
        description: "Look something up",
        policy: "ask",
      },
    ]);
    expect(mcp.status()).toMatchObject([{ state: "connected", tools: 1 }]);
    expect(fake.calls.every((call) => call.headers.get("authorization"))).toBe(
      true,
    );
    // The list is kept for a while: the next run does not ask again.
    await mcp.tools(signal());
    expect(fake.rpcs().filter((rpc) => rpc === "tools/list")).toHaveLength(1);
    // No standing stream is opened.
    expect(fake.calls.some((call) => call.method === "GET")).toBe(false);

    const result = await tools[0].execute("call", { q: "pi" });
    expect(result.content).toEqual([{ type: "text", text: "Result for pi" }]);
    await mcp.dispose();
    expect(fake.calls.at(-1)?.method).toBe("DELETE");
  });

  it("labels a tool with its display name, as the specification orders it", async () => {
    const reply = () => ({ content: [] });
    const fake = server([
      { name: "plain", reply },
      { name: "titled", title: "Titled", annotations: { title: "No" }, reply },
      { name: "annotated", annotations: { title: "Annotated" }, reply },
    ]);
    const mcp = createMcpTools({
      servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
      fetch: fake.fetch,
    });
    const tools = await mcp.tools(signal());
    // The label is what an approval prompt shows as its title by default.
    expect(tools.map((tool) => tool.label)).toEqual([
      "docs_plain",
      "Titled",
      "Annotated",
    ]);
    await mcp.dispose();
  });

  it("turns a tool's own error into a failed call, and names an image instead of keeping it", async () => {
    const fake = server([
      {
        name: "broken",
        reply: () => ({
          content: [{ type: "text", text: "No such page" }],
          isError: true,
        }),
      },
      {
        name: "shot",
        reply: () => ({
          content: [
            { type: "text", text: "Here it is" },
            { type: "image", data: "AAAA", mimeType: "image/png" },
          ],
        }),
      },
    ]);
    const mcp = createMcpTools({
      servers: [
        {
          name: "web",
          url: "https://mcp.example.com/mcp",
          policy: (tool) => (tool === "shot" ? "auto" : "deny"),
        },
      ],
      fetch: fake.fetch,
    });
    const [broken, shot] = await mcp.tools(signal());
    expect([broken.policy, shot.policy]).toEqual(["deny", "auto"]);
    await expect(broken.execute("a", {})).rejects.toThrow("No such page");
    expect((await shot.execute("b", {})).content).toEqual([
      {
        type: "text",
        text: "Here it is\n[An image of type image/png was left out.]",
      },
    ]);
    await mcp.dispose();
  });

  it("leaves out a server that is down or not allowed, says why, and tries again later", async () => {
    const fake = server();
    fake.setDown(true);
    const errors: string[] = [];
    const allowed = vi.fn(async (url: string) => !url.includes("blocked"));
    const mcp = createMcpTools({
      servers: [
        { name: "docs", url: "https://mcp.example.com/mcp" },
        { name: "other", url: "https://blocked.example.com/mcp" },
      ],
      fetch: fake.fetch,
      canReach: allowed,
      onError: (name, error) => errors.push(`${name}: ${error.message}`),
    });
    expect(await mcp.tools(signal())).toEqual([]);
    expect(mcp.status()).toMatchObject([
      { name: "docs", state: "failed", error: expect.any(String) },
      { name: "other", state: "unreachable" },
    ]);
    expect(errors).toHaveLength(2);
    // The blocked server was never called.
    expect(allowed).toHaveBeenCalledWith("https://blocked.example.com/mcp");

    fake.setDown(false);
    expect((await mcp.tools(signal())).map((tool) => tool.name)).toEqual([
      "docs_lookup",
    ]);
    expect(mcp.status()[0]).toMatchObject({ state: "connected", tools: 1 });
    await mcp.dispose();
  });

  it("refuses a server it cannot name or address", () => {
    const one = { name: "docs", url: "https://mcp.example.com/mcp" };
    expect(() =>
      createMcpTools({ servers: [{ ...one, name: "my docs" }] }),
    ).toThrow("letters");
    expect(() =>
      createMcpTools({ servers: [{ ...one, url: "file:///etc/mcp" }] }),
    ).toThrow("https://");
    expect(() => createMcpTools({ servers: [one, one] })).toThrow("same name");
  });

  it("serves a run: the model calls a server's tool after the user allows it", async () => {
    const fake = server();
    const model = createScriptedModel([
      fauxAssistantMessage(fauxToolCall("docs_lookup", { q: "locks" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Found it"),
    ]);
    const mcp = createMcpTools({
      servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
      fetch: fake.fetch,
    });
    const host = createRuntimeHost({
      model: model.model,
      streamFn: model.streamFn,
      store: createMemoryStore(),
      toolSources: [mcp],
    });
    const client = createClient(host);
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Look up locks" });
    await expect
      .poll(async () => (await client.sessions.get(id)).run?.approvals?.length)
      .toBe(1);
    const [approval] = (await client.sessions.get(id)).run?.approvals ?? [];
    expect(approval).toMatchObject({
      tool: "docs_lookup",
      args: { q: "locks" },
    });
    expect(fake.rpcs()).not.toContain("tools/call");
    await client.approvals.resolve(approval.id, "allow");
    await expect
      .poll(async () => (await client.sessions.get(id)).run?.status)
      .toBe("completed");
    const session = await client.sessions.get(id);
    expect(JSON.stringify(session.messages)).toContain("Result for locks");
    await host.dispose();
    await mcp.dispose();
  });
});
