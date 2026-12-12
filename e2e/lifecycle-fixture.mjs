import assert from "node:assert/strict";
import { answerApproval, openChat } from "./chat.mjs";
import { audit, axePath } from "./chat-fixture.mjs";

const status = (page) => page.getByTestId("run-status");
const assistant = (page) => page.locator('[data-role="assistant"]');
const user = (page) => page.locator('[data-role="user"]');
const running = (page) =>
  page.locator('[data-testid="run-status"][data-status="running"]');

/** An empty conversation. What is on screen afterwards belongs to the test. */
async function fresh(page) {
  await page.getByTestId("chat-new").click();
  await page
    .locator('[data-testid="run-status"][data-status="idle"]')
    .waitFor({ state: "attached" });
}
async function send(page, text) {
  await page.getByTestId("prompt").fill(text);
  await page.getByTestId("send").click();
}
/** Wait for the run on screen to end as `how`, and not be the run `previous`. */
async function ended(page, how = "completed", previous = "") {
  await page.waitForFunction(
    ({ element, how, previous }) =>
      element.dataset.status === how && element.dataset.run !== previous,
    { element: await status(page).elementHandle(), how, previous },
    { timeout: 30000 },
  );
}

/**
 * The host in a SharedWorker: a run takes more input while it is going, it
 * goes on when the tab that started it is closed, and a tool that a page
 * provides is run by that page.
 */
export async function checkSharedWorker(context, baseUrl) {
  const first = await context.newPage();
  await first.goto(`${baseUrl}/shared.html`);
  await openChat(first);
  await fresh(first);
  // An answer that takes several seconds to write.
  await send(first, "慢慢数");
  await running(first).waitFor({ state: "attached" });
  const run = await status(first).getAttribute("data-run");

  // More input while it runs: the same run takes it, and the transcript shows it at once.
  assert.equal(await first.getByTestId("cancel").count(), 1);
  await send(first, "顺便问好");
  await user(first).nth(1).filter({ hasText: "顺便问好" }).waitFor();
  assert.equal(await status(first).getAttribute("data-run"), run);
  assert.equal(await status(first).getAttribute("data-status"), "running");

  // Another tab of the application sees the same host, and the run in progress.
  const second = await context.newPage();
  await second.goto(`${baseUrl}/shared.html`);
  await openChat(second);
  await running(second).waitFor({ state: "attached" });
  assert.equal(await status(second).getAttribute("data-run"), run);

  // The tab that started the run goes away. The run does not.
  await first.close();
  assert.equal(await status(second).getAttribute("data-status"), "running");
  await ended(second);
  assert.equal(await status(second).getAttribute("data-run"), run);
  // The answer was written to its end, and then the input that came meanwhile was answered.
  await assistant(second).filter({ hasText: "数完了。" }).waitFor();
  assert.match(await assistant(second).last().textContent(), /收到：顺便问好/);
  assert.equal(await user(second).count(), 2);

  // The worker has no page. The tool that reads one runs in the tab that provides it.
  await fresh(second);
  await send(second, "读取当前文档");
  await ended(second, "completed", run);
  assert.match(
    await second.locator('[data-part="tool-result"]').last().textContent(),
    /由打开的标签页提供/,
  );
  await second.close();
}

/**
 * A page that is reloaded while a tool call waits leaves an interrupted run.
 * The chat offers to go on, asks what to do about the call whose outcome
 * nobody knows, and runs nothing before the user said so.
 */
