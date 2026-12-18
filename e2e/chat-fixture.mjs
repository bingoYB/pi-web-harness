import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { APP_PAGE, completeRun, openSettings } from "./chat.mjs";

export const axePath = createRequire(import.meta.url).resolve(
  "axe-core/axe.min.js",
);

const NO_EXCEPTION = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
];
/**
 * A policy with no exception for inline script, inline style or eval, which
 * also requires Trusted Types and lets no Trusted Types policy be made.
 */
export const STRICT_POLICY = [...NO_EXCEPTION, "trusted-types 'none'"].join(
  "; ",
);
/**
 * The same for a page that draws generated interface. The A2UI renderer is
 * built on lit, which makes one Trusted Types policy, by this name.
 */
export const A2UI_POLICY = [...NO_EXCEPTION, "trusted-types lit-html"].join(
  "; ",
);

/** Rules a page could have that would wreck a widget which shared its styles. */
const HOSTILE_CSS = `
  * { color: rgb(255, 0, 0) !important; font: italic 31px/3 fantasy !important;
      letter-spacing: 7px !important; text-transform: uppercase !important;
      text-align: right !important; word-spacing: 9px !important; }
  button, input, textarea, select, p, h2, ul, li, a, pre, code, section, header, nav, form, span, small {
    all: unset !important; border: 9px solid rgb(255, 0, 0) !important; margin: 13px !important;
    background: rgb(255, 255, 0) !important; display: block !important; }
  .pi-root, .pi-window, .pi-header, .pi-button, .pi-composer, .pi-transcript, .pi-message {
    display: none !important; }
`;
/** Page elements that carry the chat's own class names, to see whether its rules reach them. */
const PROBES = `
  <div id="probes">
    <button class="pi-button pi-icon" data-probe>probe</button>
    <div class="pi-root pi-window" data-layout="inline" data-theme="dark" data-probe>probe</div>
    <p class="pi-text pi-alert pi-note" data-probe>probe</p>
    <pre class="pi-code" data-probe><code data-token="keyword">probe</code></pre>
    <textarea class="pi-search" data-probe></textarea>
  </div>`;

/** The pages the isolation check compares, made from the built embed page. */
export function isolationPages(embedHtml) {
  const withProbes = embedHtml.replace("</main>", `${PROBES}</main>`);
  assert.notEqual(withProbes, embedHtml, "the embed page has a main element");
  return {
    "/isolation/clean": { body: withProbes },
    "/isolation/hostile": {
      body: withProbes.replace(
        "</head>",
        `<link rel="stylesheet" href="/isolation/hostile.css"></head>`,
      ),
    },
    "/isolation/hostile.css": {
      body: HOSTILE_CSS,
      headers: { "Content-Type": "text/css" },
    },
    // The same page without the chat: what the probes look like when nothing was mounted.
    "/isolation/bare": {
      body: withProbes.replace(/<script type="module"[^>]*><\/script>/g, ""),
    },
  };
}

const STYLE_PROPERTIES = [
  "display",
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "text-transform",
  "text-align",
  "border-top-width",
  "border-top-color",
  "margin-top",
  "padding-left",
  "padding-top",
  "border-radius",
  "box-sizing",
  "position",
  "opacity",
  "visibility",
  "white-space",
  "text-decoration-line",
  "cursor",
];

/** The computed style of every element in the chat's shadow tree, or of the page's probes. */
function styles(page, target) {
  return page.evaluate(
    ([properties, which]) => {
      const elements =
        which === "chat"
          ? [
              // The page decides the size of the element the chat is in, so sizes are not compared.
              ...document
                .querySelector("#assistant")
                .shadowRoot.querySelectorAll(".pi-root, .pi-root *"),
            ]
          : [...document.querySelectorAll("[data-probe], [data-probe] *")];
      return elements.map((element) => {
        const computed = getComputedStyle(element);
        return [
          element.tagName,
          element.className,
          ...properties.map((property) => computed.getPropertyValue(property)),
        ].join("|");
      });
    },
    [STYLE_PROPERTIES, target],
  );
}

