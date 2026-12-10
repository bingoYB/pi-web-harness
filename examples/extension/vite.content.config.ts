import { defineConfig } from "vite";

// The content script, as one classic script: Chrome does not load a content
// script as a module.
export default defineConfig(({ mode }) => ({
  publicDir: false,
  build: {
    emptyOutDir: false,
    target: "chrome116",
    outDir: mode === "a2ui" ? "dist-a2ui" : "dist",
    lib: {
      entry: "src/content.ts",
      formats: ["iife"],
      name: "PiContent",
      fileName: () => "content.js",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
}));
