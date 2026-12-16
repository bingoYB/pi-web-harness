// An OpenAI-compatible endpoint as a `fetch` function, for tests that must not
// touch the network. It checks the key, lists models, streams completions and
// can be switched into the failures a browser runs into.

export type EndpointMode =
  | "ok"
  /** Nothing answers at all. */
  | "offline"
  /** The server answers, but a browser would refuse to hand over the response. */
  | "cors"
  | "rate-limited"
  /** Something answers with a web page instead of the API. */
  | "not-an-api";

export interface EndpointRequest {
  method: string;
  url: string;
  mode?: string;
  headers: Record<string, string>;
  // biome-ignore lint/suspicious/noExplicitAny: request bodies are read loosely in assertions
  body?: any;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const failure = (status: number, message: string, code: string) =>
  json(status, { error: { message, type: "invalid_request_error", code } });

/** Server-sent events in the Chat Completions format: one delta, a finish reason, then usage. */
function completion(model: string, delta: object, finish: string) {
  const chunk = (fields: object) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-fixture",
      object: "chat.completion.chunk",
      created: 1,
      model,
      ...fields,
    })}\n\n`;
  return new Response(
    chunk({
      choices: [
        {
          index: 0,
          delta: { role: "assistant", ...delta },
          finish_reason: null,
        },
      ],
    }) +
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }) +
      chunk({
        choices: [],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      }) +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

export function createOpenAIEndpoint(
  options: {
    /** The key the endpoint accepts. Without one it accepts every request. */
    key?: string;
    /** What `GET /models` lists. */
    models?: object[];
  } = {},
) {
  const models = options.models ?? [{ id: "small" }, { id: "large" }];
  const endpoint = {
    mode: "ok" as EndpointMode,
    requests: [] as EndpointRequest[],
    fetch: (async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      endpoint.requests.push({
        method: init?.method ?? "GET",
        url,
        mode: init?.mode,
        headers,
        body,
      });
      init?.signal?.throwIfAborted();
      const { mode } = endpoint;
      if (mode === "offline") throw new TypeError("Failed to fetch");
      if (mode === "cors") {
        // Only a request that asks for no CORS approval gets through, and it cannot read the answer.
        if (init?.mode === "no-cors") return new Response(null);
        throw new TypeError("Failed to fetch");
      }
      if (mode === "rate-limited")
        return failure(429, "Rate limit reached", "rate_limit_exceeded");
      if (mode === "not-an-api")
        return new Response("<!doctype html><title>Welcome</title>", {
          headers: { "content-type": "text/html" },
        });
      if (options.key && headers.authorization !== `Bearer ${options.key}`)
        return failure(
          401,
          `Incorrect API key provided: ${headers.authorization?.slice(7)}`,
          "invalid_api_key",
        );
      const path = new URL(url).pathname;
      if (path.endsWith("/models")) return json(200, { data: models });
      if (!path.endsWith("/chat/completions"))
        return failure(404, "Unknown path", "not_found");
      if (!models.some((model) => (model as { id: string }).id === body.model))
        return failure(
          404,
          `The model \`${body.model}\` does not exist`,
          "model_not_found",
        );
      // Only the newest message counts: an older turn of the session may hold a tool result too.
      const last = (body.messages as { role: string; content: unknown }[]).at(
        -1,
      );
      const result = last?.role === "tool" ? last : undefined;
      if (result)
        return completion(
          body.model,
          { content: `Read: ${JSON.stringify(result.content)}` },
          "stop",
        );
      const tool = body.tools?.[0]?.function.name as string | undefined;
      if (tool)
        return completion(
          body.model,
          {
            tool_calls: [
              {
                index: 0,
                id: "call_fixture",
                type: "function",
                function: { name: tool, arguments: "{}" },
              },
            ],
          },
          "tool_calls",
        );
      // Asked to reason, the model shows what it thought before it answers.
      const thought = body.reasoning_effort
        ? { reasoning_content: `Thinking at ${body.reasoning_effort}.` }
        : {};
      return completion(body.model, { ...thought, content: "Hello" }, "stop");
    }) as typeof fetch,
  };
  return endpoint;
}
