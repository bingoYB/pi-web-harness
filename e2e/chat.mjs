import assert from "node:assert/strict";

/**
 * The React example with a document and a floating chat, which most checks
 * drive. The tool site at `/` has checks of its own, in site-fixture.mjs.
 */
export const APP_PAGE = "/react.html";

// A real click needs the tab in front. The extension case keeps another tab there.
const press = (locator, background) =>
  background ? locator.evaluate((element) => element.click()) : locator.click();

/** Make sure the chat window is on screen. A floating chat starts closed. */
export async function openChat(page, { background = false } = {}) {
  await page
    .locator('[data-testid="chat-launcher"], [data-testid="chat-window"]')
    .first()
    .waitFor({ state: "attached" });
  const launcher = page.getByTestId("chat-launcher");
  if (
    (await launcher.count()) &&
    (await launcher.getAttribute("aria-expanded")) !== "true"
  )
    await press(launcher, background);
  await page.getByTestId("prompt").waitFor({ state: "attached" });
}

/**
 * Answer the tool call that waits for the user: `allow`, `always` or `deny`.
 * The buttons work a moment after the question appears, so wait for that.
 */
export async function answerApproval(
  page,
  how = "allow",
  { background = false, tool } = {},
) {
  const question = page.locator(
    tool
      ? `[data-testid="approval"][data-tool="${tool}"]`
      : '[data-testid="approval"]',
  );
  await question.first().waitFor({ state: "attached", timeout: 20000 });
  const button = question.first().getByTestId(`approval-${how}`);
  await page.waitForFunction(
    (element) => !element.disabled,
    await button.elementHandle(),
  );
  await press(button, background);
}

/** Show the settings page of the chat. */
export async function openSettings(page, options) {
  await openChat(page, options);
  if (!(await page.getByTestId("settings-view").count()))
    await press(page.getByTestId("settings-open"), options?.background);
  await page.getByTestId("settings-view").waitFor({ state: "attached" });
}

/**
 * Send a message in a new session and wait for the run to complete with an
 * answer that quotes `marker`. `answer` is text only the expected model
 * writes. `model` picks one in the composer first. `toolResult: false` skips
 * the check of the default tool card, for a page that draws its own.
 * `approve` allows the tool call the run asks about.
 */
export async function completeRun(
  page,
  marker,
  {
    background = false,
    answer = "",
    model,
    toolResult = true,
    approve = false,
  } = {},
) {
  await openChat(page, { background });
  // A new session, so that everything on screen afterwards belongs to this run.
  await press(page.getByTestId("chat-new"), background);
  await page
    .locator('[data-testid="run-status"][data-status="idle"]')
    .waitFor({ state: "attached" });
  if (model !== undefined) await page.getByTestId("model").selectOption(model);
  await page.getByTestId("prompt").fill("读取当前文档");
  await press(page.getByTestId("send"), background);
  // `approve` says the tool asks first: allow it.
  if (approve) await answerApproval(page, "allow", { background });
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ state: "attached", timeout: 20000 });
  const reply = await page
    .locator('[data-role="assistant"]')
    .last()
    .textContent();
  assert.ok(
    reply?.includes(marker) && reply.includes(answer),
    `the answer should quote the document: ${reply}`,
  );
  if (!toolResult) return;
  const text = await page
    .locator('[data-part="tool-result"]')
    .last()
    .textContent();
  assert.ok(text?.includes(marker), "the tool result quotes the document");
}

/**
 * What the chat shows of a finished run that used a tool, and what it lets
 * the user do with the session: find it, rename it, and delete it.
 */
export async function checkSession(page, marker) {
  // The transcript keeps the tool call with its state, the result and what each request used.
  await page
    .locator(
      '[data-part="tool-call"][data-status="completed"][data-tool="read_document"]',
    )
    .first()
    .waitFor({ state: "attached" });
  const result = await page
    .locator('[data-part="tool-result"]')
    .last()
    .textContent();
  assert.ok(result?.includes(marker), "the tool result quotes the document");
  assert.equal(await page.getByTestId("usage").count(), 2, "one per request");
  assert.match(
    await page.getByTestId("run-usage").textContent(),
    /输入 [1-9]\d*.*· 输出 [1-9]\d* token/,
  );

  await page.getByTestId("sessions-toggle").click();
  const current = page.locator(
    '[data-testid="session-item"][data-active="true"]',
  );
  // A session is named after its first input until the user names it.
  await current.filter({ hasText: "读取当前文档" }).waitFor();
  const session = await current.getAttribute("data-session-id");
  const item = page.locator(
    `[data-testid="session-item"][data-session-id="${session}"]`,
  );
  await item.getByTestId("session-rename").click();
  await page.getByTestId("session-title").fill("Renamed in the test");
  await page.getByTestId("session-rename-save").click();
  await item.filter({ hasText: "Renamed in the test" }).waitFor();
  // The header follows, because it shows the same session.
  await page
    .getByTestId("chat-title")
    .filter({ hasText: "Renamed in the test" })
    .waitFor({ state: "attached" });

  // Search goes by title, whatever the case.
  await page.getByTestId("session-search").fill("renamed IN");
  await item.waitFor();
  await page.getByTestId("session-search").fill("no such chat");
  await item.waitFor({ state: "detached" });
  await page.getByTestId("session-search").fill("");
  await item.waitFor();

  await page.reload();
  await openChat(page);
  // The newest session opens, under the name it was given.
  await page
    .getByTestId("chat-title")
    .filter({ hasText: "Renamed in the test" })
    .waitFor();
  await page.locator('[data-role="assistant"]').first().waitFor();

  // Deleting asks once more, then takes the session and its transcript away for good.
  await page.getByTestId("sessions-toggle").click();
  await item.getByTestId("session-delete").click();
  await page.getByTestId("session-delete-confirm").click();
  await item.waitFor({ state: "detached" });
  assert.equal(await page.locator(".pi-transcript article").count(), 0);
  await page.reload();
  await openChat(page);
  await page.getByTestId("sessions-toggle").click();
  await page.getByTestId("session-search").waitFor();
  assert.equal(await item.count(), 0, "the session is gone after a reload");
}
