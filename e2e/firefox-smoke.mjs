// Browser test in Firefox. Run `pnpm build` first: it drives the built web
// example, and the example extension's Firefox builds, in a Firefox that is
// installed on this machine.
//
//   node e2e/firefox-smoke.mjs [--web-only]
//
// Playwright drives a stock Firefox over WebDriver BiDi, so no patched build
// is needed. FIREFOX_PATH selects the executable; without it Playwright looks
// in the usual places. BiDi cannot open an extension's own pages, so the
// extension is checked through the chat inside a web page, which is a client
// of the same background, and the sidebar is not opened. The extension is
// installed as a temporary add-on over Firefox's remote debugging protocol.

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkA2ui, checkA2uiCsp, checkA2uiEmbed } from "./a2ui-fixture.mjs";
import { APP_PAGE, checkSession, completeRun, openChat } from "./chat.mjs";
import {
  A2UI_POLICY,
  checkAccessibility,
  checkElement,
  checkEmbed,
  checkFollowing,
  checkIsolation,
  checkKeyboard,
  checkStrictCsp,
  isolationPages,
  STRICT_POLICY,
} from "./chat-fixture.mjs";
import {
  driveFirefox,
  freePort,
  installTemporaryAddon,
  launchFirefox,
} from "./firefox-driver.mjs";
import { checkGateway } from "./gateway-fixture.mjs";
import {
  checkCompaction,
  checkImages,
  checkResume,
  checkSharedWorker,
} from "./lifecycle-fixture.mjs";
import { startModelEndpoint } from "./model-endpoint.mjs";
import {
  checkPageChat,
  pageChatRoutes,
  withPageChat,
} from "./page-chat-fixture.mjs";
import { checkWebProviders } from "./provider-fixture.mjs";
import { checkSite, checkSiteCsp } from "./site-fixture.mjs";
import { serveStatic } from "./static-server.mjs";
import {
  checkApprovalPrompts,
  checkApprovals,
  checkProvidedTools,
} from "./tools-fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(root, "examples/web/dist");
const temp = await mkdtemp(join(tmpdir(), "pi-firefox-test-"));
const webOnly = process.argv.includes("--web-only");

/**
 * A run of the background that nobody watches outlives the idle time after
 * which Firefox suspends an event page, 30 seconds: the adapter calls the
 * extension API while the host has work. The demo model counts to 1,200 at
 * twenty a second, a minute, while no client is connected, and the chat finds
 * the whole answer when it comes back.
 */
async function checkLongRun(page, url) {
  await page.goto(`${url}/page-chat`);
  await page.getByTestId("chat-window").waitFor({ timeout: 20000 });
  await page.getByTestId("chat-new").click();
  const input = "慢慢数到 1200";
  await page.getByTestId("prompt").fill(input);
  await page.getByTestId("send").click();
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: "1 2 3" })
    .first()
    .waitFor({ timeout: 20000 });
  // Close the chat and leave the page: no client is connected after this.
  await page.getByTestId("chat-close").click();
  await page.goto("about:blank");
  await page.waitForTimeout(80_000);
  await page.goto(`${url}/page-chat`);
  await page.getByTestId("chat-window").waitFor({ timeout: 20000 });
  await page.getByTestId("sessions-toggle").click();
  await page.getByTestId("session-item").filter({ hasText: input }).click();
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: "1200 数完了。" })
    .first()
    .waitFor({ timeout: 10000 });
  assert.equal(
    await page.getByTestId("run-status").getAttribute("data-status"),
    "completed",
  );
  await page.getByTestId("chat-close").click();
}

/**
 * The example extension's Firefox build, in a browser of its own: the page
 * chat runs a page tool through the event page, and a long run outlives the
 * idle time.
 */
