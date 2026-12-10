import assert from "node:assert/strict";
import { openChat } from "./chat.mjs";

const MODEL = "fixture-model";
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const FORM = `Please fill this in.
<a2ui>
surface("signup")
$/form/name = ""
root = Card(Column([Text("Signup form"), nameField, go]))
nameField = TextField("Your name", $/form/name)
go = Button(Text("Sign up"), action=Event("signup", {name: $/form/name}, userMessage="Signed up"))
</a2ui>
Press the button when you are done.`;
const BROKEN = `Before <a2ui>
root = Nope("fixture-invalid-component")
</a2ui> after`;
const LINKS = `<a2ui>
surface("links")
root = Column([docs, bad])
docs = Button(Text("Open docs"), action=openUrl("https://example.com/docs"))
bad = Button(Text("Bad link"), action=openUrl("javascript:alert(1)"))
</a2ui>`;
const media = (origin) => `<a2ui>
surface("media")
root = Column([Image("${origin}/allowed.png", "Allowed image"), Image("https://blocked.example/x.png", "Blocked image")])
</a2ui>`;

const said = (message) =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).map((part) => part.text ?? "").join("");
/** The instructions of a request, wherever the provider format puts them. */
const instructions = (body) =>
  body.messages
    .filter(({ role }) => role === "system" || role === "developer")
    .map(said)
    .join("\n");

