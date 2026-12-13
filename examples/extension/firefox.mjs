// Firefox builds of the example, made from the Chrome build: the scripts and
// pages are the same, only the manifest differs. Writes `<out>-firefox-mv2`
// and `<out>-firefox-mv3` next to the build it reads.
//
//   node firefox.mjs [dist]
//
// Manifest V2 is what most Firefox extensions ship today. Manifest V3 works in
// Firefox too, with background scripts in place of a service worker.

import { cp, readFile, rm, writeFile } from "node:fs/promises";

const from = process.argv[2] ?? "dist";
const chrome = JSON.parse(await readFile(`${from}/manifest.json`, "utf8"));
const {
  action,
  background: _worker,
  side_panel,
  minimum_chrome_version: _chromeVersion,
  permissions,
  optional_host_permissions,
  ...shared
} = chrome;

/**
 * The harness needs `AbortSignal.any`, which Firefox has from 124, and the
 * Manifest V3 build needs `optional_host_permissions`, from 128. 128 is also
 * an extended support release, so both builds ask for it.
 */
const gecko = {
  id: "pi-web-example@pi-web-harness.dev",
  strict_min_version: "128.0",
};

/** Firefox's sidebar, in place of Chrome's side panel, with the same page. */
const sidebar_action = {
  default_title: action.default_title,
  default_panel: side_panel.default_path,
  open_at_install: false,
};

const kept = permissions.filter((permission) => permission !== "sidePanel");

const manifests = {
  mv3: {
    ...shared,
    action,
    // An event page: Firefox has no extension service worker.
    background: { scripts: ["background.js"] },
    sidebar_action,
    permissions: kept,
    optional_host_permissions,
    browser_specific_settings: { gecko },
  },
  mv2: {
    ...shared,
    manifest_version: 2,
    browser_action: action,
    // `persistent: false` makes it an event page, which Firefox suspends when idle.
    background: { scripts: ["background.js"], persistent: false },
    sidebar_action,
    // Manifest V2 lists optional hosts with the optional permissions. The
    // scripting API is there in Manifest V2 as well, from Firefox 102.
    permissions: kept,
    optional_permissions: optional_host_permissions,
    browser_specific_settings: { gecko },
  },
};

for (const [version, manifest] of Object.entries(manifests)) {
  const to = `${from}-firefox-${version}`;
  await rm(to, { recursive: true, force: true });
  await cp(from, to, { recursive: true });
  await writeFile(
    `${to}/manifest.json`,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log(`${to}/ for Firefox, Manifest ${version.slice(2)}`);
}
