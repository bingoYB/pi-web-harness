// A local OpenAI-compatible endpoint for the browser smoke test. It runs on its
// own port, so a page sees it as another origin and CORS applies for real.
//
// The first path segment picks the behaviour:
//
//   /open/v1     answers browsers from any origin
//   /closed/v1   the same API without CORS headers
//   /limited/v1  always answers 429
//   /page/v1     answers with a web page instead of the API

import { createServer } from "node:http";

export const FIXTURE_KEY = "fixture-key-27c4e19b";
export const FIXTURE_MODEL = "fixture-model";

const chunk = (delta, finish_reason) =>
  `data: ${JSON.stringify({
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 1,
    model: FIXTURE_MODEL,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;

export async function startModelEndpoint() {
  /** Every request that was not a CORS preflight. */
  const requests = [];
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    const [, scenario, ...rest] = pathname.split("/");
    const path = `/${rest.join("/")}`;
    const cors =
      scenario === "closed"
        ? {}
        : {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            // `*` does not cover Authorization, so the request's own list is echoed.
            "Access-Control-Allow-Headers":
              req.headers["access-control-request-headers"] ?? "*",
          };
    const send = (status, type, body) => {
      res.writeHead(status, { "Content-Type": type, ...cors });
      res.end(body);
    };
    const error = (status, message, code) =>
      send(
        status,
        "application/json",
        JSON.stringify({
          error: { message, type: "invalid_request_error", code },
        }),
      );
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors).end();
      return;
    }
    let raw = "";
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({
      scenario,
      path,
      method: req.method,
      headers: req.headers,
      body,
    });

    if (scenario === "limited")
      return error(429, "Rate limit reached", "rate_limit_exceeded");
    if (scenario === "page")
      return send(200, "text/html", "<!doctype html><title>Welcome</title>");
    if (scenario !== "open" && scenario !== "closed")
      return error(404, "Unknown path", "not_found");
    if (req.headers.authorization !== `Bearer ${FIXTURE_KEY}`)
      return error(401, "Incorrect API key provided", "invalid_api_key");
    if (req.method === "GET" && path === "/v1/models")
      return send(
        200,
        "application/json",
        JSON.stringify({
          object: "list",
          data: [{ id: FIXTURE_MODEL, object: "model" }],
        }),
      );
    if (req.method !== "POST" || path !== "/v1/chat/completions")
      return error(404, "Unknown path", "not_found");
    if (body.model !== FIXTURE_MODEL)
      return error(
        404,
        `The model \`${body.model}\` does not exist`,
        "model_not_found",
      );

    // Only the newest message counts: an older turn of the session may hold a tool result too.
    const last = body.messages.at(-1);
    const result = last.role === "tool" ? last : undefined;
    const tool = body.tools?.[0]?.function.name;
    const delta = result
      ? { content: `Fixture read: ${JSON.stringify(result.content)}` }
      : tool
        ? {
            tool_calls: [
              {
                index: 0,
                id: "call_fixture",
                type: "function",
                function: { name: tool, arguments: "{}" },
              },
            ],
          }
        : { content: "Fixture says hello" };
    send(
      200,
      "text/event-stream",
      chunk({ role: "assistant", ...delta }, null) +
        chunk({}, result || !tool ? "stop" : "tool_calls") +
        "data: [DONE]\n\n",
    );
  });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => server.close(),
  };
}

/** A local address where nothing listens. */
export async function closedPort() {
  const server = createServer();
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  await new Promise((ok) => server.close(ok));
  return `http://127.0.0.1:${port}`;
}
