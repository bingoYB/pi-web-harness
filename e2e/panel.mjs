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
