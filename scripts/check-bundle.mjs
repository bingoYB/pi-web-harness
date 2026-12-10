// Checks on what the build produced. Run `pnpm build` first.
//
//   node scripts/check-bundle.mjs
//
// 1. The chat package's first load stays within its budget, and the parts
//    that are needed later are chunks of their own.
// 2. The React example has one copy of React, so `Chat` uses the page's.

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
