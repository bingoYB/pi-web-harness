import assert from "node:assert/strict";
import { APP_PAGE, completeRun, openChat, openSettings } from "./chat.mjs";
import { PIXEL } from "./lifecycle-fixture.mjs";
import { closedPort, FIXTURE_KEY, FIXTURE_MODEL } from "./model-endpoint.mjs";

const MODEL_OPTION = `fixture/${FIXTURE_MODEL}`;

async function addProvider(page, name, url, key) {
  await page.getByTestId("provider-add").click();
  await page.getByTestId("provider-name").fill(name);
  await page.getByTestId("provider-url").fill(url);
  await page.getByTestId("provider-key").fill(key);
}

/** Press "save and test" and read the outcome the settings form shows. */
async function probe(page, model = "") {
  await page.getByTestId("probe-model").selectOption(model);
  await page.getByTestId("provider-test").click();
  const result = page.getByTestId("probe-result");
  await result.waitFor({ timeout: 30000 });
  return (await result.getAttribute("data-ok")) === "true"
    ? "ok"
    : result.getAttribute("data-reason");
}

async function probeAt(page, url, model) {
  await page.getByTestId("provider-url").fill(url);
  return probe(page, model);
}

/** Read every value in the page's database, to look for a key stored in the clear. */
function readDatabase(page, name) {
  return page.evaluate(async (database) => {
    const request = (r) =>
      new Promise((ok, fail) => {
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
    const db = await request(indexedDB.open(database));
    const text = [];
    const keys = [];
    const walk = (value) => {
      if (value instanceof CryptoKey) keys.push(value.extractable);
      else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
        text.push(new TextDecoder().decode(value));
      else if (value && typeof value === "object")
        Object.values(value).forEach(walk);
      else text.push(String(value));
    };
    const counts = {};
    for (const store of db.objectStoreNames) {
      const values = await request(
        db.transaction(store).objectStore(store).getAll(),
      );
      counts[store] = values.length;
      values.forEach(walk);
    }
    db.close();
    return { text: text.join("\n"), keys, counts };
  }, name);
}

/** Direct model access in the web example: add, test, pick, run, and every way a test can fail. */
export async function checkWebProviders(page, appUrl, endpoint) {
  const open = `${endpoint.url}/open/v1`;
  await page.goto(`${appUrl}${APP_PAGE}`);
  // The settings are a page of the chat itself.
  await openSettings(page);
  await addProvider(page, "Fixture", open, FIXTURE_KEY);
  assert.equal(await probe(page), "ok");
  // A passed test lists the endpoint's models, and the form never shows the key again.
  await page
    .getByTestId("provider-offered")
    .filter({ hasText: FIXTURE_MODEL })
    .waitFor();
  assert.equal(await page.getByTestId("provider-key").inputValue(), "");
  assert.equal(await probe(page, FIXTURE_MODEL), "ok");

  endpoint.requests.length = 0;
  const marker = "Direct access marker 5148";
  await page.getByTestId("document").fill(marker);
  await page.getByTestId("settings-back").click();
  // The composer offers the new model without a reload, because the host announced the change.
  await page
    .locator(`[data-testid="model"] option[value="${MODEL_OPTION}"]`)
    .waitFor({ state: "attached" });
  await completeRun(page, marker, {
    answer: "Fixture read",
    model: MODEL_OPTION,
  });
  const completions = endpoint.requests.filter(
    (request) => request.path === "/v1/chat/completions",
  );
  assert.equal(completions.length, 2, "a tool call, then the answer");
  for (const request of completions) {
    assert.equal(request.headers.authorization, `Bearer ${FIXTURE_KEY}`);
    assert.equal(request.body.model, FIXTURE_MODEL);
  }

  // After a reload the provider, its key and the session's model are still there.
  await page.reload();
  await openChat(page);
  await page
    .locator('[data-role="assistant"]')
    .filter({ hasText: marker })
    .first()
    .waitFor();
  await page
    .locator(`[data-testid="model"] option[value="${MODEL_OPTION}"]`)
    .waitFor({ state: "attached" });
  assert.equal(await page.getByTestId("model").inputValue(), MODEL_OPTION);
  await openSettings(page);
  await page
    .getByTestId("provider-item")
    .filter({ hasText: "Fixture" })
    .waitFor();
  assert.equal(await page.getByTestId("provider-key").inputValue(), "");
  const stored = await readDatabase(page, "pi-web-document-demo");
  assert.equal(stored.counts.credentials, 1);
  assert.deepEqual(stored.keys, [false], "one wrapping key, not extractable");
  assert.ok(stored.text.includes("Fixture"), "the profile is stored");
  assert.ok(
    !stored.text.includes(FIXTURE_KEY),
    "the key is not stored in the clear",
  );
  console.log(
    "PASS web direct access: add provider, test, pick model, tool run, sealed key",
  );
  await checkMarkedModel(page, endpoint);

  // Every reason a connection test can give, against a real browser's network stack.
  await page.getByTestId("provider-key").fill("wrong-key");
  assert.equal(await probe(page), "unauthorized");
  await page.getByTestId("provider-key").fill(FIXTURE_KEY);
  await page
    .getByTestId("provider-models")
    .fill(`${FIXTURE_MODEL}\nretired-model`);
  await page.getByTestId("provider-save").click();
  await page
    .locator('[data-testid="probe-model"] option[value="retired-model"]')
    .waitFor({ state: "attached" });
  assert.equal(await probe(page, "retired-model"), "model_not_found");
  const cases = [
    [`${endpoint.url}/closed/v1`, "blocked_by_cors"],
    [`${await closedPort()}/v1`, "unreachable"],
    [`${endpoint.url}/limited/v1`, "rate_limited"],
    [`${endpoint.url}/page/v1`, "bad_response"],
  ];
  // Once by listing models, once through the SDK's own request.
  for (const [url, reason] of cases)
    for (const model of ["", FIXTURE_MODEL])
      assert.equal(await probeAt(page, url, model), reason, `${url} ${model}`);

  // The same working endpoint from a page whose policy forbids the connection.
  await page.goto(`${appUrl}/strict-csp`);
  await openSettings(page);
  await page.getByTestId("provider-url").waitFor();
  for (const model of ["", FIXTURE_MODEL])
    assert.equal(await probeAt(page, open, model), "blocked_by_csp");
  await page.goto(`${appUrl}${APP_PAGE}`);
  await openSettings(page);
  await page.getByTestId("provider-url").waitFor();
  assert.equal(await probeAt(page, open, FIXTURE_MODEL), "ok");
  console.log(
    "PASS connection test reasons: 401, 404, CORS, unreachable, 429, wrong API, CSP",
  );
}

/**
 * The fixture lists its model with nothing but an id, so the model reads only
 * text and the composer offers no images. Marked in the settings as one that
 * reads images, with the keyboard, it takes an image and sends it on.
 */
async function checkMarkedModel(page, endpoint) {
  await page.getByTestId("settings-back").click();
  await page.getByTestId("chat-new").click();
  await page
    .locator('[data-testid="run-status"][data-status="idle"]')
    .waitFor({ state: "attached" });
  await page.getByTestId("model").selectOption(MODEL_OPTION);
  assert.equal(await page.getByTestId("attach").count(), 0, "text only");

  await openSettings(page);
  await page.getByTestId("model-details").waitFor();
  // A listed model can be described before anyone typed its id.
  assert.equal(await page.getByTestId("provider-models").inputValue(), "");
  assert.equal(
    await page.getByTestId("details-model").inputValue(),
    FIXTURE_MODEL,
  );
  const images = page.getByTestId("model-images");
  assert.equal(await images.isChecked(), false);
  assert.equal(await page.getByTestId("model-reasoning").isChecked(), false);
  await images.focus();
  await page.keyboard.press("Space");
  assert.equal(await images.isChecked(), true);
  await page.getByTestId("provider-save").click();
  // Saved, the model is part of the profile, which the form shows.
  await page.waitForFunction(
    ([field, model]) => field.value === model,
    [await page.getByTestId("provider-models").elementHandle(), FIXTURE_MODEL],
  );
  assert.equal(await images.isChecked(), true);

  await page.getByTestId("settings-back").click();
  await page.getByTestId("model").selectOption(MODEL_OPTION);
  await page.getByTestId("attach").waitFor();
  await page
    .getByTestId("attach-input")
    .setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: PIXEL });
  await page.getByTestId("attached").waitFor();
  endpoint.requests.length = 0;
  await page.getByTestId("prompt").fill("读取当前文档");
  await page.getByTestId("send").click();
  await page
    .locator('[data-testid="run-status"][data-status="completed"]')
    .waitFor({ state: "attached", timeout: 20000 });
  const [request] = endpoint.requests.filter(
    (sent) => sent.path === "/v1/chat/completions",
  );
  const asked = request.body.messages.findLast((m) => m.role === "user");
  assert.ok(
    Array.isArray(asked.content) &&
      asked.content.some(
        (part) =>
          part.type === "image_url" &&
          part.image_url.url ===
            `data:image/png;base64,${PIXEL.toString("base64")}`,
      ),
    "the image went to the model",
  );
  console.log(
    "PASS a listed model marked in the settings as reading images takes one, with the keyboard",
  );
  await openSettings(page);
  await page.getByTestId("provider-key").waitFor();
}