/** A model behind the example's gateway route that answers by what it is asked. */
async function scriptModel(page, origin) {
  const requests = [];
  await page.route("**/api/agent/token", (route) =>
    route.fulfill({ json: { token: "fixture-session-token" } }),
  );
  await page.route("**/allowed.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PIXEL }),
  );
  await page.route("**/api/agent/v1/chat/completions", async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const asked = said(body.messages.at(-1));
    const taught = instructions(body).includes("A2UI Express");
    const reply = asked.includes("The user acted on an interface")
      ? `Welcome, ${JSON.parse(asked.split("\n")[1]).context.name}.`
      : asked.includes("was not shown to the user")
        ? "Plain answer instead."
        : !taught
          ? "No interface here."
          : asked.includes("broken")
            ? BROKEN
            : asked.includes("links")
              ? LINKS
              : asked.includes("media")
                ? media(origin)
                : FORM;
    const chunk = (delta, finish_reason = null) =>
      `data: ${JSON.stringify({
        id: "fixture-response",
        model: MODEL,
        object: "chat.completion.chunk",
        created: 1,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
    // Small pieces, so that tags arrive cut in two.
    const pieces = reply.match(/[\s\S]{1,5}/g) ?? [];
    await route.fulfill({
      contentType: "text/event-stream",
      body:
        chunk({ role: "assistant", content: "" }) +
        pieces.map((content) => chunk({ content })).join("") +
        chunk({}, "stop") +
        "data: [DONE]\n\n",
    });
  });
  return requests;
}

const status = (page) => page.getByTestId("run-status");
/** Wait for a run other than `previous` to complete. The status of the run before it says completed too. */
async function settle(page, previous) {
  await page.waitForFunction(
    ({ element, previous }) =>
      element.dataset.status === "completed" &&
      element.dataset.run !== previous,
    { element: await status(page).elementHandle(), previous },
    { timeout: 20000 },
  );
}
async function ask(page, text) {
  const previous = await status(page).getAttribute("data-run");
  await page.getByTestId("prompt").fill(text);
  await page.getByTestId("send").click();
  await settle(page, previous);
}
const surfaces = (page) => page.locator('[data-part="a2ui"]');
/** Everything the transcript shows. The chat is in a shadow tree, which the page's own text leaves out. */
const transcript = (page) =>
  page.locator('[part="transcript"]').evaluate((node) => node.textContent);
const roles = (page) =>
  page
    .locator("[data-role]")
    .evaluateAll((all) => all.map((one) => one.dataset.role));

/** Generated interface, on at both ends: drawn, acted on, checked, kept and contained. */
export async function checkA2ui(page, baseUrl) {
  const requests = await scriptModel(page, baseUrl);
  const outside = [];
  page.on("request", (request) => {
    if (request.url().includes("blocked.example")) outside.push(request.url());
  });
  const address = `${baseUrl}/a2ui.html?model=${MODEL}`;
  await page.goto(address);
  await openChat(page);

  // The model is taught the notation, answers with a form, and the form is drawn where it was written.
  await ask(page, "A form please");
  assert.match(instructions(requests[0]), /A2UI Express/);
  await surfaces(page).first().waitFor();
  assert.equal(await surfaces(page).count(), 1);
  const answer = page.locator('[data-role="assistant"]').last();
  assert.match(await answer.textContent(), /Please fill this in\./);
  assert.match(
    await answer.textContent(),
    /Press the button when you are done\./,
  );
  assert.match(await surfaces(page).textContent(), /Signup form/);
  // The frame says what it holds, and the notation itself is nowhere on the page.
  assert.ok(await surfaces(page).getAttribute("aria-label"));
  assert.doesNotMatch(await transcript(page), /<a2ui>|surface\(/);

  // The user fills it in and presses twice in a row. One run starts, with the values.
  await surfaces(page).locator("input").fill("Ada");
  const before = requests.length;
  const first = await status(page).getAttribute("data-run");
  await surfaces(page).locator("button").dblclick();
  await settle(page, first);
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: "Welcome, Ada." })
    .waitFor();
  assert.equal(requests.length, before + 1);
  assert.match(said(requests.at(-1).messages.at(-1)), /signup/);
  assert.deepEqual(await roles(page), [
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  // The transcript shows the user's side of the action in the words the surface gave it.
  assert.match(
    await page.locator('[data-role="user"]').last().textContent(),
    /Signed up/,
  );

  // A block that is not valid never reaches the page, and the model is told why.
  await ask(page, "Now a broken one");
  const correction = requests
    .flatMap((request) => request.messages)
    .map(said)
    .find((text) => text.includes("was not shown to the user"));
  assert.match(correction ?? "", /Nope/);
  const text = await transcript(page);
  assert.doesNotMatch(text, /fixture-invalid-component|Nope/);
  assert.match(text, /Before\s+after/);
  assert.match(text, /Plain answer instead\./);
  assert.equal(await surfaces(page).count(), 1);

  // A reloaded page draws the same surfaces from what was stored.
  const drawn = await surfaces(page).allTextContents();
  await page.reload();
  await openChat(page);
  await surfaces(page).first().waitFor();
  assert.deepEqual(await surfaces(page).allTextContents(), drawn);
  assert.equal(await surfaces(page).locator("input").count(), 1);

  // A link opens nothing by itself: the address is shown and the user decides.
  await ask(page, "Some links");
  const pages = page.context().pages().length;
  const links = surfaces(page).last();
  await links.getByText("Bad link").click();
  await page.waitForTimeout(200);
  assert.equal(await page.getByTestId("a2ui-link").count(), 0);
  await links.getByText("Open docs").click();
  const offer = page.getByTestId("a2ui-link");
  await offer.waitFor();
  assert.match(await offer.textContent(), /https:\/\/example\.com\/docs/);
  const open = page.getByTestId("a2ui-link-open");
  assert.equal(await open.getAttribute("href"), "https://example.com/docs");
  assert.equal(await open.getAttribute("target"), "_blank");
  assert.match(await open.getAttribute("rel"), /noopener/);
  assert.equal(page.context().pages().length, pages);
  await page.getByTestId("a2ui-link-cancel").click();
  assert.equal(await page.getByTestId("a2ui-link").count(), 0);

  // Media loads from an allowed origin only. The rest is named, not fetched.
  await page.goto(`${address}&media=1`);
  await openChat(page);
  await page.getByTestId("chat-new").click();
  await ask(page, "Some media");
  const shown = surfaces(page).last();
  await shown.locator("img").waitFor();
  assert.equal(await shown.locator("img").count(), 1);
  assert.equal(await shown.locator("img").getAttribute("alt"), "Allowed image");
  await page.waitForFunction(
    (image) => image.complete && image.naturalWidth > 0,
    await shown.locator("img").elementHandle(),
  );
  assert.equal(
    await shown.locator("[data-blocked]").getAttribute("data-blocked"),
    "blocked.example",
  );
  assert.match(
    await shown.locator("[data-blocked]").textContent(),
    /blocked\.example/,
  );
  assert.deepEqual(outside, []);

  // A chat without the renderer says nothing about A2UI, so the host answers in text.
  await page.goto(`${address}&renderer=off`);
  await openChat(page);
  // What an earlier client stored as interface cannot be drawn here, and the reader is told so.
  await page.locator('[data-part="a2ui-unavailable"]').first().waitFor();
  assert.equal(await surfaces(page).count(), 0);
  await page.getByTestId("chat-new").click();
  const sent = requests.length;
  await ask(page, "A form please");
  assert.equal(requests.length, sent + 1);
  assert.doesNotMatch(instructions(requests.at(-1)), /A2UI/);
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    /No interface here\./,
  );
  assert.equal(await surfaces(page).count(), 0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
}

/** A page without a framework: `mountChat` with the renderer of the chat package, on one React. */
export async function checkA2uiEmbed(page, baseUrl) {
  const errors = [];
  const note = (error) => errors.push(String(error));
  page.on("pageerror", note);
  await page.goto(`${baseUrl}/embed.html?a2ui=1`);
  await openChat(page);
  await ask(page, "反馈");
  await surfaces(page).first().waitFor();
  await surfaces(page).locator("input").first().fill("Grace");
  const previous = await status(page).getAttribute("data-run");
  await surfaces(page).locator("button").click();
  await settle(page, previous);
  assert.match(
    await page.locator('[data-role="assistant"]').last().textContent(),
    /Grace/,
  );
  page.off("pageerror", note);
  assert.deepEqual(errors, []);
}

/** The same page under a policy with no exception: the offline form is drawn and nothing is refused. */
export async function checkA2uiCsp(context, baseUrl) {
  const page = await context.newPage();
  const refused = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text()))
      refused.push(message.text());
  });
  await page.goto(`${baseUrl}/csp-a2ui`);
  await openChat(page);
  await page.getByTestId("chat-new").click();
  await ask(page, "反馈");
  await surfaces(page).first().waitFor();
  assert.equal(await surfaces(page).locator("input").count(), 2);
  // Styled by the catalog's own sheet, which the policy lets through because it is adopted, not inlined.
  const padding = await surfaces(page)
    .locator("input")
    .first()
    .evaluate((input) => getComputedStyle(input).paddingLeft);
  assert.notEqual(padding, "0px");
  assert.deepEqual(refused, []);
  await page.close();
}

/**
 * The extension built with generated interface: the response format runs in
 * the service worker, the renderer in the side panel, and a panel that
 * connects again draws the same surfaces.
 */
export async function checkExtensionA2ui(context, extensionId, panelPath) {
  const address = new URL(panelPath, `chrome-extension://${extensionId}/`).href;
  const panel = await context.newPage();
  const refused = [];
  panel.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text()))
      refused.push(message.text());
  });
  await panel.goto(address);
  await openChat(panel);
  // The offline demo model writes a form. The host in the worker checks it before the panel gets it.
  await ask(panel, "反馈");
  await surfaces(panel).first().waitFor();
  assert.equal(await surfaces(panel).locator("input").count(), 2);
  await surfaces(panel).locator("input").first().fill("Ada");
  await surfaces(panel).locator("input").last().fill("Works in a worker");
  const previous = await status(panel).getAttribute("data-run");
  await surfaces(panel).locator("button").click();
  await settle(panel, previous);
  assert.match(
    await panel.locator('[data-role="assistant"]').last().textContent(),
    /Ada.*Works in a worker/,
  );
  const drawn = await surfaces(panel).allTextContents();
  assert.equal(drawn.length, 1);

  // A reloaded panel and a second panel connect to the same worker and draw the same.
  await panel.reload();
  await openChat(panel);
  await surfaces(panel).first().waitFor();
  assert.deepEqual(await surfaces(panel).allTextContents(), drawn);
  const second = await context.newPage();
  await second.goto(address);
  await openChat(second);
  await surfaces(second).first().waitFor();
  assert.deepEqual(await surfaces(second).allTextContents(), drawn);
  assert.deepEqual(refused, []);
  await second.close();
  await panel.close();
}
