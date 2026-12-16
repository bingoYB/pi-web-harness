import { defineConfig } from "vite";

// The tool site, `index.html`, and six integration pages, each of which shows
// one way to embed the chat: a React application with a floating window, two
// pages without a framework, one with a function call and one with a custom
// element, a page with generated interface, a page with tools that ask first,
// and a page whose host runs in a SharedWorker. Only the generated interface
// page loads A2UI, only the tools page loads MCP, and the SharedWorker page
// itself carries no agent runtime: that is in the worker.
export default defineConfig({
  // A worker made of modules, so that it shares chunks instead of copying them.
  worker: { format: "es" },
  build: {
    target: "es2022",
    rollupOptions: {
      input: [
        "index.html",
        "react.html",
        "embed.html",
        "element.html",
        "a2ui.html",
        "tools.html",
        "shared.html",
      ],
    },
  },
});
