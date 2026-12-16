// A measurement, not a test: what a very long session costs, in a real browser
// with a real IndexedDB. Run `pnpm build` first.
//
//   node e2e/bench-sessions.mjs [messages...]     default: 1000 10000 50000
//
// For each size it starts with an empty profile, completes one run of the web
// example with the offline demo model, and then copies that run's records in
// the database until the session has that many messages. A real session of
// that length would have been written the same way, one run after another. It
// then loads the page again and measures what a user would wait for: the list
// of sessions, the long session on screen, and one more run in it.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { openChat } from "./chat.mjs";
import { serveStatic } from "./static-server.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const DATABASE = "pi-web-document-demo";
// A model that reads everything, so that summarizing is not what is measured.
const QUERY = "/react.html?context=1000000000";
const sizes = process.argv
  .slice(2)
  .map(Number)
  .filter((size) => size > 0);
if (!sizes.length) sizes.push(1000, 10000, 50000);

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const found = [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].find((path) => existsSync(path));
  if (!found) throw new Error("Set CHROMIUM_PATH to a Chromium-based browser.");
  return found;
}

const status = (page) => page.getByTestId("run-status");
/** Send `text` and wait for the run to complete. Resolves to how long that took. */
async function run(page, text) {
  const previous = (await status(page).getAttribute("data-run")) ?? "";
  await page.getByTestId("prompt").fill(text);
  const started = Date.now();
  await page.getByTestId("send").click();
  await page.waitForFunction(
    ({ element, previous }) =>
      element.dataset.status === "completed" &&
      element.dataset.run !== previous,
    { element: await status(page).elementHandle(), previous },
    { timeout: 120000 },
  );
  return Date.now() - started;
}

/**
 * Make the newest session `size` messages long by repeating its one run.
 * Every copy gets ids of its own, as separate runs would have.
 */
const grow = (page, size) =>
  page.evaluate(
    async ({ name, size }) => {
      const request = (r) =>
        new Promise((done, fail) => {
          r.onsuccess = () => done(r.result);
          r.onerror = () => fail(r.error);
        });
      const db = await request(indexedDB.open(name));
      const read = db.transaction(["sessions", "messages", "entries"]);
      const sessions = await request(read.objectStore("sessions").getAll());
      const session = sessions.sort((a, b) => b.updatedAt - a.updatedAt)[0];
      const range = IDBKeyRange.bound([session.id, 0], [session.id, []]);
      const messages = await request(
        read.objectStore("messages").getAll(range),
      );
      const entries = await request(read.objectStore("entries").getAll(range));
      const runMessages = JSON.stringify(messages.map((row) => row.message));
      const runEntries = JSON.stringify(entries.map((row) => row));
      // Whatever names one thing in the run: its messages, the run, a tool call.
      const ids = [
        ...new Set(
          `${runMessages}${runEntries}`.match(
            /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|tool:\d+:[a-z0-9]+/g,
          ) ?? [],
        ),
      ].filter((id) => id !== session.id);
      const started = performance.now();
      let messageCount = messages.length;
      let entryCount = entries.length;
      let characters = 0;
      while (messageCount < size) {
        const tx = db.transaction(["messages", "entries"], "readwrite");
        // A few thousand records to a transaction, as much as a long run writes.
        for (let n = 0; n < 500 && messageCount < size; n++) {
          let copyMessages = runMessages;
          let copyEntries = runEntries;
          for (const id of ids) {
            const next = id.startsWith("tool:")
              ? `tool:${messageCount}:${Math.random().toString(36).slice(2)}`
              : crypto.randomUUID();
            copyMessages = copyMessages.split(id).join(next);
            copyEntries = copyEntries.split(id).join(next);
          }
          characters += copyMessages.length;
          for (const message of JSON.parse(copyMessages))
            tx.objectStore("messages").put({
              sessionId: session.id,
              index: messageCount++,
              message,
            });
          for (const entry of JSON.parse(copyEntries))
            tx.objectStore("entries").put({
              ...entry,
              sessionId: session.id,
              index: entryCount++,
            });
        }
        await new Promise((done, fail) => {
          tx.oncomplete = done;
          tx.onerror = () => fail(tx.error);
        });
      }
      const write = db.transaction("sessions", "readwrite");
      write.objectStore("sessions").put({
        ...session,
        messageCount,
        entryCount,
        updatedAt: Date.now(),
      });
      await new Promise((done, fail) => {
        write.oncomplete = done;
        write.onerror = () => fail(write.error);
      });
      db.close();
      return {
        id: session.id,
        messages: messageCount,
        entries: entryCount,
        perRun: messages.length,
        megabytes: characters / 1e6,
        seedMs: Math.round(performance.now() - started),
      };
    },
    { name: DATABASE, size },
  );