/** Direct model access in the extension: host permission for the endpoint, and a run from the worker. */
export async function checkExtensionProviders(
  context,
  extensionId,
  { panel, page },
  endpoint,
) {
  const options = await context.newPage();
  // Chrome's permission prompt cannot be answered from a test, so the call is recorded instead.
  // The test copy of the manifest already holds the grant for 127.0.0.1.
  await options.addInitScript(() => {
    globalThis.requested = [];
    chrome.permissions.request = async (permissions) => {
      globalThis.requested.push(permissions.origins);
      return true;
    };
  });
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  // With host permission the worker is not bound by CORS, so the endpoint without CORS headers works.
  await addProvider(
    options,
    "Fixture",
    `${endpoint.url}/closed/v1`,
    FIXTURE_KEY,
  );
  assert.equal(await probe(options), "ok");
  assert.equal(await probe(options, FIXTURE_MODEL), "ok");
  // The same server under a host the extension holds no permission for.
  await addProvider(
    options,
    "Elsewhere",
    `http://localhost:${endpoint.port}/closed/v1`,
    FIXTURE_KEY,
  );
  assert.equal(await probe(options), "permission_required");
  const requested = await options.evaluate(() => globalThis.requested);
  assert.deepEqual(
    [...new Set(requested.map((origins) => origins.join()))],
    ["http://127.0.0.1/*", "http://localhost/*"],
    "host access is asked for the entered host only",
  );
  await options.close();

  // The tool reads the tab in front, which must be the document again.
  await page.bringToFront();
  endpoint.requests.length = 0;
  // The panel stayed open while the options page changed the providers. It
  // offers the new model without a reload, because the worker told every page.
  await panel
    .locator(`[data-testid="model"] option[value="${MODEL_OPTION}"]`)
    .waitFor({ state: "attached" });
  await completeRun(panel, "Extension document marker 7281", {
    background: true,
    answer: "Fixture read",
    model: MODEL_OPTION,
    approve: true,
  });
  const completions = endpoint.requests.filter(
    (request) => request.path === "/v1/chat/completions",
  );
  assert.equal(completions.length, 2);
  assert.ok(
    completions.every(
      (request) => request.headers.authorization === `Bearer ${FIXTURE_KEY}`,
    ),
  );
  // The panel's own settings page shows what the options page saved.
  await openSettings(panel, { background: true });
  await panel
    .getByTestId("provider-item")
    .filter({ hasText: "Fixture" })
    .waitFor({ state: "attached" });
  console.log(
    "PASS extension direct access: host permission, worker request without CORS, tool run",
  );
}