/** Fail with the entries that differ, not with both lists. */
function sameStyles(actual, expected, message) {
  const differences = [];
  for (let i = 0; i < Math.max(actual.length, expected.length); i++)
    if (actual[i] !== expected[i])
      differences.push(`  was ${expected[i]}\n  now ${actual[i]}`);
  assert.equal(
    differences.length,
    0,
    `${message} (${differences.length} of ${expected.length}):\n${differences.slice(0, 5).join("\n")}`,
  );
}

/** The page's styles do not change the chat, and the chat's do not change the page. */
export async function checkIsolation(page, url) {
  const ready = async (path) => {
    await page.goto(`${url}${path}`);
    await page.getByTestId("prompt").waitFor();
    await page.getByTestId("settings-open").waitFor();
    // The list of sessions is drawn once it arrived, and the newest one opens.
    await page.getByTestId("session-search").waitFor();
    await page.getByTestId("session-item").first().waitFor();
    await page.locator('[data-role="assistant"]').last().waitFor();
    await page.getByTestId("run-usage").waitFor();
  };
  await ready("/isolation/clean");
  const chat = await styles(page, "chat");
  const probes = await styles(page, "probes");
  const sheets = await page.evaluate(() => ({
    sheets: document.styleSheets.length,
    adopted: document.adoptedStyleSheets.length,
    styles: document.querySelectorAll("style").length,
  }));
  assert.ok(chat.length > 30, "the chat is on the page");

  await ready("/isolation/hostile");
  const hostile = await styles(page, "chat");
  sameStyles(hostile, chat, "page rules changed the chat");
  // The rules are real: the page's own elements took them.
  assert.equal(
    await page
      .locator("#probes button")
      .evaluate((element) => getComputedStyle(element).borderTopWidth),
    "9px",
  );

  await page.goto(`${url}/isolation/bare`);
  await page.locator("#probes").waitFor();
  sameStyles(
    await styles(page, "probes"),
    probes,
    "the chat changed elements of the page",
  );
  assert.deepEqual(
    await page.evaluate(() => ({
      sheets: document.styleSheets.length,
      adopted: document.adoptedStyleSheets.length,
      styles: document.querySelectorAll("style").length,
    })),
    sheets,
    "the chat added a stylesheet to the page",
  );

  // A page that sets its own root font size does not resize the chat.
  await ready("/isolation/clean");
  await page.addStyleTag({ content: "html { font-size: 40px; }" });
  assert.equal(
    await page
      .getByTestId("prompt")
      .evaluate((element) => getComputedStyle(element).fontSize),
    "14px",
  );
  // What crosses on purpose: custom properties and named parts.
  await page.addStyleTag({
    content:
      "#assistant { --pi-color-bg: rgb(1, 2, 3); } #assistant::part(header) { min-height: 77px; }",
  });
  assert.equal(
    await page
      .getByTestId("chat-window")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgb(1, 2, 3)",
  );
  assert.equal(
    await page
      .locator(".pi-header")
      .evaluate((element) => getComputedStyle(element).minHeight),
    "77px",
  );
}

const focused = (locator) =>
  locator.evaluate(
    (element) => element.getRootNode().activeElement === element,
  );

