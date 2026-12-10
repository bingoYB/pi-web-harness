import { defineConfig } from "vite";

// The extension's pages: the side panel and the options page.
// `--mode a2ui` builds the variant with generated interface into `dist-a2ui`:
// it swaps `a2ui-panel` for the module that brings the renderer.
export default defineConfig(({ mode }) => ({
  resolve: {
    alias:
      mode === "a2ui"
        ? [{ find: /^\.\/a2ui-panel$/, replacement: "./a2ui-panel.on" }]
        : [],
  },
  build: {
    target: "chrome116",
    outDir: mode === "a2ui" ? "dist-a2ui" : "dist",
    rollupOptions: { input: ["index.html", "options.html"] },
  },
}));