export async function checkResume(page, baseUrl) {
  await page.goto(`${baseUrl}/tools.html`);
  await openChat(page);
  await fresh(page);
  await send(page, "读取文档");
  await page.getByTestId("approval").waitFor();
  const interrupted = await status(page).getAttribute("data-run");
  await page.reload();
  await openChat(page);

  const offer = page.getByTestId("resume");
  await offer.waitFor();
  assert.equal(await status(page).getAttribute("data-status"), "interrupted");
  assert.match(await offer.textContent(), /read_document/);
  // Neither answer is chosen for the user, and nothing goes on without one.
  const go = offer.getByTestId("resume-continue");
  assert.equal(await go.isDisabled(), true);
  assert.equal(await offer.locator("input:checked").count(), 0);
  await page.addScriptTag({ path: axePath });
  await audit(page, "#assistant", "an interrupted run that can go on");

  await offer.getByTestId("resume-fail").check();
  assert.equal(await go.isDisabled(), false);
  await go.click();
  // A new run that goes on from the old one. The user wrote nothing new.
  await page.waitForFunction(
    ({ element, interrupted }) =>
      element.dataset.status === "running" &&
      element.dataset.run !== interrupted,
    { element: await status(page).elementHandle(), interrupted },
  );
  assert.equal(await offer.count(), 0);
  assert.equal(await user(page).count(), 1);
  // The model asks for the tool again. That is a call like any other: it waits for a yes.
  await page.getByTestId("approval").waitFor();
  assert.equal(
    await page.locator('[data-part="tool-result"][data-error="false"]').count(),
    0,
    "nothing ran before the user allowed it",
  );
  await answerApproval(page, "allow");
  await ended(page, "completed", interrupted);
  assert.match(await assistant(page).last().textContent(), /Web Locks/);
}

/** One red pixel, as a PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * An image with a message: chosen, shown before it is sent, removable, sent,
 * drawn in the transcript from what the host stored, and still there after a
 * reload. `policyUrl` is the same page under a strict Content Security Policy.
 */
export async function checkImages(page, baseUrl, policyUrl) {
  for (const address of [baseUrl, policyUrl]) {
    await page.goto(address);
    await openChat(page);
    await fresh(page);
    const file = { name: "pixel.png", mimeType: "image/png", buffer: PIXEL };
    await page.getByTestId("attach-input").setInputFiles(file);
    const attached = page.getByTestId("attached");
    await attached.waitFor();
    // Taken away and chosen again: one image goes with the message.
    await attached.getByRole("button").click();
    await attached.waitFor({ state: "detached" });
    await page.getByTestId("attach-input").setInputFiles([
      file,
      // Not an image a run takes. It is left out.
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") },
    ]);
    await attached.waitFor();
    assert.equal(await attached.count(), 1);
    const previous = await status(page).getAttribute("data-run");
    await send(page, "看这张图");
    await ended(page, "completed", previous ?? "");
    assert.equal(await attached.count(), 0, "the composer is empty again");

    const drawn = async () => {
      const image = user(page).locator('img[data-part="image"]');
      await image.waitFor();
      // The browser decoded it: the content came back from the host intact.
      await page.waitForFunction(
        (element) => element.complete && element.naturalWidth === 1,
        await image.elementHandle(),
      );
      assert.equal(await image.getAttribute("alt"), "pixel.png");
    };
    await drawn();
    await page.reload();
    await openChat(page);
    await drawn();
  }
}

/**
 * A conversation that outgrows what the model can read: with a context window
 * of a few hundred tokens the second message does not fit, the first part is
 * summarized, the run completes, and the transcript shows where.
 */
export async function checkCompaction(page, baseUrl) {
  await page.goto(`${baseUrl}/?context=1200`);
  await openChat(page);
  await fresh(page);
  const marker = "Compaction marker 5150";
  await page.getByTestId("document").fill(marker);
  // About half of what the model may be sent.
  await send(page, `第一个问题。${"背景说明。".repeat(100)}`);
  await ended(page);
  assert.equal(await page.locator('[data-part="compaction"]').count(), 0);
  const first = await status(page).getAttribute("data-run");

  // Together with the first, more than fits.
  await send(page, `第二个问题。${"补充说明。".repeat(80)}`);
  await ended(page, "completed", first);
  const mark = page.locator('[data-part="compaction"]');
  assert.equal(await mark.count(), 1);
  assert.match(await mark.textContent(), /较早的消息已被摘要/);
  // Nothing left the transcript: the first message is still there to read.
  await user(page).first().filter({ hasText: "第一个问题" }).waitFor();
  // The mark stands between the second question and its answer.
  const order = await page
    .locator(".pi-transcript article")
    .evaluateAll((items) => items.map((item) => item.dataset.role));
  assert.equal(order[order.indexOf("note") - 1], "user");
  assert.equal(order.lastIndexOf("user"), order.indexOf("note") - 1);
  assert.match(await assistant(page).last().textContent(), new RegExp(marker));
  await page.addScriptTag({ path: axePath });
  await audit(page, "[data-pi-web-chat]", "a summarized conversation");
  await page.reload();
  await openChat(page);
  await mark.waitFor();
}