/** A page without a framework: one call mounts the chat, and the handle drives it. */
export async function checkEmbed(page, url) {
  await page.goto(`${url}/embed.html`);
  const marker = "Embed marker 6405";
  await page.getByTestId("document").fill(marker);
  // An empty conversation shows the page's own note and its suggestions.
  await page.getByTestId("chat-new").click();
  const empty = page.locator('[data-slot="empty-state"]');
  await empty
    .locator('[part="welcome"]')
    .filter({ hasText: "我会先读取上面的文档" })
    .waitFor();
  assert.deepEqual(await page.getByTestId("suggestion").allTextContents(), [
    "读取当前文档",
    "这份文档讲了什么？",
  ]);
  // A suggestion sends its text as the user's message, and the slot is gone.
  await page.getByTestId("suggestion").last().click();
  await page
    .locator('[data-role="user"]')
    .filter({ hasText: "读取当前文档，告诉我它讲了什么" })
    .waitFor();
  assert.equal(await empty.count(), 0);
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ state: "attached", timeout: 20000 });
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    new RegExp(marker),
  );
  // The page's own renderer drew the tool call, with plain DOM calls, from
  // the details the tool handed to clients.
  assert.equal(
    await page.getByTestId("document-card").textContent(),
    `已读取当前文档，共 ${marker.length} 个字符，1 行。`,
  );
  assert.equal(await page.locator('[data-part="tool-result"]').count(), 0);
  // Below the answer, what the page made of the tool's result in that turn.
  const sources = page.locator(
    '[data-slot="after-answer"] [data-testid="answer-source"]',
  );
  assert.equal(await sources.count(), 1);
  assert.match(
    await sources.first().textContent(),
    /^来源：当前文档，读取时共 \d+ 个字符$/,
  );

  // The handle sends as the user would.
  const before = await page.locator('[data-role="user"]').count();
  assert.equal(await page.evaluate(() => window.chat.send("再读一次")), true);
  await page.locator('[data-role="user"]').nth(before).waitFor();
  await page
    .locator('[data-role="user"]')
    .nth(before)
    .filter({ hasText: "再读一次" })
    .waitFor();
  await page.getByTestId("document-card").nth(1).waitFor();
  // While a run is going the field invites more input for it. Wait for the end.
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ state: "attached" });
  await sources.nth(1).waitFor();
  assert.equal(await sources.count(), 2);
  // Marked, to see that a later run does not draw it again.
  await sources.first().evaluate((element) => {
    element.dataset.kept = "";
  });

  // A button of the page's own in the header sends, and keeps the focus
  // while the chat draws it again for each change of state.
  const summarize = page.locator(
    '[data-slot="header-actions"] [data-testid="summarize"]',
  );
  await summarize.click();
  await page
    .locator('[data-role="user"]')
    .filter({ hasText: "请提取当前文档的要点" })
    .waitFor();
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ state: "attached", timeout: 20000 });
  await sources.nth(2).waitFor();
  assert.ok(await focused(summarize), "the header button kept the focus");
  assert.equal(
    await sources.first().getAttribute("data-kept"),
    "",
    "an earlier answer's slot was drawn again",
  );

  // Every label comes from the catalog: another language, then one label of the application's own.
  assert.equal(
    await page.getByTestId("prompt").getAttribute("placeholder"),
    "输入消息",
  );
  await page.evaluate(() => window.chat.update({ locale: "en" }));
  await page
    .locator('[data-testid="prompt"][placeholder="Ask anything"]')
    .waitFor();
  assert.equal(await page.locator(".pi-root").getAttribute("lang"), "en");
  await page.evaluate(() =>
    window.chat.update({ labels: { "composer.send": "Ask the page" } }),
  );
  await page.getByTestId("send").filter({ hasText: "Ask the page" }).waitFor();
  // The transcript kept its place through both updates, and so did the slots.
  assert.equal(await page.getByTestId("document-card").count(), 3);
  assert.equal(await sources.count(), 3);
  await summarize.waitFor();

  // The page's own CSS for its content, such as a framework's: each slot and
  // renderer gets a shadow root of its own that holds it. It styles that
  // content, a reset in it leaves the chat alone, and what the chat's root
  // passes down by inheritance still arrives.
  await page.evaluate(() =>
    window.chat.update({
      styles: ["* { margin: 0; color: rgb(1, 2, 3); list-style: none; }"],
    }),
  );
  // A frame has no box of its own (`display: contents`): it is attached, not visible.
  await page
    .locator('[data-slot="after-answer"] [data-own]')
    .first()
    .waitFor({ state: "attached" });
  await sources.first().waitFor();
  const placed = (element) => {
    const root = element.getRootNode();
    return {
      color: getComputedStyle(element).color,
      own: root.host?.dataset.own === "",
      sheets: root.adoptedStyleSheets?.length ?? 0,
      font: getComputedStyle(element).fontFamily,
    };
  };
  const chatFont = await page
    .locator(".pi-root")
    .evaluate((element) => getComputedStyle(element).fontFamily);
  for (const content of [
    sources.first(),
    summarize,
    page.getByTestId("document-card").first(),
  ]) {
    const { font, ...rest } = await content.evaluate(placed);
    assert.deepEqual(rest, { color: "rgb(1, 2, 3)", own: true, sheets: 1 });
    // A button takes the browser's font unless the page's sheets say otherwise.
    if (content !== summarize) assert.equal(font, chatFont);
  }
  for (const own of [
    page.locator('[data-role="assistant"] .pi-md').first(),
    page.getByTestId("prompt"),
  ])
    assert.notEqual(
      await own.evaluate((element) => getComputedStyle(element).color),
      "rgb(1, 2, 3)",
      "the page's CSS stays out of the chat",
    );
  // Without them, the content is in the chat's root again.
  await page.evaluate(() => window.chat.update({ styles: [] }));
  await page.locator("[data-own]").first().waitFor({ state: "detached" });
  assert.equal(await sources.count(), 3);
  assert.equal(
    await sources.first().evaluate((element) => element.getRootNode().host),
    await page
      .locator(".pi-root")
      .evaluate((element) => element.getRootNode().host),
  );

  // Tokens may name the page's own custom properties, so the chat follows the
  // page's theme as the page changes it, in either theme of the chat.
  const background = () =>
    page
      .locator(".pi-window")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--page-bg", "rgb(4, 5, 6)");
    window.chat.update({
      theme: "dark",
      tokens: { colorBg: "var(--page-bg)", colorBgDark: "var(--page-bg)" },
    });
  });
  await page.locator('.pi-root[data-theme="dark"]').waitFor();
  assert.equal(await background(), "rgb(4, 5, 6)");
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--page-bg", "rgb(7, 8, 9)");
    window.chat.update({ theme: "light" });
  });
  await page.locator('.pi-root[data-theme="light"]').waitFor();
  assert.equal(await background(), "rgb(7, 8, 9)");

  await page.evaluate(() => window.chat.unmount());
  assert.equal(await page.getByTestId("prompt").count(), 0);
}

