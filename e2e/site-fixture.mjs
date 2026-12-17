import assert from "node:assert/strict";
import { answerApproval, openSettings } from "./chat.mjs";
import { axePath, STRICT_POLICY } from "./chat-fixture.mjs";

// The tool site at `/`: seven tools, and the whole chat docked beside them as
// an assistant with tools of the page. With no provider set, the site's own
// scripted demo model answers, so every step here runs offline.

const status = (page) => page.getByTestId("run-status");
const results = (page) => page.locator('[data-part="tool-result"]');
const approvals = (page) => page.getByTestId("approval");
const answer = (page) => page.locator('[data-role="assistant"]').last();
const input = (page) => page.getByTestId("field-input");
const title = (page) => page.locator("#page-title");
const activeId = (page) => page.evaluate(() => document.activeElement?.id);
/** Wait for the element with this id to have the focus, which follows a route change. */
const focusMoves = (page, id) =>
  page.waitForFunction((id) => document.activeElement?.id === id, id);

/** Start a run, by a button under the tool or by the prompt. Resolves to the run before it. */
async function ask(page, text, { chip = false } = {}) {
  const previous = await status(page).getAttribute("data-run");
  if (chip) await page.getByTestId("ask").filter({ hasText: text }).click();
  else {
    await page.getByTestId("prompt").fill(text);
    await page.getByTestId("send").click();
  }
  return previous;
}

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

/** Forget what an earlier visit stored, so the page opens as it does the first time. */
async function firstVisit(page, address) {
  await page.goto(address);
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("pi-toolbox:")) localStorage.removeItem(key);
  });
  await page.reload();
}

/** The whole page, every landmark included, through axe. */
async function auditPage(page, state) {
  if (!(await page.evaluate(() => "axe" in window)))
    await page.addScriptTag({ path: axePath });
  const { violations, checked } = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"],
      },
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
      checked: { contrast: count("color-contrast") },
    };
  });
  assert.deepEqual(violations, [], `accessibility problems, ${state}`);
  assert.ok(checked.contrast > 0, `contrast was checked, ${state}`);
}

/**
 * The tool site: tools that work, an assistant that reads a tool without
 * asking and asks before every change, with readable questions, a no that
 * changes nothing, an undo, a conversation kept across a reload, the theme
 * and the language, the keyboard, and an automated accessibility check of
 * the whole page.
 */
