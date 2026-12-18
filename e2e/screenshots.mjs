// Screenshots for the READMEs, taken from the built web example. Run
// `pnpm build` first, then:
//
//   pnpm screenshots
//
// It writes docs/images/*.webp. Every picture is taken in a fresh browser
// context at a fixed size, pixel ratio, clock, time zone and locale, and the
// site's offline demo model answers. Chrome draws in software with grayscale
// text, so a second run on the same machine gives the same bytes. The provider in the settings picture is answered
// inside the browser at https://api.example.com with a made-up key: the
// browser is let reach nothing but the local static server. Text is drawn in
// the system's fonts, so another operating system draws other glyphs.
//
// CHROMIUM_PATH selects the browser, as for the smoke test.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { openSettings } from "./chat.mjs";
import { findChromium } from "./chromium.mjs";
import { serveStatic } from "./static-server.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const webRoot = resolve(root, "examples/web/dist");
const out = resolve(root, "docs/images");

const VIEWPORT = { width: 1440, height: 900 };
const SCALE = 2;
/** WebP quality for the canvas encoder: small, and text stays sharp. */
const QUALITY = 0.82;
const NOW = new Date("2026-03-02T09:30:00Z");
const PROVIDER = "https://api.example.com/v1";

const BROKEN = `{
  "name": "Pi Toolbox",
  "tools": ["json", "regex",],
  "offline": true
}`;

/**
 * The tokens of the example under "Making it yours" in
 * packages/ui-react/README.md, but its font, set on the chat for the picture
 * of a restyled chat. Keep the two the same.
 */
const RESTYLED = `.assistant-chat {
  --pi-color-accent: #7048e8;
  --pi-color-accent-dark: #b197fc;
  --pi-color-assistant: #f3f0ff;
  --pi-radius: 12px;
}`;

const TEXT = {
  en: {
    locale: "en-US",
    whatsWrong: "What is wrong with this JSON?",
    sample: "Use a sample",
    contrast: "Is the contrast good enough?",
    provider: "Example",
  },
  "zh-CN": {
    locale: "zh-CN",
    whatsWrong: "这段 JSON 哪里有错？",
    sample: "填入示例",
    contrast: "这个颜色的对比度够吗？",
    provider: "示例服务",
  },
};

const status = (page) => page.getByTestId("run-status");

/** Press a question under the tool and wait for its run to stop, or to ask. */
async function ask(page, text, { until = "completed" } = {}) {
  const previous = await status(page).getAttribute("data-run");
  await page.getByTestId("ask").filter({ hasText: text }).click();
  if (until === "approval") {
    await page.getByTestId("approval").waitFor();
    const allow = page.getByTestId("approval-allow");
    // The buttons are enabled a moment after the question appears.
    await page.waitForFunction(
      (element) => !element.disabled,
      await allow.elementHandle(),
    );
    return;
  }
  await page.waitForFunction(
    ({ element, previous }) =>
      element.dataset.status === "completed" &&
      element.dataset.run !== previous,
    { element: await status(page).elementHandle(), previous },
    { timeout: 30000 },
  );
}

/** The top of the page, no focus ring, no hover, and the fonts drawn. */
async function settle(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    active?.blur?.();
  });
  await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height - 2);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

/** Encode a PNG as WebP with the browser's own encoder, so no tool needs installing. */
async function toWebp(encoder, png) {
  const url = await encoder.evaluate(
    async ({ src, quality }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas.toDataURL("image/webp", quality);
    },
    {
      src: `data:image/png;base64,${png.toString("base64")}`,
      quality: QUALITY,
    },
  );
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

const written = [];
async function save(encoder, name, png) {
  const file = resolve(out, `${name}.webp`);
  const webp = await toWebp(encoder, png);
  await writeFile(file, webp);
  written.push([`docs/images/${name}.webp`, webp.length]);
}

async function shot(encoder, page, name, target) {
  await settle(page);
  const options = { type: "png", animations: "disabled", caret: "hide" };
  await save(
    encoder,
    name,
    await (target ? target.screenshot(options) : page.screenshot(options)),
  );
}

/**
 * A browser context with nothing stored, at the fixed size, and no way out
 * but the local server. With `timed`, the page's clock is one this script
 * can stop: while it stands still the scripted provider takes exactly 120 ms,
 * so the time a connection test measures is always the same.
 */
async function freshContext(
  browser,
  base,
  lang,
  { colorScheme = "light", timed = false } = {},
) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: SCALE,
    locale: TEXT[lang].locale,
    timezoneId: "UTC",
    colorScheme,
    reducedMotion: "reduce",
  });
  await context.addInitScript((lang) => {
    if (!localStorage.getItem("pi-toolbox:lang"))
      localStorage.setItem("pi-toolbox:lang", lang);
  }, lang);
  await context.route(
    (url) => !url.href.startsWith(base),
    (route) => route.abort("blockedbyclient"),
  );
  const page = await context.newPage();
  let paused = false;
  if (timed) await page.clock.install({ time: NOW });
  else await page.clock.setFixedTime(NOW);
  /** Stop the page's clock for the time `act` takes, which the provider's answers then decide. */
  const stopped = async (act) => {
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
    paused = true;
    try {
      await act();
    } finally {
      paused = false;
      await page.clock.resume();
    }
  };
  // The provider in the settings: a list of two models, answered here.
  await context.route(`${PROVIDER}/**`, async (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers":
        request.headers()["access-control-request-headers"] ?? "*",
    };
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (paused) await page.clock.runFor(120);
    if (new URL(request.url()).pathname.endsWith("/models"))
      return route.fulfill({
        headers,
        json: {
          object: "list",
          data: [
            { id: "example-large", object: "model" },
            { id: "example-small", object: "model" },
          ],
        },
      });
    return route.fulfill({ status: 404, headers, body: "" });
  });
  return { context, page, stopped };
}

