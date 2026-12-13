import assert from "node:assert/strict";
import { answerApproval } from "./chat.mjs";
import { STRICT_POLICY } from "./chat-fixture.mjs";

// The chat inside a web page, as the extension example puts it there: a
// content script that is a client of the background, on a page whose Content
// Security Policy allows nothing from outside.

export const PAGE_CHAT_MARKER = "Page chat marker 5150";
const PROMPT = "这个网页讲了什么";

/**
 * Routes for the static server: the page the chat goes into, and a script of
 * the page's own that records what the page can observe.
 */
export function pageChatRoutes() {
  return {
    "/page-chat": {
      body: `<!doctype html><title>Page chat document</title><script src="/page-chat-observer.js"></script><article>${PAGE_CHAT_MARKER}</article>`,
      headers: { "Content-Security-Policy": STRICT_POLICY },
    },
    "/page-chat-observer.js": {
      body: `
        const seen = { capture: 0, bubble: 0, input: 0, violations: [] };
        window.pageObserved = seen;
        window.addEventListener("keydown", () => seen.capture++, true);
        document.addEventListener("keydown", () => seen.bubble++);
        document.addEventListener("input", () => seen.input++);
        document.addEventListener("securitypolicyviolation", (event) =>
          seen.violations.push(event.violatedDirective + " " + event.blockedURI));
      `,
      headers: { "Content-Type": "application/javascript" },
    },
  };
}

/**
 * What the test's copy of the extension needs: the page chat in the page
 * above without a click, in a shadow root the test can reach. The example
 * attaches a closed one otherwise.
 */
export function withPageChat(manifest) {
  return {
    ...manifest,
    version_name: "test-open-root",
    content_scripts: [
      ...(manifest.content_scripts ?? []),
      { matches: ["http://127.0.0.1/page-chat*"], js: ["page-chat.js"] },
    ],
  };
}

const status = (page) => page.getByTestId("run-status");
const results = (page) => page.locator('[data-part="tool-result"]');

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
 * The page chat is a full client: it starts a run that reads the page after
 * the user allowed it, it lists the session and finds it again after a
 * reload. It draws under the page's strict policy without a violation. What
 * the user types does not reach the page's own handlers, except a listener
 * in the capture phase, which the threat model says. Closing it takes it off
 * the page. Returns the title of the session it made.
 */
export async function checkPageChat(page, url) {
  await page.goto(`${url}/page-chat`);
  await page.bringToFront();
  const chatWindow = page.getByTestId("chat-window");
  await chatWindow.waitFor({ timeout: 20000 });
  // The chat's own style sheet applies inside the page.
  assert.equal(
    await chatWindow.evaluate((element) => getComputedStyle(element).position),
    "fixed",
  );
  // Settings are not offered: the background refuses them to a content script.
  assert.equal(await page.getByTestId("settings-open").count(), 0);
  await page.getByTestId("chat-new").click();
  await status(page).waitFor({ state: "attached" });

  const prompt = page.getByTestId("prompt");
  await prompt.pressSequentially("Hello");
  const observed = () => page.evaluate(() => window.pageObserved);
  const typed = await observed();
  assert.ok(typed.capture >= 5, "a capture listener of the page sees keys");
  assert.equal(typed.bubble, 0, "keys stop at the chat");
  assert.equal(typed.input, 0, "input stops at the chat");

  await prompt.fill(PROMPT);
  const previous = await status(page).getAttribute("data-run");
  await page.getByTestId("send").click();
  await answerApproval(page, "allow", { tool: "read_page_text" });
  await settle(page, previous);
  const read = await results(page).last().textContent();
  assert.ok(read.includes(PAGE_CHAT_MARKER), `the tool read the page: ${read}`);
  assert.match(read, /Title: Page chat document/);

  assert.deepEqual((await observed()).violations, []);

  // The session is in the store of the background, where every client finds it.
  await page.getByTestId("sessions-toggle").click();
  await page
    .locator('[data-testid="session-item"][data-active="true"]')
    .filter({ hasText: PROMPT })
    .waitFor();
  await page.reload();
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: "Page chat document" })
    .first()
    .waitFor({ timeout: 20000 });
  assert.deepEqual((await observed()).violations, []);

  await page.getByTestId("chat-close").click();
  await page.locator("pi-web-page-chat").waitFor({ state: "detached" });
  return PROMPT;
}
