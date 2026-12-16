// Browser smoke test. Run `pnpm build` first: it drives the built examples
// in a locally installed Chromium-based browser.
//
//   node e2e/browser-smoke.mjs [--web-only]
//
// CHROMIUM_PATH selects the executable. The MV3 case needs a browser that can
// load unpacked extensions over CDP, which branded Chrome builds may refuse.

import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
  checkA2ui,
  checkA2uiCsp,
  checkA2uiEmbed,
  checkExtensionA2ui,
} from "./a2ui-fixture.mjs";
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
import {
  checkExtensionProviders,
  checkWebProviders,
} from "./provider-fixture.mjs";
import { checkSite, checkSiteCsp } from "./site-fixture.mjs";
import { serveStatic } from "./static-server.mjs";
import {
  checkApprovalPrompts,
  checkApprovals,
  checkExtensionTools,
  checkProvidedTools,
} from "./tools-fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(root, "examples/web/dist");
const temp = await mkdtemp(join(tmpdir(), "pi-browser-test-"));
const extension = join(temp, "extension");
const webOnly = process.argv.includes("--web-only");

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const candidates =
    {
      linux: [
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome",
      ],
      darwin: [
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      ],
      win32: [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      ],
    }[process.platform] ?? [];
  const found = candidates.find((path) => existsSync(path));
  if (!found)
    throw new Error(
      "No Chromium-based browser found. Set CHROMIUM_PATH to its executable.",
    );
  return found;
}

let context;
let endpoint;
let server;
try {
  server = await serveStatic(webRoot, {
    "/test-document": {
      body: "<title>Test document</title><article>Extension document marker 7281</article>",
    },
    // The same application, served under a policy that allows no outside connection.
    "/strict-csp": {
      file: APP_PAGE,
      headers: { "Content-Security-Policy": "connect-src 'self'" },
    },
    // Both ways to embed the chat, under a policy with no exception at all.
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
  });
  const url = server.url;
  endpoint = await startModelEndpoint();
  context = await chromium.launchPersistentContext(join(temp, "profile"), {
    executablePath: findChromium(),
    headless: true,
    ...(!webOnly && {
      ignoreDefaultArgs: ["--disable-extensions"],
      args: ["--enable-unsafe-extension-debugging"],
    }),
  });
  const page = await context.newPage();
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
    "PASS page without a framework: one call, tool run, own tool card, handle, labels replaced",
  );
  await checkElement(page, url);
  console.log(
    "PASS custom element: attributes, client property, methods, event",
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
    "PASS tool approval: nothing runs before the answer, a no is a tool error, a yes for the chat is asked once",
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
    "PASS interrupted run: the chat offers to go on, knows a call that was only asked about was not run, asks about one that was running, and runs nothing before a yes",
  );
  await checkImages(page, `${url}${APP_PAGE}`, `${url}/csp`);
  console.log(
    "PASS image with a message: chosen, removed, sent, drawn from the store, same after reload, also under a strict Content Security Policy",
  );
  await checkCompaction(page, url);
  console.log(
    "PASS conversation longer than the context window: summarized, completed, marked in the transcript",
  );
  await checkSharedWorker(context, url);
  console.log(
    "PASS SharedWorker host: input during a run, the run survives the tab that started it, a page's tool runs in that page",
  );
  await checkKeyboard(page, `${url}${APP_PAGE}`);
  console.log(
    "PASS keyboard only: open, write, send, reach every control, close",
  );
  await checkFollowing(page, `${url}${APP_PAGE}`);
  console.log("PASS transcript follows output until the reader scrolls away");
  await checkAccessibility(page, url);
  console.log("PASS automated accessibility check, every view, light and dark");
  await checkSite(page, url);
  console.log(
    "PASS tool site: tools, an assistant that reads without asking and asks before each change, a no, undo, reload, settings, theme, language, keyboard, accessibility of the whole page",
  );
  await checkSiteCsp(context, url);
  console.log(
    "PASS tool site under a strict Content Security Policy without an exception",
  );
  if (!webOnly) {
    await cp(resolve(root, "examples/extension/dist"), extension, {
      recursive: true,
    });
    // Simulate a user's page access grant for this loopback fixture in the test copy.
    const manifestPath = join(extension, "manifest.json");
    // It also puts the page chat into the test's page without a click.
    const manifest = withPageChat(
      JSON.parse(await readFile(manifestPath, "utf8")),
    );
    manifest.host_permissions = [
      ...(manifest.host_permissions || []),
      "http://127.0.0.1/*",
    ];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const cdp = await context.browser().newBrowserCDPSession();
    const { id: extensionId } = await cdp.send("Extensions.loadUnpacked", {
      path: extension,
    });
    const panel = await context.newPage();
    await panel.goto(
      new URL(
        manifest.side_panel.default_path,
        `chrome-extension://${extensionId}/`,
      ).href,
    );
    await page.goto(`${url}/test-document`);
    await page.bringToFront();
    await checkExtensionTools(panel, "Extension document marker 7281");
    await panel.reload();
    await openChat(panel, { background: true });
    await panel
      .locator('[data-role="assistant"]')
      .filter({ hasText: "Extension document marker 7281" })
      .first()
      .waitFor();
    console.log(
      "PASS MV3 panel, background worker, content-script tool after an approval, and reconnect",
    );
    const pageSession = await checkPageChat(page, url);
    // The side panel is another client of the same host, and lists that session.
    await panel.reload();
    await openChat(panel, { background: true });
    await panel
      .getByTestId("sessions-toggle")
      .evaluate((element) => element.click());
    await panel
      .getByTestId("session-item")
      .filter({ hasText: pageSession })
      .waitFor({ state: "attached" });
    console.log(
      "PASS chat inside a web page: a content-script client under a strict policy, a page tool after an approval, keys kept from the page, the same sessions as the panel",
    );
    await page.goto(`${url}/test-document`);
    await checkExtensionProviders(
      context,
      extensionId,
      { panel, page },
      endpoint,
    );
    // The same extension built with generated interface, as a second extension with its own storage.
    const withA2ui = join(temp, "extension-a2ui");
    await cp(resolve(root, "examples/extension/dist-a2ui"), withA2ui, {
      recursive: true,
    });
    const loaded = await cdp.send("Extensions.loadUnpacked", {
      path: withA2ui,
    });
    await checkExtensionA2ui(
      context,
      loaded.id,
      manifest.side_panel.default_path,
    );
    console.log(
      "PASS generated interface in the extension: checked in the service worker, drawn in the panel, same after reconnect",
    );
  }
} finally {
  await context?.close();
  endpoint?.close();
  server?.close();
  await rm(temp, { recursive: true, force: true });
}
