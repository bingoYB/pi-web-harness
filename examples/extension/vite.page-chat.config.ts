import { defineConfig } from "vite";

// The chat inside a web page, as one classic script, like the other content
// script. It carries React and the chat, and is put into a tab only when the
// user asks for it.
export default defineConfig(({ mode }) => ({
  publicDir: false,
  // A library build leaves this to the application. React reads it.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    emptyOutDir: false,
    target: "chrome116",
    outDir: mode === "a2ui" ? "dist-a2ui" : "dist",
    lib: {
      entry: "src/page-chat.tsx",
      formats: ["iife"],
      name: "PiPageChat",
      fileName: () => "page-chat.js",
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
}));