/** The custom element: attributes, the client property, methods and its events. */
export async function checkElement(page, url) {
  await page.goto(`${url}/element.html`);
  await page.evaluate(() => {
    window.opened = [];
    window.states = [];
    const element = document.querySelector("pi-web-chat");
    element.addEventListener("pi-open-change", (event) =>
      window.opened.push(event.detail.open),
    );
    // What a launcher of the page's own would follow, with the corner button's part names.
    element.addEventListener("pi-state-change", (event) =>
      window.states.push({
        ...event.detail,
        part: element.shadowRoot
          .querySelector('[data-testid="chat-launcher"]')
          ?.getAttribute("part"),
      }),
    );
  });
  const marker = "Element marker 2290";
  await page.getByTestId("document").fill(marker);
  await completeRun(page, marker);
  assert.deepEqual(await page.evaluate(() => window.opened), [true]);
  const states = await page.evaluate(() => window.states);
  assert.ok(
    states.some(
      (state) =>
        state.status === "running" &&
        state.part === "launcher launcher-busy" &&
        state.sessionId,
    ),
    `the chat said it was busy: ${JSON.stringify(states)}`,
  );
  assert.deepEqual(
    { ...states.at(-1), sessionId: Boolean(states.at(-1).sessionId) },
    {
      sessionId: true,
      status: "completed",
      waiting: false,
      part: "launcher",
    },
  );
  assert.equal(
    await page.locator("pi-web-chat").evaluate((el) => el.hasAttribute("open")),
    true,
  );
  await page.locator("pi-web-chat").evaluate((element) => element.close());
  await page.getByTestId("chat-window").waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.opened), [true, false]);

  // An attribute that changes is an option that changes. The conversation stays.
  await page
    .locator("pi-web-chat")
    .evaluate((element) => element.setAttribute("theme", "dark"));
  await page
    .locator('.pi-root[data-theme="dark"]')
    .waitFor({ state: "attached" });
  await page.locator("pi-web-chat").evaluate((element) => element.open());
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: marker })
    .first()
    .waitFor();

  // The suggestions set through the `options` property, in a new conversation.
  await page.getByTestId("chat-new").click();
  await page
    .getByTestId("suggestion")
    .filter({ hasText: "读取当前文档" })
    .waitFor();

  // The settings offer the kinds of endpoint the host reports: the page's
  // registry (examples/web/src/harness.ts) has four.
  await checkOfferedKinds(page, [
    "openai-compatible",
    "anthropic-compatible",
    "openai-responses",
    "azure-openai",
  ]);
  // Another client is another chat: one whose host reports other kinds.
  await page.locator("pi-web-chat").evaluate((element) => {
    const { client } = element;
    element.client = {
      ...client,
      hello: async () => ({
        ...(await client.hello()),
        providerKinds: ["builtin", "openai-responses", "azure-openai"],
      }),
    };
  });
  await checkOfferedKinds(page, ["openai-responses", "azure-openai"]);

  await page.locator("pi-web-chat").evaluate((element) => element.remove());
  assert.equal(await page.getByTestId("chat-launcher").count(), 0);
}

