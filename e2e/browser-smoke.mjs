// Browser smoke test. Run `pnpm build` first: it drives the built examples
// in a locally installed Chromium-based browser.
//
//   node e2e/browser-smoke.mjs [--web-only]
//
// CHROMIUM_PATH selects the executable. The MV3 case needs a browser that can
// load unpacked extensions over CDP, which branded Chrome builds may refuse.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { checkGateway } from "./gateway-fixture.mjs";
import { startModelEndpoint } from "./model-endpoint.mjs";
import { checkSession, completeRun } from "./panel.mjs";
import {
  checkExtensionProviders,
  checkWebProviders,
} from "./provider-fixture.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(root, "examples/web/dist");
const temp = await mkdtemp(join(tmpdir(), "pi-browser-test-"));
const extension = join(temp, "extension");
const webOnly = process.argv.includes("--web-only");
const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
};
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/test-document") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<title>Test document</title><article>Extension document marker 7281</article>",
      );
      return;
    }
    // The same application, served under a policy that allows no outside connection.
    const strict = path === "/strict-csp";
    const file = resolve(
      webRoot,
      `.${path === "/" || strict ? "/index.html" : path}`,
    );
    assert.ok(file.startsWith(webRoot + sep));
    const bytes = await readFile(file);
    res.writeHead(200, {
      "Content-Type": mime[extname(file)] || "application/octet-stream",
      ...(strict && { "Content-Security-Policy": "connect-src 'self'" }),
    });
    res.end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});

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
try {
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  const url = `http://127.0.0.1:${server.address().port}`;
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
  await page.goto(url);
  const marker = "Web document marker 3792";
  await page.getByTestId("document").fill(marker);
  await completeRun(page, marker);
  await page.reload();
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
  if (!webOnly) {
    await cp(resolve(root, "examples/extension/dist"), extension, {
      recursive: true,
    });
    // Simulate a user's page access grant for this loopback fixture in the test copy.
    const manifestPath = join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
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
    await completeRun(panel, "Extension document marker 7281", {
      background: true,
    });
    await panel.reload();
    await panel
      .locator('[data-role="assistant"]')
      .filter({ hasText: "Extension document marker 7281" })
      .first()
      .waitFor();
    console.log("PASS MV3 panel, background worker, tab tool and reconnect");
    await checkExtensionProviders(
      context,
      extensionId,
      { panel, page },
      endpoint,
    );
  }
} finally {
  await context?.close();
  endpoint?.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