export async function checkSite(page, baseUrl) {
  await firstVisit(page, `${baseUrl}/`);
  await title(page).waitFor();
  // A wide window shows the assistant docked, and says the demo model answers.
  assert.equal(
    await page.getByTestId("assistant-toggle").getAttribute("aria-expanded"),
    "true",
  );
  await page.getByTestId("demo-note").waitFor();
  await page.getByTestId("prompt").waitFor();
  await auditPage(page, "home");
  await page.getByRole("link", { name: "集成示例" }).first().click();
  await title(page).filter({ hasText: "集成示例" }).waitFor();
  await auditPage(page, "integration examples");

  // A tool opens from the navigation, and its page takes the focus.
  await page.getByTestId("nav-json").click();
  await page.waitForURL(/#\/json$/);
  await title(page).filter({ hasText: "JSON 格式化与校验" }).waitFor();
  await focusMoves(page, "page-title");
  assert.equal(
    await page.getByTestId("nav-json").getAttribute("aria-current"),
    "page",
  );
  assert.equal(
    await page.getByTestId("tool-status").getAttribute("data-ok"),
    "true",
  );

  // A new conversation offers what the assistant can do. A suggestion sends
  // its words, and below the answer the site names the tools it used.
  await page.getByTestId("chat-new").click();
  assert.deepEqual(await page.getByTestId("suggestion").allTextContents(), [
    "这个工具是做什么的？",
    "打开 JSON 工具",
  ]);
  let previous = await status(page).getAttribute("data-run");
  await page.getByTestId("suggestion").first().click();
  await settle(page, previous);
  await page
    .locator('[data-role="user"]')
    .filter({ hasText: "这个工具是做什么的？" })
    .waitFor();
  const used = page
    .locator('[data-slot="after-answer"] [data-testid="tools-used"]')
    .last();
  assert.equal(await used.textContent(), "用到的工具：JSON 格式化与校验");
  assert.equal(await used.locator("a").getAttribute("href"), "#/json");

  // The tool finds the mistake; the assistant reads the tool without asking.
  const broken = '{"name": "Pi",\n  "tools": ["json",]\n}';
  await input(page).fill(broken);
  await page.locator('[data-testid="tool-status"][data-ok="false"]').waitFor();
  assert.match(await page.getByTestId("tool-status").textContent(), /第 2 行/);
  previous = await ask(page, "这段 JSON 哪里有错？", { chip: true });
  await settle(page, previous);
  assert.equal(await approvals(page).count(), 0, "reading asks nothing");
  await page
    .locator(
      '[data-part="tool-call"][data-status="completed"][data-tool="read_tool"]',
    )
    .last()
    .waitFor({ state: "attached" });
  // The answer is Markdown: the tool's name in bold, the line with a caret in a code block.
  await answer(page).locator("pre").first().waitFor();
  assert.match(await answer(page).textContent(), /第 2 行/);
  assert.equal(
    await answer(page).locator("strong").first().textContent(),
    "JSON 格式化与校验",
  );
  assert.match(await answer(page).locator("pre").first().textContent(), /\^/);

  // A change asks first, in the site's words. A no changes nothing.
  previous = await ask(page, "填入示例", { chip: true });
  const question = approvals(page);
  await question.waitFor();
  assert.equal(await question.getAttribute("data-tool"), "set_input");
  assert.match(await question.locator("legend").textContent(), /替换输入/);
  assert.equal(
    await page.getByTestId("approval-target").textContent(),
    "JSON 格式化与校验 · JSON",
  );
  assert.match(
    await page.getByTestId("approval-description").textContent(),
    new RegExp(`现在的 ${broken.length} 个字符会换成新的 \\d+ 个字符`),
  );
  // It overwrites what the user typed, so it is marked, and asked about every time.
  assert.equal(await question.getAttribute("data-destructive"), "");
  assert.equal(await question.getByTestId("approval-always").count(), 0);
  await answerApproval(page, "deny");
  await settle(page, previous);
  assert.equal(await input(page).inputValue(), broken);
  assert.equal(await results(page).last().getAttribute("data-error"), "true");
  assert.match(await answer(page).textContent(), /我没有改动页面/);

  // A yes changes the tool, and the page offers to undo what the assistant did.
  previous = await ask(page, "填入示例", { chip: true });
  await answerApproval(page, "allow", { tool: "set_input" });
  await settle(page, previous);
  const sample = await input(page).inputValue();
  assert.match(sample, /"order": 1024/);
  await page.getByTestId("assistant-change").waitFor();
  assert.equal(
    await page.getByTestId("tool-status").getAttribute("data-ok"),
    "true",
  );
  await page.getByTestId("undo").click();
  assert.equal(await input(page).inputValue(), broken);
  await page.getByTestId("assistant-change").waitFor({ state: "detached" });

  // Opening another tool asks too. The page follows, and the focus stays in the chat.
  previous = await ask(page, "打开颜色转换");
  await question.waitFor();
  assert.equal(await question.getAttribute("data-tool"), "open_tool");
  assert.match(await question.locator("legend").textContent(), /打开工具/);
  assert.equal(
    await page.getByTestId("approval-target").textContent(),
    "颜色转换",
  );
  await answerApproval(page, "allow", { tool: "open_tool" });
  await settle(page, previous);
  await page.waitForURL(/#\/color$/);
  await title(page).filter({ hasText: "颜色转换" }).waitFor();
  assert.notEqual(await activeId(page), "page-title");

  // Running a tool with other options asks, says the page will switch, and sets them.
  previous = await ask(page, "格式化成 4 个空格缩进");
  await question.waitFor();
  assert.equal(await question.getAttribute("data-tool"), "run_tool");
  assert.match(
    await page.getByTestId("approval-description").textContent(),
    /页面会切换到「JSON 格式化与校验」/,
  );
  await answerApproval(page, "allow", { tool: "run_tool" });
  await settle(page, previous);
  await page.waitForURL(/#\/json$/);
  assert.equal(await page.getByTestId("option-indent").inputValue(), "4");

  // The tools and the conversation are where they were after a reload.
  await page.waitForTimeout(400);
  await page.reload();
  await title(page).filter({ hasText: "JSON 格式化与校验" }).waitFor();
  assert.equal(await input(page).inputValue(), broken);
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: "我没有改动页面" })
    .first()
    .waitFor({ state: "attached" });

  // The settings, for a provider of the user's own, are a page of the chat.
  await openSettings(page);
  await page.getByTestId("settings-back").click();
  await page.getByTestId("settings-view").waitFor({ state: "detached" });

  // The theme: chosen, given to the chat, and kept.
  await page.getByTestId("theme-dark").click();
  await page.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
  assert.equal(
    await page.getByTestId("theme-dark").getAttribute("aria-pressed"),
    "true",
  );
  await page
    .locator('.pi-root[data-theme="dark"]')
    .first()
    .waitFor({ state: "attached" });
  await auditPage(page, "dark, with a conversation");
  await page.reload();
  await page.locator('html[data-theme="dark"]').waitFor({ state: "attached" });
  await page.getByTestId("theme-light").click();
  await page.locator('html[data-theme="light"]').waitFor({ state: "attached" });
  await page.getByTestId("prompt").waitFor();
  await auditPage(page, "light, with a conversation");
  await page.getByTestId("theme-auto").click();

  // The language: the site and the chat switch together.
  await page.getByTestId("lang").click();
  await page.locator('html[lang="en"]').waitFor({ state: "attached" });
  await title(page).filter({ hasText: "JSON formatter" }).waitFor();
  assert.match(
    await page.getByTestId("prompt").getAttribute("placeholder"),
    /Ask about this tool/,
  );
  await page.getByTestId("lang").click();
  await page.locator('html[lang="zh-CN"]').waitFor({ state: "attached" });

  // The keyboard: the skip link comes first and goes to the content; a link
  // in the navigation opens a tool; the panel closes and opens.
  await page.goto(`${baseUrl}/#/`);
  // A load of its own, so that Tab starts at the top of the document.
  await page.reload();
  await title(page).waitFor();
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement?.className),
    "skip",
  );
  await page.keyboard.press("Enter");
  await focusMoves(page, "main");
  await page.getByTestId("nav-regex").focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/#\/regex$/);
  await focusMoves(page, "page-title");
  const toggle = page.getByTestId("assistant-toggle");
  await toggle.focus();
  await page.keyboard.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.locator("#assistant").waitFor({ state: "hidden" });
  await page.keyboard.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await page.getByTestId("prompt").waitFor();
  // The site's own button in the chat's header closes the panel, and gives
  // the focus to the button that opens it again.
  await page.getByTestId("assistant-close").click();
  await page.locator("#assistant").waitFor({ state: "hidden" });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(
    await page.evaluate(() => document.activeElement?.dataset.testid),
    "assistant-toggle",
  );
  await toggle.click();
  await page.getByTestId("prompt").waitFor();
}

/** The site under a policy with no exception at all, with a run that reads a tool. */
export async function checkSiteCsp(context, url) {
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
    const response = await page.goto(`${url}/csp-site#/json`);
    assert.equal(response.headers()["content-security-policy"], STRICT_POLICY);
    await title(page).filter({ hasText: "JSON 格式化与校验" }).waitFor();
    // The site's own styles arrived, without a style element.
    assert.equal(
      await page
        .locator(".site-header")
        .evaluate((element) => getComputedStyle(element).position),
      "sticky",
    );
    const previous = await ask(page, "这段 JSON 哪里有错？", { chip: true });
    await settle(page, previous);
    await answer(page).locator("strong").first().waitFor();
    await page.getByTestId("theme-dark").click();
    await page.getByTestId("nav-color").click();
    await page.locator(".shades li").first().waitFor();
    await page.getByTestId("theme-auto").click();
    assert.deepEqual(
      await page.evaluate(() => window.violations),
      [],
      "the site violated the policy",
    );
    assert.deepEqual(problems, []);
  } finally {
    await page.close();
  }
}
