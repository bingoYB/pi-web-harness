import { defineConfig, type Plugin, transformWithEsbuild } from "vite";

// A library build keeps the whitespace of ES modules so that the consumer's
// bundler can still drop unused code. This bundle is the end of the line: a
// page may load it as it is, so it is minified here, after Vite's own passes.
const minify: Plugin = {
  name: "pi-web-chat:minify",
  apply: "build",
  async generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      const result = await transformWithEsbuild(chunk.code, chunk.fileName, {
        minify: true,
        target: "es2022",
        format: "esm",
        sourcemap: false,
      });
      chunk.code = result.code;
    }
  },
};

export default defineConfig({
  // React reads this at run time. A page that loads the bundle directly has no `process`.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [minify],
  build: {
    target: "es2022",
    minify: false,
    lib: {
      entry: {
        index: "src/index.ts",
        element: "src/element.ts",
        a2ui: "src/a2ui.ts",
      },
      formats: ["es"],
    },
    rollupOptions: {
      // React is part of the bundle on purpose. The page does not have to bring one.
      external: [],
      output: { chunkFileNames: "chunks/[name]-[hash].js" },
    },
  },
});
