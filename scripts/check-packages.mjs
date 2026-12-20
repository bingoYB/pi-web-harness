// Checks what a release would publish. Run `pnpm build` first.
//
//   node scripts/check-packages.mjs
//
// 1. Packs every package the way a release does.
// 2. Reads each tarball: no workspace range is left in its manifest, every
//    export names a file that is in the tarball and has types, the license is
//    there, and no test or source file came along.
// 3. Installs the tarballs into a project outside the workspace, where their
//    other dependencies come from the registry as they would for a user. An
//    import of every entry point is type-checked there, without skipping the
//    declaration files, and the entries that run without a browser are loaded.
//
// Step 3 needs the registry. `--no-install` stops after step 2.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const install = !process.argv.includes("--no-install");
const run = (command, args, cwd) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/**
 * Entries that cannot be loaded in Node, and why. Everything else is.
 * Each is still type-checked.
 */
const BROWSER_ONLY = {
  "@pi-web-harness/chat/element":
    "defines a custom element when it is imported",
  "@pi-web-harness/chat/a2ui":
    "carries the A2UI renderer, whose components extend HTMLElement",
};

const temp = mkdtempSync(join(tmpdir(), "pi-web-packages-"));
const tarballs = join(temp, "tarballs");
mkdirSync(tarballs);
let failed = true;
try {
  const names = readdirSync(join(root, "packages")).sort();
  const packed = [];
  for (const name of names) {
    const dir = join(root, "packages", name);
    const before = new Set(readdirSync(tarballs));
    run("pnpm", ["pack", "--pack-destination", tarballs], dir);
    const file = readdirSync(tarballs).find((entry) => !before.has(entry));
    assert.ok(file, `${name} was packed`);
    const tarball = join(tarballs, file);
    const files = run("tar", ["-tzf", tarball]).trim().split("\n");
    const manifest = JSON.parse(
      run("tar", ["-xzOf", tarball, "package/package.json"]),
    );
    packed.push({ name, tarball, files, manifest });
  }

  for (const { tarball, files, manifest } of packed) {
    const id = manifest.name;
    const has = (path) =>
      files.includes(`package/${path.replace(/^\.\//, "")}`);
    const text = JSON.stringify(manifest);
    assert.ok(
      !/workspace:|catalog:/.test(text),
      `${id}: a workspace range is left`,
    );
    assert.equal(manifest.license, "MIT", `${id}: license`);
    assert.ok(has("LICENSE"), `${id}: the license text is in the tarball`);
    assert.ok(has("README.md"), `${id}: the readme is in the tarball`);
    assert.ok(manifest.repository?.directory, `${id}: repository.directory`);
    assert.equal(manifest.type, "module", `${id}: type`);
    const entries = Object.entries(manifest.exports ?? {});
    assert.ok(entries.length, `${id}: has exports`);
    for (const [key, target] of entries) {
      if (typeof target === "string") {
        // A stylesheet. Anything else needs types.
        assert.ok(
          target.endsWith(".css"),
          `${id} ${key}: an export without types`,
        );
        assert.ok(has(target), `${id} ${key}: ${target} is not in the tarball`);
        continue;
      }
      assert.ok(
        target.types && target.import,
        `${id} ${key}: types and import`,
      );
      for (const path of [target.types, target.import])
        assert.ok(has(path), `${id} ${key}: ${path} is not in the tarball`);
    }
    const allowed =
      /^package\/(dist\/|package\.json$|README\.md$|LICENSE$|NOTICE$)/;
    const listed = (manifest.files ?? []).filter((entry) => entry !== "dist");
    for (const file of files) {
      const extra = listed.some((entry) => file === `package/${entry}`);
      assert.ok(
        allowed.test(file) || extra,
        `${id}: ${file} should not be published`,
      );
      assert.ok(!/\.test\.|\/test\//.test(file), `${id}: ${file} is a test`);
    }
    // A dependency on another package of this set names the version it was built with.
    for (const [dependency, range] of Object.entries(
      manifest.dependencies ?? {},
    ))
      if (dependency.startsWith("@pi-web-harness/"))
        assert.match(
          range,
          /^\^?\d+\.\d+\.\d+/,
          `${id}: ${dependency}@${range}`,
        );
    const size = readFileSync(tarball).length;
    console.log(
      `${id}@${manifest.version}: ${files.length} files, ${(size / 1000).toFixed(1)} kB packed`,
    );
  }

  if (install) {
    const consumer = join(temp, "consumer");
    mkdirSync(consumer);
    const local = Object.fromEntries(
      packed.map(({ manifest, tarball }) => [manifest.name, `file:${tarball}`]),
    );
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify(
        {
          name: "consumer",
          private: true,
          type: "module",
          dependencies: {
            ...local,
            react: "^19.0.0",
            "react-dom": "^19.0.0",
          },
          devDependencies: {
            "@types/chrome": "^0.1.30",
            "@types/react": "^19.0.0",
            "@types/react-dom": "^19.0.0",
            typescript: "~5.9.3",
          },
        },
        null,
        2,
      ),
    );
    // The packages name each other by version. None of those versions is on
    // the registry before the release, so each name is pointed at its tarball.
    writeFileSync(
      join(consumer, "pnpm-workspace.yaml"),
      `overrides:\n${Object.entries(local)
        .map(([name, file]) => `  "${name}": "${file}"`)
        .join("\n")}\n`,
    );
    run("pnpm", ["install", "--ignore-scripts"], consumer);

    const specifiers = packed.flatMap(({ manifest }) =>
      Object.entries(manifest.exports)
        .filter(([, target]) => typeof target !== "string")
        .map(([key]) => manifest.name + key.slice(1)),
    );
    writeFileSync(
      join(consumer, "check.ts"),
      `${specifiers.map((specifier, i) => `import * as m${i} from "${specifier}";`).join("\n")}\nexport const all = [${specifiers.map((_, i) => `m${i}`).join(", ")}];\n`,
    );
    writeFileSync(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "react-jsx",
          strict: true,
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          types: ["chrome"],
          noEmit: true,
          // The point of the check: a declaration file that names something
          // a user does not have must fail here, not pass as `any`.
          skipLibCheck: false,
        },
        files: ["check.ts"],
      }),
    );
    try {
      run(join(consumer, "node_modules/.bin/tsc"), ["-p", "."], consumer);
    } catch (error) {
      console.error(error.stdout || error.message);
      throw new Error(
        "The published types do not check in a project of their own",
      );
    }
    console.log(
      `${specifiers.length} entry points type-check outside the workspace`,
    );

    const loadable = specifiers.filter((specifier) => !BROWSER_ONLY[specifier]);
    writeFileSync(
      join(consumer, "load.mjs"),
      `const failures = [];\nfor (const specifier of ${JSON.stringify(loadable)}) {\n  try {\n    const loaded = await import(specifier);\n    if (!Object.keys(loaded).length) failures.push(specifier + ": exports nothing");\n  } catch (error) {\n    failures.push(specifier + ": " + error.message.split("\\n")[0]);\n  }\n}\nif (failures.length) {\n  console.error(failures.join("\\n"));\n  process.exit(1);\n}\n`,
    );
    try {
      run(process.execPath, ["load.mjs"], consumer);
    } catch (error) {
      console.error(error.stderr || error.message);
      throw new Error("An entry point could not be loaded");
    }
    console.log(
      `${loadable.length} entry points load in Node. Not loaded: ${Object.entries(
        BROWSER_ONLY,
      )
        .map(([specifier, why]) => `${specifier} (${why})`)
        .join(", ")}`,
    );
  }
  failed = false;
} finally {
  // Kept after a failure, to look at what was packed and installed.
  if (failed) console.error(`Left for inspection: ${temp}`);
  else rmSync(temp, { recursive: true, force: true });
}
