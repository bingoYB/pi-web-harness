import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    emptyOutDir: false,
    target: "chrome116",
    lib: {
      entry: "src/background.ts",
      formats: ["iife"],
      name: "PiHost",
      fileName: () => "background.js",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
