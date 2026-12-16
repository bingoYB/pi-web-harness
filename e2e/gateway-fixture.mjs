import assert from "node:assert/strict";
import { APP_PAGE, completeRun } from "./chat.mjs";

/** Exercise the production pi-ai OpenAI stream parser against a local SSE fixture. */
export async function checkGateway(page, baseUrl) {
  const model = "fixture-model";
  let tokenRequests = 0;
  let requests = 0;
  await page.route("**/api/agent/token", async (route) => {
    assert.equal(route.request().method(), "POST");
    tokenRequests++;
    await route.fulfill({ json: { token: "fixture-session-token" } });
  });
  await page.route("**/api/agent/v1/chat/completions", async (route) => {
    const request = route.request();
    assert.equal(
      request.headers().authorization,
      "Bearer fixture-session-token",
    );
    const body = request.postDataJSON();
    assert.equal(body.model, model);
    assert.equal(body.stream, true);
    assert.ok(
      body.tools.some((tool) => tool.function.name === "read_document"),
    );
    const toolResult = body.messages.find((message) => message.role === "tool");
    if (toolResult)
      assert.match(JSON.stringify(toolResult.content), /fixture-document/);
    requests++;
    const delta = toolResult
      ? { content: "Gateway parsed the fixture." }
      : {
          tool_calls: [
            {
              index: 0,
              id: "call_doc",
              type: "function",
              function: { name: "read_document", arguments: "{}" },
            },
          ],
        };
    const chunk = (data, finish_reason) =>
      "data: " +
      JSON.stringify({
        id: "fixture-response",
        model,
        object: "chat.completion.chunk",
        created: 1,
        choices: [{ index: 0, delta: data, finish_reason }],
      }) +
      "\n\n";
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        chunk({ role: "assistant", ...delta }, null) +
        chunk({}, toolResult ? "stop" : "tool_calls") +
        "data: [DONE]\n\n",
    });
  });
  await page.goto(`${baseUrl}${APP_PAGE}?model=${model}`);
  await page.getByTestId("document").fill("fixture-document");
  // The fixture's answer does not quote the document. Its tool result does.
  await completeRun(page, "", {
    answer: "Gateway parsed the fixture.",
    toolResult: false,
  });
  assert.match(
    await page.locator('[data-part="tool-result"]').last().textContent(),
    /fixture-document/,
  );
  // A host with one fixed model offers neither a model choice nor provider settings.
  assert.equal(await page.getByTestId("model").count(), 0);
  assert.equal(await page.getByTestId("settings-open").count(), 0);
  assert.equal(requests, 2);
  assert.ok(tokenRequests > 0);
}