/** Begin a new provider in the chat's settings, and wait for the kinds the form offers. */
async function checkOfferedKinds(page, expected) {
  await openSettings(page);
  await page.getByTestId("provider-add").click();
  const read = () =>
    page.getByTestId("provider-kind").evaluate((element) => ({
      value: element.value,
      options: [...element.options].map((option) => option.value),
    }));
  const wanted = { value: expected[0], options: expected };
  // The host may answer after the form opened, which then moves to its kinds.
  let offered = await read();
  for (
    const deadline = Date.now() + 5000;
    JSON.stringify(offered) !== JSON.stringify(wanted) && Date.now() < deadline;
    offered = await read()
  )
    await page.waitForTimeout(50);
  assert.deepEqual(offered, wanted);
  await page.getByTestId("settings-back").click();
}

/** The chat under a policy that forbids inline script, inline style and eval. */
export async function checkStrictCsp(context, url) {
  const page = await context.newPage();
  const problems = [];
  await page.addInitScript(() => {
    window.violations = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.violations.push(
        `${event.violatedDirective} ${event.blockedURI} ${event.sourceFile ?? ""}`,
      ),
    );
  });
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !/favicon/.test(message.text()))
      problems.push(message.text());
  });
  try {
    for (const path of ["/csp", "/csp-embed"]) {
      const response = await page.goto(`${url}${path}`);
      assert.equal(
        response.headers()["content-security-policy"],
        STRICT_POLICY,
      );
      const marker = `Policy marker ${path}`;
      await page.getByTestId("document").fill(marker);
      // A run draws Markdown, a tool card and usage, and loads the code that formats replies.
      await completeRun(page, marker, { toolResult: path === "/csp" });
      // The settings are a module that loads on demand, with forms of their own.
      await openSettings(page);
      await page.getByTestId("provider-add").click();
      await page.getByTestId("provider-name").fill("Policy");
      await page.getByTestId("settings-back").click();
      // The floating window keeps its session list behind a button.
      if (path === "/csp") await page.getByTestId("sessions-toggle").click();
      // The styles arrived, without a style element: the window has its border.
      assert.equal(
        await page
          .getByTestId("chat-window")
          .evaluate((element) => getComputedStyle(element).borderTopWidth),
        "1px",
      );
      assert.deepEqual(
        await page.evaluate(() => window.violations),
        [],
        `${path} violated the policy`,
      );
    }
    assert.deepEqual(problems, []);
  } finally {
    await page.close();
  }
}

