// Run against the built applications using a locally installed Chromium.
import { checkGateway } from "./check-gateway.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, cp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(root, "apps/web-demo/dist");
const temp = await mkdtemp(join(tmpdir(), "pi-browser-test-"));
const extension = join(temp, "extension");
const webOnly = process.argv.includes("--web-only");
const mime = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/test-document") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<title>Test document</title><article>Extension document marker 7281</article>");
      return;
    }
    const file = resolve(webRoot, "." + (path === "/" ? "/index.html" : path));
    assert.ok(file.startsWith(webRoot + sep));
    const bytes = await readFile(file);
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream" });
    res.end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});

let context;
async function completeRun(page, marker, background = false) {
  const prompt = page.getByTestId("prompt");
  await prompt.fill("读取当前文档");
  if (background) await page.getByTestId("send").evaluate(button => button.click());
  else await page.getByTestId("send").click();
  await page.locator('[data-testid="run-status"][data-status="completed"]').waitFor({ timeout: 20000 });
  assert.ok((await page.locator('[data-role="tool"]').last().innerText()).includes(marker));
  assert.ok((await page.locator('[data-role="assistant"]').last().innerText()).includes(marker));
}
try {
  await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const url = "http://127.0.0.1:" + server.address().port;
  context = await chromium.launchPersistentContext(join(temp, "profile"), {
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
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
  await page.locator('[data-role="assistant"]').filter({ hasText: marker }).first().waitFor();
  console.log("PASS web tool round trip and persisted transcript after reload");

  await checkGateway(page, url);
  console.log("PASS browser pi-ai gateway streaming and tool result");
  if (!webOnly) {
    await cp(resolve(root, "apps/extension-demo/dist"), extension, { recursive: true });
    // Simulate a user's page access grant for this loopback fixture in the test copy.
    const manifestPath = join(extension, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.host_permissions = [...(manifest.host_permissions || []), "http://127.0.0.1/*"];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const cdp = await context.browser().newBrowserCDPSession();
    const { id: extensionId } = await cdp.send("Extensions.loadUnpacked", { path: extension });
    const panel = await context.newPage();
    await panel.goto(new URL(manifest.side_panel.default_path, "chrome-extension://" + extensionId + "/").href);
    await page.goto(url + "/test-document");
    await page.bringToFront();
    await completeRun(panel, "Extension document marker 7281", true);
    await panel.reload();
    await panel.locator('[data-role="assistant"]').filter({ hasText: "Extension document marker 7281" }).first().waitFor();
    console.log("PASS MV3 panel, background worker, tab tool and reconnect");
  }
} finally {
  await context?.close();
  server.close();
  await rm(temp, { recursive: true, force: true });
}
