import assert from "node:assert/strict";

/**
 * Send a message from the session panel and wait for the run to complete with
 * an answer that quotes `marker`. `answer` is text only the expected model
 * writes, which tells this run's reply from an earlier one.
 */
export async function completeRun(
  page,
  marker,
  { background = false, answer = "" } = {},
) {
  await page.getByTestId("prompt").fill("读取当前文档");
  // A real click needs the tab in front. The extension case keeps another tab there.
  if (background)
    await page.getByTestId("send").evaluate((button) => button.click());
  else await page.getByTestId("send").click();
  await page.waitForFunction(
    ([quoted, written]) => {
      const status = document.querySelector('[data-testid="run-status"]');
      const reply = [
        ...document.querySelectorAll('[data-role="assistant"]'),
      ].at(-1)?.textContent;
      return (
        status?.getAttribute("data-status") === "completed" &&
        reply?.includes(quoted) &&
        reply.includes(written)
      );
    },
    [marker, answer],
    { timeout: 20000 },
  );
  const text = await page.locator('[data-role="tool"]').last().textContent();
  assert.ok(text?.includes(marker), "tool message should quote the document");
}

/**
 * What the panel shows of a finished run that used a tool, and what it lets
 * the user do with the session: rename it, and delete it. Leaves the panel on
 * a new session.
 */
export async function checkSession(page, marker) {
  // The transcript keeps the tool call with its state, the result and what each request used.
  await page
    .locator('[data-part="tool-call"][data-status="completed"]')
    .filter({ hasText: "read_document" })
    .first()
    .waitFor();
  const result = await page
    .locator('[data-part="tool-result"]')
    .last()
    .textContent();
  assert.ok(result?.includes(marker), "the tool result quotes the document");
  assert.equal(await page.getByTestId("usage").count(), 2, "one per request");
  assert.match(
    await page.getByTestId("run-usage").textContent(),
    /输入 [1-9]\d*.* · 输出 [1-9]\d* token/,
  );

  const picker = page.getByLabel("选择会话");
  const session = await picker.inputValue();
  const named = (title) =>
    page.locator(`[aria-label="选择会话"] option[value="${session}"]`, {
      hasText: title,
    });
  // A session is named after its first input until the user names it.
  await named("读取当前文档").waitFor({ state: "attached" });
  await page.getByTestId("session-rename").click();
  await page.getByTestId("session-title").fill("Renamed in the test");
  await page.getByTestId("session-rename-save").click();
  await named("Renamed in the test").waitFor({ state: "attached" });
  await page.reload();
  await named("Renamed in the test").waitFor({ state: "attached" });
  assert.equal(await picker.inputValue(), session, "the newest session opens");

  // Deleting asks once more, then takes the session and its transcript away for good.
  await page.locator('[data-role="assistant"]').first().waitFor();
  await page.getByTestId("session-delete").click();
  await page.getByTestId("session-delete").click();
  await page
    .locator(`[aria-label="选择会话"] option[value="${session}"]`)
    .waitFor({ state: "detached" });
  assert.equal(await page.locator(".pi-transcript article").count(), 0);
  await page.reload();
  await page.getByTestId("send").waitFor();
  assert.equal(
    await page
      .locator(`[aria-label="选择会话"] option[value="${session}"]`)
      .count(),
    0,
    "the session is gone after a reload",
  );
}
