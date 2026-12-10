import assert from "node:assert/strict";
import { answerApproval, openChat } from "./chat.mjs";
import { audit, axePath } from "./chat-fixture.mjs";

const MODEL = "fixture-model";
const status = (page) => page.getByTestId("run-status");
const results = (page) => page.locator('[data-part="tool-result"]');
const approvals = (page) => page.getByTestId("approval");

/** Send a message without waiting for the run to end. Resolves to the run before it. */
async function send(page, text, { background = false } = {}) {
  const previous = await status(page).getAttribute("data-run");
  await page.getByTestId("prompt").fill(text);
  const button = page.getByTestId("send");
  await (background
    ? button.evaluate((element) => element.click())
    : button.click());
  return previous;
}
/** Wait for a run other than `previous` to complete. */
async function settle(page, previous) {
  await page.waitForFunction(
    ({ element, previous }) =>
      element.dataset.status === "completed" &&
      element.dataset.run !== previous,
    { element: await status(page).elementHandle(), previous },
    { timeout: 20000 },
  );
}

/**
 * A tool that asks first, on the tools page with the offline model: nothing
 * runs while the question is open, a no becomes a tool error the model
 * answers, and a yes for the chat is not asked for again.
 */
export async function checkApprovals(page, baseUrl) {
  await page.goto(`${baseUrl}/tools.html`);
  await openChat(page);
  let previous = await send(page, "读取文档");
  const question = approvals(page);
  await question.waitFor();
  assert.equal(await question.getAttribute("data-tool"), "read_document");
  assert.match(await question.textContent(), /read_document/);
  assert.equal(await status(page).getAttribute("data-status"), "running");
  assert.equal(await results(page).count(), 0, "nothing ran before the answer");
  // The question does not take the focus, so typing cannot answer it.
  assert.equal(
    await question.evaluate((element) =>
      element.contains(element.getRootNode().activeElement),
    ),
    false,
  );
  await page.addScriptTag({ path: axePath });
  await audit(page, "#assistant", "a tool call that waits for an answer");

  await answerApproval(page, "deny");
  await settle(page, previous);
  assert.equal(await approvals(page).count(), 0);
  assert.equal(await results(page).last().getAttribute("data-error"), "true");
  assert.match(await results(page).last().textContent(), /did not allow/);
  // The model was told, and answered.
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    /did not allow/,
  );

  previous = await send(page, "再读一次");
  await answerApproval(page, "always", { tool: "read_document" });
  await settle(page, previous);
  assert.match(await results(page).last().textContent(), /Web Locks/);
  assert.equal(await results(page).last().getAttribute("data-error"), "false");

  // Allowed for this chat: the next call runs without a question.
  previous = await send(page, "第三次");
  await settle(page, previous);
  assert.equal(await approvals(page).count(), 0);
  assert.equal(await results(page).count(), 3);
}

const said = (message) =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).map((part) => part.text ?? "").join("");

/** A model behind the example's gateway route that calls the tool its question names. */
async function scriptModel(page) {
  const requests = [];
  await page.route("**/api/agent/token", (route) =>
    route.fulfill({ json: { token: "fixture-session-token" } }),
  );
  await page.route("**/api/agent/v1/chat/completions", async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const last = body.messages.at(-1);
    const asked = said(last);
    const call = asked.includes("highlight")
      ? ["highlight_text", { text: "Web Locks" }]
      : asked.includes("missing")
        ? ["highlight_text", { text: "not in the document" }]
        : ["docs_lookup", { q: "locks" }];
    const delta =
      last.role === "tool"
        ? { content: `The tool said: ${asked}` }
        : {
            tool_calls: [
              {
                index: 0,
                id: `call_${requests.length}`,
                type: "function",
                function: {
                  name: call[0],
                  arguments: JSON.stringify(call[1]),
                },
              },
            ],
          };
    const chunk = (data, finish_reason = null) =>
      `data: ${JSON.stringify({
        id: "fixture-response",
        model: MODEL,
        object: "chat.completion.chunk",
        created: 1,
        choices: [{ index: 0, delta: data, finish_reason }],
      })}\n\n`;
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        chunk({ role: "assistant", ...delta }) +
        chunk({}, last.role === "tool" ? "stop" : "tool_calls") +
        "data: [DONE]\n\n",
    });
  });
  return requests;
}

