// Driving a stock Firefox from the browser tests: WebDriver BiDi through
// Playwright for pages, and Firefox's own remote debugging protocol to
// install an extension as a temporary add-on.

import net from "node:net";
import { firefox } from "playwright-core";

/** A port no one listens on now, for Firefox's debugger server. */
export async function freePort() {
  const server = net.createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

/**
 * A stock Firefox, driven over WebDriver BiDi. With `debuggerPort`, it also
 * listens for its remote debugging protocol there, to install add-ons.
 */
export async function launchFirefox(profile, debuggerPort) {
  return firefox.launchPersistentContext(profile, {
    channel: "moz-firefox",
    ...(process.env.FIREFOX_PATH && {
      executablePath: process.env.FIREFOX_PATH,
    }),
    headless: true,
    // Headless Firefox follows the system's appearance, headless Chrome does
    // not. The checks compare colours of the light theme.
    colorScheme: "light",
    ...(debuggerPort && {
      args: ["--start-debugger-server"],
      firefoxUserPrefs: {
        "devtools.debugger.remote-enabled": true,
        "devtools.debugger.remote-port": debuggerPort,
        "devtools.debugger.prompt-connection": false,
        "devtools.chrome.enabled": true,
      },
    }),
  });
}

/** The header that carries a request's body to a route handler, see `driveFirefox`. */
const BODY_HEADER = "x-pi-test-body";

/**
 * Make the shared checks work over WebDriver BiDi, with what Playwright 1.65
 * does differently against Firefox 159 filled in. None of it is in the harness.
 *
 * - `fill`, and `keyboard.type` for a character that is not on the keyboard,
 *   set the value from script and send an untrusted `input` event after
 *   React's value tracker has already seen the new value, so React never
 *   hears of it. A person typing is not affected. Afterwards the value is set
 *   once more past the tracker and the event sent again.
 * - A route handler gets no request body: Playwright collects response
 *   bodies only. A page's same-origin POST also carries its body in a header,
 *   which `postData` reads when Playwright has nothing.
 */
export async function driveFirefox(context) {
  const page = context.pages()[0] ?? (await context.newPage());
  /**
   * Tell React of the field's value: `intended`, or the one it has now. Runs
   * in the page. `fill` passes what it filled in, because a render between
   * the fill and this, as a streaming answer causes, puts React's empty value
   * back into the field.
   */
  const resync = (element, intended) => {
    if (!element || !("value" in element)) return;
    const set = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value",
    )?.set;
    if (!set) return;
    const value = typeof intended === "string" ? intended : element.value;
    element.value = value === "" ? " " : "";
    set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const locator = Object.getPrototypeOf(page.locator("body"));
  const keyboard = Object.getPrototypeOf(page.keyboard);
  if (!locator.fill.patched) {
    const { fill } = locator;
    locator.fill = Object.assign(
      async function (value, options) {
        await fill.call(this, value, options);
        await this.evaluate(resync, value);
      },
      { patched: true },
    );
    for (const name of ["type", "insertText"]) {
      const original = keyboard[name];
      keyboard[name] = async function (...args) {
        await original.apply(this, args);
        // The keyboard of each page has the same prototype: use its own page.
        await (this._page ?? page).evaluate(`(${resync})((() => {
          let active = document.activeElement;
          while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
          return active;
        })())`);
      };
    }
  }
  await context.addInitScript((header) => {
    const send = window.fetch;
    window.fetch = async function (input, init) {
      const request = new Request(input, init);
      if (
        request.method !== "POST" ||
        new URL(request.url).origin !== location.origin
      )
        return send.call(this, input, init);
      const bytes = new Uint8Array(await request.clone().arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      const headers = new Headers(request.headers);
      headers.set(header, btoa(binary));
      return send.call(this, new Request(request, { headers }));
    };
  }, BODY_HEADER);
  context.once("request", (request) => {
    const prototype = Object.getPrototypeOf(request);
    const { postDataBuffer } = prototype;
    prototype.postDataBuffer = function () {
      const own = postDataBuffer.call(this);
      if (own) return own;
      const carried = this.headers()[BODY_HEADER];
      return carried ? Buffer.from(carried, "base64") : null;
    };
    prototype.postData = function () {
      return this.postDataBuffer()?.toString("utf8") ?? null;
    };
    prototype.postDataJSON = function () {
      const text = this.postData();
      return text === null ? null : JSON.parse(text);
    };
  });
  return page;
}

/**
 * Install an unpacked extension as a temporary add-on, over Firefox's remote
 * debugging protocol: length-prefixed JSON packets on a socket. The
 * connection is closed again, so nothing of it is attached to the extension.
 */
export async function installTemporaryAddon(port, path) {
  let socket;
  for (let attempt = 0; !socket; attempt++) {
    try {
      socket = await new Promise((done, fail) => {
        const next = net.connect(port, "127.0.0.1", () => done(next));
        next.once("error", fail);
      });
    } catch (error) {
      if (attempt > 50) throw error;
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  let buffer = Buffer.alloc(0);
  const waiting = [];
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const colon = buffer.indexOf(":");
      if (colon < 0) return;
      const length = Number(buffer.subarray(0, colon).toString());
      if (buffer.length < colon + 1 + length) return;
      const packet = JSON.parse(
        buffer.subarray(colon + 1, colon + 1 + length).toString(),
      );
      buffer = buffer.subarray(colon + 1 + length);
      waiting.shift()?.(packet);
    }
  });
  const receive = () => new Promise((done) => waiting.push(done));
  const send = (packet) => {
    const answer = receive();
    const text = JSON.stringify(packet);
    socket.write(`${Buffer.byteLength(text)}:${text}`);
    return answer;
  };
  try {
    await receive(); // The server's greeting.
    const { addonsActor } = await send({ to: "root", type: "getRoot" });
    const answer = await send({
      to: addonsActor,
      type: "installTemporaryAddon",
      addonPath: path,
    });
    if (!answer.addon?.id)
      throw new Error(
        `Firefox did not install ${path}: ${JSON.stringify(answer)}`,
      );
    return answer.addon.id;
  } finally {
    socket.end();
  }
}
