import assert from "node:assert/strict";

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
  await page.goto(`${baseUrl}/?model=${model}`);
  await page.getByTestId("document").fill("fixture-document");
  await page.getByRole("combobox").selectOption("");
  await page.getByTestId("send").click();
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor();
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    /Gateway parsed the fixture/,
  );
  assert.equal(requests, 2);
  assert.ok(tokenRequests > 0);
}