/** Everything a pointer can do, done with the keyboard alone. */
export async function checkKeyboard(page, url) {
  await page.goto(url);
  const launcher = page.getByTestId("chat-launcher");
  await launcher.waitFor();
  await page.getByTestId("document").focus();
  // The launcher is in the page's tab order.
  for (let i = 0; i < 12 && !(await focused(launcher)); i++)
    await page.keyboard.press("Tab");
  assert.ok(await focused(launcher), "Tab reaches the launcher");
  await page.keyboard.press("Enter");
  // Opening puts the cursor in the message field.
  await page.getByTestId("prompt").waitFor();
  assert.ok(await focused(page.getByTestId("prompt")));

  const marker = "Keyboard marker 1177";
  await page.getByTestId("document").fill(marker);
  await page.getByTestId("prompt").focus();
  await page.keyboard.type("第一行");
  // Shift+Enter is a line break, Enter sends.
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("第二行");
  assert.equal(await page.getByTestId("prompt").inputValue(), "第一行\n第二行");
  await page.keyboard.press("Enter");
  await page
    .locator('[data-role="user"]')
    .filter({ hasText: "第二行" })
    .last()
    .waitFor();
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ timeout: 20000 });
  assert.equal(await page.getByTestId("prompt").inputValue(), "");

  // Every control in the window can be reached with Tab.
  const reached = new Set();
  // Each stop in order, and where the focus went once it left the chat.
  const walk = [];
  // A draft, because the send button is off while there is nothing to send.
  await page.keyboard.type("草稿");
  await page.getByTestId("sessions-toggle").focus();
  for (let i = 0; i < 30; i++) {
    const stop = await page.evaluate(() => {
      const name = (node) =>
        node.dataset?.testid ??
        node.tagName +
          (node.parentElement ? `<${node.parentElement.tagName}` : "");
      const host = document.querySelector("[data-pi-web-chat]");
      const active = host.shadowRoot.activeElement;
      if (active)
        return {
          id: active.dataset.testid ?? active.tagName,
          name: name(active),
        };
      const path = [];
      for (
        let node = document.activeElement;
        node;
        node = node.shadowRoot?.activeElement
      )
        path.push(name(node));
      return { outside: path.join(" > ") || "nothing" };
    });
    walk.push(stop.name ?? `out: ${stop.outside}`);
    if (!stop.id) break;
    reached.add(stop.id);
    await page.keyboard.press("Tab");
  }
  // What the message field looked like, for a failure.
  const prompt = await page.getByTestId("prompt").evaluate((field) => {
    const style = getComputedStyle(field);
    const box = field.getBoundingClientRect();
    return JSON.stringify({
      disabled: field.disabled,
      tabIndex: field.tabIndex,
      inert: Boolean(field.closest("[inert]")),
      display: style.display,
      visibility: style.visibility,
      box: [box.x, box.y, box.width, box.height].map(Math.round),
      value: field.value,
    });
  });
  for (const control of [
    "sessions-toggle",
    "chat-new",
    "settings-open",
    "chat-close",
    "prompt",
    "send",
  ])
    assert.ok(
      reached.has(control),
      `Tab reaches ${control}: ${walk.join(", ")}; the message field: ${prompt}`,
    );
  await page.getByTestId("prompt").fill("");

  // The tool card opens with the keyboard, and the settings open and close with it.
  await page.locator('[data-part="tool-call"] summary').last().focus();
  await page.keyboard.press("Enter");
  await page.locator('[data-part="tool-result"]').last().waitFor();
  await page.getByTestId("settings-open").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("settings-view").waitFor();
  // The button that was pressed is gone, so the focus is on the way back.
  assert.ok(await focused(page.getByTestId("settings-back")));
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-view").waitFor({ state: "detached" });
  assert.ok(await focused(page.getByTestId("settings-open")));

  // The list of sessions opens under the keyboard, and a session is renamed without a pointer.
  await page.getByTestId("sessions-toggle").focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("session-search").waitFor();
  assert.ok(await focused(page.getByTestId("session-search")));
  await page.getByTestId("session-rename").first().focus();
  await page.keyboard.press("Enter");
  assert.ok(await focused(page.getByTestId("session-title")));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Named by keyboard");
  await page.keyboard.press("Enter");
  await page
    .getByTestId("session-item")
    .filter({ hasText: "Named by keyboard" })
    .waitFor();
  assert.ok(await focused(page.getByTestId("session-rename").first()));
  // A delete that is called off leaves the focus on the button that asked.
  await page.getByTestId("session-delete").first().focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("session-delete-confirm").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await focused(page.getByTestId("session-delete").first()));
  await page.keyboard.press("Escape");
  await page.getByTestId("session-search").waitFor({ state: "hidden" });
  assert.ok(await focused(page.getByTestId("sessions-toggle")));

  await page.getByTestId("prompt").focus();
  // Escape closes the window and gives the focus back to the button that opened it.
  await page.keyboard.press("Escape");
  await page.getByTestId("chat-window").waitFor({ state: "hidden" });
  assert.ok(await focused(launcher), "focus returns to the launcher");
}

export async function audit(page, host, state, { text = true } = {}) {
  const { violations, checked } = await page.evaluate(async (selector) => {
    const result = await window.axe.run(document.querySelector(selector), {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"],
      },
      // The chat is a part of a page. Whether that page has a main landmark is not its business.
      rules: { region: { enabled: false } },
    });
    const count = (id) =>
      result.passes.find((rule) => rule.id === id)?.nodes.length ?? 0;
    return {
      violations: result.violations.map(
        (violation) =>
          `${violation.id}: ${violation.nodes
            .map(
              (node) =>
                `${node.target.flat().join(" ")} (${node.failureSummary})`,
            )
            .join("; ")}`,
      ),
      checked: {
        names: count("button-name"),
        contrast: count("color-contrast"),
      },
    };
  }, host);
  assert.deepEqual(violations, [], `accessibility problems, ${state}`);
  // A check that reached nothing inside the shadow root would pass for the wrong reason.
  assert.ok(checked.names > 0, `buttons were checked, ${state}`);
  if (text) assert.ok(checked.contrast > 0, `contrast was checked, ${state}`);
}