/** A small MCP server at `/mcp` of the page's origin, answering in plain JSON. */
async function mcpServer(page) {
  const seen = [];
  // By path: the address of the page ends in `/mcp` too.
  await page.route(
    (url) => url.pathname === "/mcp",
    async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.fulfill({ status: 405 });
      const body = request.postDataJSON();
      seen.push(body.method);
      if (body.id === undefined) return route.fulfill({ status: 202 });
      const reply = (result) =>
        route.fulfill({
          contentType: "application/json",
          headers: { "mcp-session-id": "fixture-session" },
          body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
        });
      if (body.method === "initialize")
        return reply({
          protocolVersion: body.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        });
      if (body.method === "tools/list")
        return reply({
          tools: [
            {
              name: "lookup",
              description: "Look something up in the documentation.",
              inputSchema: {
                type: "object",
                properties: { q: { type: "string" } },
                required: ["q"],
              },
            },
          ],
        });
      if (body.method === "tools/call")
        return reply({
          content: [
            {
              type: "text",
              text: `MCP result for ${body.params.arguments.q}`,
            },
          ],
        });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Method not found" },
        }),
      });
    },
  );
  return seen;
}

/**
 * A tool the page provides and a tool of an MCP server, in a real browser:
 * the model is offered both, each call asks first, the page's tool changes
 * the page, and the server's tool is called over HTTP.
 */
export async function checkProvidedTools(page, baseUrl) {
  const requests = await scriptModel(page);
  const mcp = await mcpServer(page);
  await page.goto(`${baseUrl}/tools.html?model=${MODEL}&mcp=/mcp`);
  await openChat(page);

  let previous = await send(page, "highlight");
  const question = approvals(page);
  await question.waitFor();
  assert.equal(await question.getAttribute("data-tool"), "highlight_text");
  // The arguments are shown as the model wrote them.
  assert.match(
    await page.getByTestId("approval-arguments").textContent(),
    /"text": "Web Locks"/,
  );
  assert.equal(await page.locator("#document mark").count(), 0);
  await answerApproval(page, "allow");
  await settle(page, previous);
  assert.equal(await page.locator("#document mark").textContent(), "Web Locks");
  assert.match(await results(page).last().textContent(), /highlighted/);
  const offered = requests[0].tools.map((tool) => tool.function.name);
  assert.deepEqual(offered, ["read_document", "docs_lookup", "highlight_text"]);

  // What the page's tool throws is a tool error, which the model reads.
  previous = await send(page, "missing");
  await answerApproval(page, "allow", { tool: "highlight_text" });
  await settle(page, previous);
  assert.equal(await results(page).last().getAttribute("data-error"), "true");
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    /does not contain that text/,
  );

  previous = await send(page, "lookup");
  await answerApproval(page, "allow", { tool: "docs_lookup" });
  await settle(page, previous);
  assert.match(
    await results(page).last().textContent(),
    /MCP result for locks/,
  );
  assert.deepEqual(
    mcp.filter((method) => !method.startsWith("notifications/")),
    ["initialize", "tools/list", "tools/call"],
  );
}

/**
 * The extension reads the page in front through its content script: the
 * script is put into the tab when the run starts, the panel asks, and only
 * then the page is read. The panel is a tab behind the page it reads.
 */
export async function checkExtensionTools(panel, marker) {
  const background = true;
  await openChat(panel, { background });
  await panel.getByTestId("chat-new").evaluate((element) => element.click());
  await panel
    .locator('[data-testid="run-status"][data-status="idle"]')
    .waitFor({ state: "attached" });
  let previous = await send(panel, "总结这个页面", { background });
  const question = approvals(panel);
  await question.waitFor({ state: "attached", timeout: 20000 });
  assert.equal(await question.getAttribute("data-tool"), "read_page_text");
  assert.equal(await results(panel).count(), 0, "the page was not read yet");
  await answerApproval(panel, "allow", { background });
  await settle(panel, previous);
  const read = await results(panel).last().textContent();
  assert.ok(read.includes(marker), `the tool result quotes the page: ${read}`);
  assert.match(read, /Title: Test document/);
  assert.match(read, /Address: http:\/\/127\.0\.0\.1/);
  assert.ok(
    (
      await panel.locator('[data-role="assistant"]').last().textContent()
    ).includes("Test document"),
  );

  // A no leaves the page unread, and the run goes on.
  previous = await send(panel, "再总结一次", { background });
  await answerApproval(panel, "deny", { background });
  await settle(panel, previous);
  assert.equal(await results(panel).last().getAttribute("data-error"), "true");
  assert.match(await results(panel).last().textContent(), /did not allow/);
}
