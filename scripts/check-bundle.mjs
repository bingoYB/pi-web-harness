// Checks on what the build produced. Run `pnpm build` first.
//
//   node scripts/check-bundle.mjs
//
// 1. The chat package's first load stays within its budget, and the parts
//    that are needed later are chunks of their own.
// 2. The React example has one copy of React, so `Chat` uses the page's.
// 3. Generated interface is off by default: no A2UI code is in a page or a
//    worker that did not ask for it.
// 4. Every package's own code stays within a budget, so that growth is a
//    decision someone made and not something that happened.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const gzip = (file) => gzipSync(readFileSync(file)).length;

/**
 * Gzipped bytes a browser loads before the chat can draw: the entry and every
 * module it imports statically. About 60 kB of it is React DOM.
 */
const INITIAL_BUDGET = 92_000;
/** Each part that loads on demand: reply formatting, code highlighting, settings. */
const LAZY_BUDGET = 6_000;

/** The files an entry loads at once, following static imports only. */
function staticGraph(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const code = readFileSync(entry, "utf8");
  // `import … from "./x.js"`, `import "./x.js"` and `export … from "./x.js"`,
  // with or without spaces. A dynamic import is `import("./x.js")` and does not match.
  for (const match of code.matchAll(
    /(?<![\w$.])(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?["'](\.[^"']+)["']/g,
  ))
    staticGraph(resolve(dirname(entry), match[1]), seen);
  return seen;
}

const chat = join(root, "packages/chat/dist");
const initial = staticGraph(join(chat, "index.js"));
const initialSize = [...initial].reduce((sum, file) => sum + gzip(file), 0);
const lazy = readdirSync(join(chat, "chunks"))
  .map((name) => join(chat, "chunks", name))
  .filter((file) => !initial.has(file));
console.log(
  `@pi-web/chat first load: ${kB(initialSize)} gzip (budget ${kB(INITIAL_BUDGET)})`,
);
// A graph that found only the entry would pass any budget.
assert.ok(initial.size > 1, "the entry's static imports were followed");
assert.ok(
  initialSize <= INITIAL_BUDGET,
  `@pi-web/chat loads ${kB(initialSize)} at once, over the budget of ${kB(INITIAL_BUDGET)}`,
);
for (const part of ["markdown-view", "highlight", "settings-view"]) {
  const file = lazy.find((name) => name.includes(`/${part}-`));
  assert.ok(file, `${part} is a chunk of its own, loaded on demand`);
  const size = gzip(file);
  console.log(`  ${part}: ${kB(size)} gzip, on demand`);
  assert.ok(
    size <= LAZY_BUDGET,
    `${part} is ${kB(size)}, over the budget of ${kB(LAZY_BUDGET)}`,
  );
}
// The entry for the custom element adds nothing but the registration.
const element = staticGraph(join(chat, "element.js"));
assert.deepEqual(
  [...element].filter(
    (file) => !initial.has(file) && !file.endsWith("element.js"),
  ),
  [],
  "the element entry shares the chat's chunks",
);

// React keeps its internals in one object that React DOM reads. Two copies of
// that object on a page mean two Reacts, and hooks that fail across them.
const assets = join(root, "examples/web/dist/assets");
const copies = readdirSync(assets)
  .filter((name) => name.endsWith(".js"))
  .reduce(
    (sum, name) =>
      sum +
      (
        readFileSync(join(assets, name), "utf8").match(
          /\.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE\s*=/g,
        ) ?? []
      ).length,
    0,
  );
console.log(`examples/web: ${copies} copy of React`);
assert.equal(copies, 1, "the React example bundles exactly one React");

// Every A2UI catalog and message names the specification, on the host's side
// and on the renderer's. A bundle without that address has no A2UI in it.
const A2UI = "a2ui.org/specification";
const has = (file) => readFileSync(file, "utf8").includes(A2UI);
/** The scripts a built page loads at once. */
function pageGraph(dist, page) {
  const files = new Set();
  const html = readFileSync(join(dist, page), "utf8");
  for (const [, script] of html.matchAll(/src="\/?(assets\/[^"]+\.js)"/g))
    staticGraph(join(dist, script), files);
  assert.ok(files.size > 0, `${page} loads scripts`);
  return [...files];
}
// The chat package offers the renderer as an entry of its own. The chat itself does not load it.
assert.deepEqual([...initial, ...element].filter(has), []);
const chatA2ui = staticGraph(join(chat, "a2ui.js"));
assert.ok([...chatA2ui].some(has));
console.log(
  `@pi-web/chat/a2ui adds ${kB([...chatA2ui].filter((file) => !initial.has(file)).reduce((sum, file) => sum + gzip(file), 0))} gzip, only when imported`,
);
const web = join(root, "examples/web/dist");
// index.html is the tool site; react.html is the React example with a document.
for (const page of ["index.html", "react.html", "embed.html", "element.html"])
  assert.deepEqual(
    pageGraph(web, page).filter(has),
    [],
    `examples/web ${page} loads no A2UI code`,
  );
const extension = join(root, "examples/extension/dist");
for (const page of ["index.html", "options.html"])
  assert.deepEqual(
    pageGraph(extension, page).filter(has),
    [],
    `examples/extension ${page} loads no A2UI code`,
  );
assert.ok(
  !has(join(extension, "background.js")),
  "the extension's service worker has no A2UI code",
);
// The check can tell: the page and the build that turn it on do have it.
const variant = join(root, "examples/extension/dist-a2ui");
assert.ok(pageGraph(web, "a2ui.html").some(has));
assert.ok(pageGraph(variant, "index.html").some(has));
assert.ok(has(join(variant, "background.js")));
const total = (files) => kB(files.reduce((sum, file) => sum + gzip(file), 0));
console.log(
  `A2UI is only where it was asked for. With it: worker ${kB(gzip(join(variant, "background.js")))} gzip (without: ${kB(gzip(join(extension, "background.js")))}), side panel ${total(pageGraph(variant, "index.html"))} (without: ${total(pageGraph(extension, "index.html"))})`,
);

// MCP and the tools page: the pages that did not ask for MCP do not carry it,
// and the content script stays small, since it is put into other people's pages.
const MCP = "mcp-protocol-version";
const carries = (file) => readFileSync(file, "utf8").includes(MCP);
for (const page of [
  "index.html",
  "react.html",
  "embed.html",
  "element.html",
  "a2ui.html",
])
  assert.equal(
    pageGraph(web, page).some(carries),
    false,
    `examples/web ${page} loads no MCP code`,
  );
assert.ok(pageGraph(web, "tools.html").some(carries));
const CONTENT_BUDGET = 4_000;
const contentSize = gzip(join(extension, "content.js"));
assert.ok(
  contentSize <= CONTENT_BUDGET,
  `the content script is ${kB(contentSize)}, over the budget of ${kB(CONTENT_BUDGET)}`,
);
assert.equal(
  /indexedDB|session\.list|provider\.setKey/.test(
    readFileSync(join(extension, "content.js"), "utf8"),
  ),
  false,
  "the content script carries no storage and no client for sessions or settings",
);
console.log(
  `MCP is only on the page that asked for it. The extension's content script is ${kB(contentSize)} gzip (budget ${kB(CONTENT_BUDGET)}).`,
);

// The SharedWorker page: the agent runtime is in the worker, and the page
// holds a client. The host says this sentence about a tool call it did not run.
const RUNTIME = "The run ended before this tool call was carried out";
const runs = (file) => readFileSync(file, "utf8").includes(RUNTIME);
const sharedPage = pageGraph(web, "shared.html");
assert.equal(
  sharedPage.some(runs),
  false,
  "examples/web shared.html loads no agent runtime",
);
const worker = readdirSync(assets).find((name) =>
  /^agent-worker-.*\.js$/.test(name),
);
assert.ok(worker, "the SharedWorker is a file of its own");
assert.ok(
  [...staticGraph(join(assets, worker))].some(runs),
  "the agent runtime is in the SharedWorker",
);
// The check can tell: a page that runs the host itself has it.
assert.ok(pageGraph(web, "index.html").some(runs));
assert.ok(pageGraph(web, "react.html").some(runs));
console.log(
  `The SharedWorker page loads ${total(sharedPage)} gzip and no agent runtime. Its worker is ${total([...staticGraph(join(assets, worker))])}.`,
);

// The extension's chat inside a web page is a client. The runtime, the store
// and the keys stay in the background.
const pageChat = join(extension, "page-chat.js");
assert.equal(runs(pageChat), false, "the page chat carries no agent runtime");
assert.equal(
  /indexedDB/.test(readFileSync(pageChat, "utf8")),
  false,
  "the page chat carries no storage",
);
console.log(
  `The extension's page chat is ${kB(gzip(pageChat))} gzip, with no agent runtime and no storage.`,
);

// What each package ships, gzipped: every JavaScript file of its build. The
// packages are not bundled, so this is their own code. `@pi-web/chat` is the
// exception: it carries React and the A2UI renderer, and its first load has
// the budget above. A budget is what the package was at v1.0 plus about a
// tenth. Raise one in the change that needs it, and say why.
const PACKAGE_BUDGETS = {
  a2ui: 15_000,
  "adapter-web": 5_700,
  "adapter-webextension": 9_400,
  chat: 260_000,
  client: 7_000,
  "extension-tools": 2_600,
  mcp: 5_200,
  "model-pi-ai": 10_500,
  persistence: 10_400,
  protocol: 4_500,
  // 33.5 kB until a tool knew its session and could share details, and runs
  // took a prompt function, a temperature and a turn limit (+0.9 kB).
  "runtime-host": 34_000,
  // 49.7 kB until tool cards showed labels and details, settings showed what a
  // model can do, and the chat took slots, suggestions and a state callback.
  "ui-react": 50_500,
};
/** Every file under a directory. */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}
const packages = readdirSync(join(root, "packages")).sort();
assert.deepEqual(
  packages,
  Object.keys(PACKAGE_BUDGETS).sort(),
  "every package has a size budget",
);
const sizes = packages.map((name) => {
  const size = walk(join(root, "packages", name, "dist"))
    .filter((file) => file.endsWith(".js"))
    .reduce((sum, file) => sum + gzip(file), 0);
  assert.ok(
    size <= PACKAGE_BUDGETS[name],
    `@pi-web/${name} is ${kB(size)} gzip, over its budget of ${kB(PACKAGE_BUDGETS[name])}`,
  );
  return `${name} ${kB(size)}`;
});
console.log(`Packages within their budgets, gzip: ${sizes.join(", ")}.`);
