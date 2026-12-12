// Measures how long a run in the extension's service worker survives with the
// side panel closed, without and with the adapter's keep-alive. Not part of
// the test run: it takes about four minutes, and what it measures is Chrome's
// behaviour, which a test of ours cannot fix.
//
//   pnpm build && node e2e/lifetime.mjs
//
// A debugger keeps a service worker alive. So the browser is started here as
// its own process, and nothing is connected to it while the run is left alone.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { openChat } from "./chat.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
/** How far the demo model counts, which takes it about a minute and a half. */
const COUNT = 1200;
/** How long the run is left alone, in seconds. Longer than the run takes. */
const ALONE = 135;
const DATABASE = "pi-extension-document-demo";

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

const sleep = (seconds) =>
  new Promise((done) => setTimeout(done, seconds * 1000));

/** What the store holds of the newest run: read in a page of the extension. */
const stored = (page) =>
  page.evaluate(
    (name) =>
      new Promise((done, fail) => {
        const open = indexedDB.open(name);
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(["runs", "messages"]);
          const runs = tx.objectStore("runs").getAll();
          const messages = tx.objectStore("messages").getAll();
          tx.oncomplete = () => {
            const run = runs.result.sort(
              (a, b) => b.startedAt - a.startedAt,
            )[0];
            const text = messages.result
              .filter((record) => record.message.runId === run.id)
              .flatMap((record) => record.message.parts)
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(" ");
            open.result.close();
            done({
              status: run.status,
              text,
              seconds: ((run.endedAt ?? run.startedAt) - run.startedAt) / 1000,
            });
          };
        };
      }),
    DATABASE,
  );

async function measure(keepAlive) {
  const temp = await mkdtemp(join(tmpdir(), "pi-lifetime-"));
  const extension = join(temp, "extension");
  await cp(resolve(root, "examples/extension/dist"), extension, {
    recursive: true,
  });
  if (!keepAlive) {
    const path = join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    await writeFile(
      path,
      JSON.stringify({ ...manifest, version_name: "no-keep-alive" }),
    );
  }
  const chrome = spawn(
    findChromium(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(temp, "profile")}`,
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  try {
    const endpoint = await new Promise((done, fail) => {
      let output = "";
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const found = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (found) done(found[1]);
      });
      chrome.once("exit", () => fail(new Error(`Chrome exited: ${output}`)));
    });
    let browser = await chromium.connectOverCDP(endpoint);
    const cdp = await browser.newBrowserCDPSession();
    const { id } = await cdp.send("Extensions.loadUnpacked", {
      path: extension,
    });
    const address = `chrome-extension://${id}/index.html`;
    let panel = await browser.contexts()[0].newPage();
    await panel.goto(address);
    await openChat(panel);
    await panel.getByTestId("prompt").fill(`慢慢数到 ${COUNT}`);
    await panel.getByTestId("send").click();
    await panel
      .locator('[data-testid="run-status"][data-status="running"]')
      .waitFor({ state: "attached" });
    const started = Date.now();
    // The panel closes, and with it the last page that talks to the worker.
    await panel.close();
    // Nothing is connected to the browser from here on.
    await browser.close();
    await sleep(ALONE);

    browser = await chromium.connectOverCDP(endpoint);
    panel = await browser.contexts()[0].newPage();
    await panel.goto(address);
    // Opening the panel reads the session, which settles a run whose worker is gone.
    await openChat(panel);
    await panel
      .locator('[data-testid="run-status"]:not([data-status="running"])')
      .waitFor({ state: "attached", timeout: 60000 });
    const { status, text, seconds } = await stored(panel);
    const numbers = text.match(/\d+/g) ?? [];
    await browser.close();
    return {
      keepAlive,
      status,
      counted: Number(numbers.at(-1) ?? 0),
      // What was written, which is what tells how long the worker wrote.
      characters: text.length,
      // From the start of the run to its end. For an interrupted run the end
      // is when the panel was opened again, not when the worker stopped.
      seconds: Math.round(seconds),
      alone: Math.round((Date.now() - started) / 1000),
    };
  } finally {
    chrome.kill();
    await new Promise((done) => chrome.once("exit", done));
    await rm(temp, { recursive: true, force: true });
  }
}

const without = await measure(false);
const kept = await measure(true);
// The run that finished gives the pace: characters written per second.
assert.equal(kept.status, "completed", JSON.stringify(kept));
assert.equal(kept.counted, COUNT);
// It has to end while nothing is attached, or the panel that was opened again
// would have kept the worker awake for the rest of it.
assert.ok(
  kept.seconds < ALONE,
  `the run took ${kept.seconds} s, which is longer than the ${ALONE} s it was left alone`,
);
const pace = kept.characters / kept.seconds;
/** How long a worker wrote, from how much it wrote. */
const wrote = (result) => Math.round(result.characters / pace);
const version = await (async () => {
  const chrome = spawn(findChromium(), ["--version"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  let out = "";
  for await (const chunk of chrome.stdout) out += chunk;
  return out.trim();
})();
console.log(version);
console.log(
  `Demo model counting to ${COUNT}, panel closed and nothing attached for ${ALONE} s.`,
);
for (const result of [without, kept])
  console.log(
    `keepAlive ${result.keepAlive ? "on " : "off"}: run ${result.status}, counted to ${result.counted} of ${COUNT}, which is about ${wrote(result)} s of writing`,
  );
console.log(JSON.stringify({ without, kept }));
