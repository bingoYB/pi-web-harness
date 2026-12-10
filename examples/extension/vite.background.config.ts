import { defineConfig } from "vite";

// The service worker, as one classic script. `--mode a2ui` swaps `a2ui-host`
// for the module that brings the A2UI response format.
export default defineConfig(({ mode }) => ({
  publicDir: false,
  resolve: {
    alias:
      mode === "a2ui"
        ? [{ find: /^\.\/a2ui-host$/, replacement: "./a2ui-host.on" }]
        : [],
  },
  build: {
    emptyOutDir: false,
    target: "chrome116",
    outDir: mode === "a2ui" ? "dist-a2ui" : "dist",
    lib: {
      entry: "src/background.ts",
      formats: ["iife"],
      name: "PiHost",
      fileName: () => "background.js",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
}));