async function checkExtension(build, label, url) {
  const extension = join(temp, label);
  await cp(resolve(root, `examples/extension/${build}`), extension, {
    recursive: true,
  });
  const manifestPath = join(extension, "manifest.json");
  const manifest = withPageChat(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  // Simulate the user's grant for this loopback fixture in the test copy.
  if (manifest.manifest_version === 2)
    manifest.permissions = [...manifest.permissions, "http://127.0.0.1/*"];
  else
    manifest.host_permissions = [
      ...(manifest.host_permissions ?? []),
      "http://127.0.0.1/*",
    ];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const port = await freePort();
  const context = await launchFirefox(join(temp, `profile-${label}`), port);
  try {
    const id = await installTemporaryAddon(port, extension);
    assert.equal(id, manifest.browser_specific_settings.gecko.id);
    const page = await driveFirefox(context);
    await checkPageChat(page, url);
    console.log(
      `PASS ${label}: chat inside a web page under a strict policy, a content-script client of the event page, a page tool after an approval, keys kept from the page`,
    );
    await checkLongRun(page, url);
    console.log(
      `PASS ${label}: a run with no client connected outlives the event page's idle time`,
    );
  } finally {
    await context.close();
  }
}

let context;
let endpoint;
let server;
try {
  server = await serveStatic(webRoot, {
    "/test-document": {
      body: "<title>Test document</title><article>Extension document marker 7281</article>",
    },
    "/strict-csp": {
      file: APP_PAGE,
      headers: { "Content-Security-Policy": "connect-src 'self'" },
    },
    "/csp": {
      file: APP_PAGE,
      headers: { "Content-Security-Policy": STRICT_POLICY },
    },
    "/csp-embed": {
      file: "/embed.html",
      headers: { "Content-Security-Policy": STRICT_POLICY },
    },
    "/csp-a2ui": {
      file: "/a2ui.html",
      headers: { "Content-Security-Policy": A2UI_POLICY },
    },
    // The tool site, under the same policy with no exception.
    "/csp-site": {
      file: "/index.html",
      headers: { "Content-Security-Policy": STRICT_POLICY },
    },
    ...isolationPages(await readFile(resolve(webRoot, "embed.html"), "utf8")),
    ...pageChatRoutes(),
    // Tab past the page's last control, here one in the chat's shadow root,
    // takes the focus out of the page. Headless, the page does not get it
    // back: keys still arrive, but no button acts on them. So the keyboard
    // check runs on the same page with a control after the chat, as most
    // pages have.
    "/keyboard": {
      body: (await readFile(resolve(webRoot, `.${APP_PAGE}`), "utf8")).replace(
        "</main>",
        '</main><button type="button">After the chat</button>',
      ),
    },
  });
  const url = server.url;
  endpoint = await startModelEndpoint();
  context = await launchFirefox(join(temp, "profile-web"));
  console.log(`Firefox ${context.browser()?.version() ?? ""}`.trim());
  const page = await driveFirefox(context);
  await page.goto(`${url}${APP_PAGE}`);
  const marker = "Web document marker 3792";
  await page.getByTestId("document").fill(marker);
  await completeRun(page, marker);
  await page.reload();
  await openChat(page);
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: marker })
    .first()
    .waitFor();
  console.log("PASS web tool round trip and persisted transcript after reload");
  await checkSession(page, marker);
  console.log(
    "PASS tool call, result and usage shown, session renamed and deleted",
  );
  await checkGateway(page, url);
  console.log("PASS browser pi-ai gateway streaming and tool result");
  await checkWebProviders(page, url, endpoint);
  await checkEmbed(page, url);
  console.log(
    "PASS page without a framework: one call, suggestions, tool run, own tool card, content below each answer and in the header, handle, labels replaced",
  );
  await checkElement(page, url);
  console.log(
    "PASS custom element: attributes, client property, methods, events, state for a launcher, suggestions",
  );
  await checkIsolation(page, url);
  console.log(
    "PASS style isolation both ways, with custom properties and parts crossing",
  );
  await checkStrictCsp(context, url);
  console.log("PASS strict Content Security Policy without an exception");
  await checkA2ui(page, url);
  console.log(
    "PASS generated interface: form drawn and submitted once, invalid block withheld, same after reload, links and media contained, text without a renderer",
  );
  await checkA2uiCsp(context, url);
  console.log(
    "PASS generated interface under a strict Content Security Policy",
  );
  await checkA2uiEmbed(page, url);
  console.log("PASS generated interface in a page without a framework");
  await checkApprovals(page, url);
  console.log(
    "PASS tool approval: nothing runs before the answer and the call reads as waiting, a no is a tool error, a yes for the chat is asked once",
  );
  await checkProvidedTools(page, url);
  console.log(
    "PASS a tool the page provides and a tool of an MCP server, each after an approval",
  );
  await checkApprovalPrompts(page, url);
  console.log(
    "PASS approval prompt: in the host's words, a no when nobody answers in time, the application's own card",
  );
  await checkResume(page, url);
  console.log(
    "PASS interrupted run: the chat offers to go on, and runs nothing before a yes",
  );
  await checkImages(page, `${url}${APP_PAGE}`, `${url}/csp`);
  console.log(
    "PASS image with a message, drawn from the store, also under a strict Content Security Policy",
  );
  await checkCompaction(page, url);
  console.log(
    "PASS conversation longer than the context window: summarized, completed, marked in the transcript",
  );
  await checkSharedWorker(context, url);
  console.log(
    "PASS SharedWorker host: input during a run, the run survives the tab that started it, a page's tool runs in that page",
  );
  await checkKeyboard(page, `${url}/keyboard`);
  console.log(
    "PASS keyboard only: open, write, send, reach every control, close",
  );
  await checkFollowing(page, `${url}${APP_PAGE}`);
  console.log("PASS transcript follows output until the reader scrolls away");
  await checkAccessibility(page, url);
  console.log("PASS automated accessibility check, every view, light and dark");
  await checkSite(page, url);
  console.log(
    "PASS tool site: tools, suggestions, an assistant that reads without asking and asks before each change, the tools an answer used, a no, undo, reload, settings, theme, language, keyboard, the panel closed from the chat, accessibility of the whole page",
  );
  await checkSiteCsp(context, url);
  console.log(
    "PASS tool site under a strict Content Security Policy without an exception",
  );
  await context.close();
  context = undefined;
  if (!webOnly) {
    await checkExtension("dist-firefox-mv2", "Firefox MV2 extension", url);
    await checkExtension("dist-firefox-mv3", "Firefox MV3 extension", url);
  }
} finally {
  await context?.close();
  endpoint?.close();
  server?.close();
  await rm(temp, { recursive: true, force: true });
}