async function siteShots(browser, encoder, base, lang) {
  const text = TEXT[lang];
  // The chat on its own, for the ui-react README, which is in English.
  const chatShots = lang === "en";
  const { context, page } = await freshContext(browser, base, lang);
  const chat = page.locator(".assistant-chat");
  try {
    await page.goto(`${base}/#/json`);
    await page.getByTestId("prompt").waitFor();
    if (chatShots) {
      // An empty conversation, with the site's note and suggestions. The
      // suggestions are enabled once the chat can send.
      const suggestion = page.getByTestId("suggestion").first();
      await suggestion.waitFor();
      await page.waitForFunction(
        (element) => !element.disabled,
        await suggestion.elementHandle(),
      );
      await shot(encoder, page, "chat-empty.en", chat);
    }

    // A conversation about the tool on screen: a read, and an answer in Markdown.
    await page.getByTestId("field-input").fill(BROKEN);
    await ask(page, text.whatsWrong);
    await page.locator('[data-role="assistant"] pre').last().waitFor();
    await shot(encoder, page, `toolbox-assistant.${lang}`);
    if (chatShots) {
      await shot(encoder, page, "chat-conversation.en", chat);
      const style = await page.addStyleTag({ content: RESTYLED });
      await shot(encoder, page, "chat-restyled.en", chat);
      await style.evaluate((element) => element.remove());
    }

    // A change waits for a yes, with a question in the site's words.
    await ask(page, text.sample, { until: "approval" });
    await shot(encoder, page, `toolbox-approval.${lang}`);
    if (chatShots) await shot(encoder, page, "chat-approval.en", chat);
  } finally {
    await context.close();
  }

  // The settings: a provider of the user's own, tested.
  const settings = await freshContext(browser, base, lang, { timed: true });
  try {
    const { page } = settings;
    await page.goto(`${base}/#/json`);
    await openSettings(page);
    await page.getByTestId("provider-add").click();
    await page.getByTestId("provider-name").fill(text.provider);
    await page.getByTestId("provider-url").fill(PROVIDER);
    await page.getByTestId("provider-key").fill("sk-example-not-a-real-key");
    await settings.stopped(async () => {
      await page.getByTestId("provider-test").click();
      await page
        .locator('[data-testid="probe-result"][data-ok="true"]')
        .waitFor({ timeout: 30000 });
    });
    await shot(
      encoder,
      page,
      `toolbox-settings.${lang}`,
      page.locator("#assistant"),
    );
  } finally {
    await settings.context.close();
  }

  // The dark theme, on another tool, in a conversation of its own.
  const dark = await freshContext(browser, base, lang, { colorScheme: "dark" });
  try {
    await dark.page.goto(`${base}/#/color`);
    await dark.page.getByTestId("prompt").waitFor();
    await ask(dark.page, text.contrast);
    await dark.page.locator('[data-role="assistant"] strong').last().waitFor();
    await shot(encoder, dark.page, `toolbox-dark.${lang}`);
    if (lang === "en")
      await shot(
        encoder,
        dark.page,
        "chat-dark.en",
        dark.page.locator(".assistant-chat"),
      );
  } finally {
    await dark.context.close();
  }
}

/** The generated interface page: the demo model answers with a form. Its page is in Chinese. */
async function a2uiShot(browser, encoder, base) {
  const { context, page } = await freshContext(browser, base, "zh-CN");
  try {
    await page.goto(`${base}/a2ui.html`);
    await page.getByTestId("prompt").fill("我想提一条反馈");
    await page.getByTestId("send").click();
    await page
      .locator('[data-testid="run-status"][data-status="completed"]')
      .waitFor({ timeout: 30000 });
    await page.locator('[data-part="a2ui"]').first().waitFor();
    await shot(encoder, page, "a2ui.zh-CN");
  } finally {
    await context.close();
  }
}

await readFile(resolve(webRoot, "index.html")).catch(() => {
  throw new Error("Build the example first: pnpm build");
});
const server = await serveStatic(webRoot, {});
const browser = await chromium.launch({
  executablePath: findChromium(),
  headless: true,
  // Software raster, grayscale text and one colour profile: the same pixels every run.
  args: [
    "--disable-gpu",
    "--disable-lcd-text",
    "--font-render-hinting=none",
    "--force-color-profile=srgb",
  ],
});
try {
  await mkdir(out, { recursive: true });
  const encoder = await browser.newPage();
  for (const lang of ["en", "zh-CN"])
    await siteShots(browser, encoder, server.url, lang);
  await a2uiShot(browser, encoder, server.url);
  let total = 0;
  for (const [file, size] of written) {
    total += size;
    console.log(`${file}  ${(size / 1000).toFixed(0)} kB`);
  }
  console.log(`${written.length} pictures, ${(total / 1000).toFixed(0)} kB`);
} finally {
  await browser.close();
  server.close();
}