/** Load the page and wait until the newest session is on screen. Resolves to how long that took. */
async function load(page, url, shown) {
  const started = Date.now();
  await page.goto(url + QUERY);
  await openChat(page);
  await shown.waitFor({ state: "attached", timeout: 120000 });
  return Date.now() - started;
}

async function measure(url, size) {
  const temp = await mkdtemp(join(tmpdir(), "pi-web-bench-"));
  const context = await chromium.launchPersistentContext(
    join(temp, "profile"),
    { executablePath: findChromium(), headless: true },
  );
  try {
    const page = await context.newPage();
    const answer = page.locator('[data-role="assistant"]').last();
    // Drawn only when a session has more messages than the transcript shows at first.
    const earlier = page.getByTestId("earlier");
    await page.goto(url + QUERY);
    await openChat(page);
    // A page of text, so that a tool result is the size one usually is.
    const text = "A paragraph of the benchmark document. ".repeat(50);
    await page.getByTestId("document").fill(text);
    // A session that stays short, to switch away to and to compare with.
    await run(page, "读取当前文档");
    await page.getByTestId("chat-new").click();
    await page
      .locator('[data-testid="run-status"][data-status="idle"]')
      .waitFor({ state: "attached" });
    // The first run of a page also loads what a run needs, so it is not counted.
    await run(page, "读取当前文档");
    const short = [];
    for (let n = 0; n < 3; n++) short.push(await run(page, "读取当前文档"));
    const loadShortMs = await load(page, url, answer);

    const seeded = await grow(page, size);
    const loadMs = await load(page, url, earlier);
    await page.getByTestId("document").fill(text);
    const drawn = await page.locator(".pi-transcript article").count();
    const heap = await page.evaluate(
      () => performance.memory?.usedJSHeapSize ?? 0,
    );

    // From one session to the other within the page, which is what a click costs.
    await page.getByTestId("sessions-toggle").click();
    const items = page.getByTestId("session-item");
    await items.first().waitFor();
    let started = Date.now();
    await page
      .locator(
        `[data-testid="session-item"]:not([data-session-id="${seeded.id}"])`,
      )
      .first()
      .click();
    await earlier.waitFor({ state: "detached" });
    await answer.waitFor({ state: "attached" });
    const switchShortMs = Date.now() - started;
    // A floating chat puts the list away once a session was picked.
    const long = page.locator(
      `[data-testid="session-item"][data-session-id="${seeded.id}"]`,
    );
    if (!(await long.isVisible()))
      await page.getByTestId("sessions-toggle").click();
    await long.waitFor({ state: "visible" });
    started = Date.now();
    await long.click();
    await earlier.waitFor({ state: "attached", timeout: 120000 });
    const switchMs = Date.now() - started;

    const longRuns = [];
    for (let n = 0; n < 3; n++) longRuns.push(await run(page, "读取当前文档"));
    const usage = await page.evaluate(
      async () => (await navigator.storage.estimate()).usage ?? 0,
    );
    assert.ok(seeded.messages >= size);
    const median = (values) => [...values].sort((a, b) => a - b)[1];
    return {
      messages: seeded.messages,
      "transcript MB": Number(seeded.megabytes.toFixed(1)),
      "stored MB": Math.round(usage / 1e6),
      "seed ms": seeded.seedMs,
      "page load, short ms": loadShortMs,
      "page load, long ms": loadMs,
      "switch to short ms": switchShortMs,
      "switch to long ms": switchMs,
      "messages drawn": drawn,
      "heap MB": Math.round(heap / 1e6),
      "run, short ms": median(short),
      "run, long ms": median(longRuns),
    };
  } finally {
    await context.close();
    await rm(temp, { recursive: true, force: true });
  }
}

const server = await serveStatic(resolve(root, "examples/web/dist"));
try {
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
  });
  const version = browser.version();
  await browser.close();
  console.log(`Chrome ${version}`);
  const results = [];
  for (const size of sizes) {
    const result = await measure(server.url, size);
    results.push(result);
    console.log(JSON.stringify(result));
  }
  console.table(results);
} finally {
  await server.close();
}