/** An automated accessibility check of every view, in both themes. */
export async function checkAccessibility(page, url) {
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${url}${APP_PAGE}`);
    await page.addScriptTag({ path: axePath });
    const host = "[data-pi-web-chat]";
    // A closed chat is one button with an icon, so there is no text to measure.
    await audit(page, host, `${scheme}, closed`, { text: false });
    const marker = "Accessible marker 9034";
    await page
      .getByTestId("document")
      .fill(`# ${marker}\n\n\`\`\`js\nconst a = "b"; // c\nreturn 1;\n\`\`\``);
    await completeRun(page, marker);
    await page.locator('[data-part="tool-call"] summary').last().click();
    await audit(page, host, `${scheme}, transcript`);
    await page.getByTestId("sessions-toggle").click();
    await page.getByTestId("session-search").waitFor();
    await audit(page, host, `${scheme}, sessions`);
    await page.getByTestId("session-rename").first().click();
    await audit(page, host, `${scheme}, renaming`);
    await page.keyboard.press("Escape");
    await page.getByTestId("session-delete").first().click();
    await audit(page, host, `${scheme}, confirming a delete`);
    await page.keyboard.press("Escape");
    await openSettings(page);
    await page.getByTestId("provider-add").click();
    await page.getByTestId("provider-name").waitFor();
    // A model id brings up what can be said about the model.
    await page.getByTestId("provider-models").fill("audit-model");
    await page.getByTestId("model-details").waitFor();
    await audit(page, host, `${scheme}, settings`);
  }
  // The inline layout shows the session list next to the transcript.
  await page.goto(`${url}/embed.html`);
  await page.addScriptTag({ path: axePath });
  await page.getByTestId("session-search").waitFor();
  await audit(page, "#assistant", "dark, inline");
  await page.emulateMedia({ colorScheme: "light" });
  await audit(page, "#assistant", "light, inline");
  await page.emulateMedia({ colorScheme: null });
}

/** The transcript follows new output until the reader scrolls away. */
export async function checkFollowing(page, url) {
  await page.goto(url);
  const marker = "Following marker 4471";
  await page.getByTestId("document").fill(marker);
  await completeRun(page, marker);
  // One more run in the session on screen. Each adds a tool call and an answer.
  const again = async (run) => {
    await page.getByTestId("prompt").fill("读取当前文档");
    await page.getByTestId("send").click();
    await page
      .locator('[data-role="assistant"]')
      .nth(run * 2 - 1)
      .waitFor({ state: "attached" });
    await page
      .locator('[data-testid="run-status"][data-status="completed"]')
      .waitFor({ timeout: 20000 });
  };
  for (let run = 2; run <= 5; run++) await again(run);
  const transcript = page.locator(".pi-transcript");
  const distance = () =>
    transcript.evaluate(
      (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
    );
  assert.ok(
    await transcript.evaluate((el) => el.scrollHeight > el.clientHeight + 200),
    "the transcript is long enough to scroll",
  );
  assert.ok((await distance()) < 48, "the transcript followed the answers");
  assert.equal(await page.locator(".pi-jump").count(), 0);

  // The reader scrolls up, and another answer arrives.
  await transcript.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.locator(".pi-jump").waitFor();
  await again(6);
  assert.equal(
    await transcript.evaluate((el) => el.scrollTop),
    0,
    "the reader's place was kept",
  );
  // With the keyboard: the button goes away, and the focus stays in the transcript.
  await page.locator(".pi-jump").focus();
  await page.keyboard.press("Enter");
  await page.locator(".pi-jump").waitFor({ state: "detached" });
  assert.ok(
    (await distance()) < 48,
    "the button returns to the latest message",
  );
  assert.ok(
    await focused(transcript),
    "the focus is in the transcript after the button",
  );
}
