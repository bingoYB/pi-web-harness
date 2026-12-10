import { defineConfig } from "vite";

// Five pages: the React application, two pages without a framework that embed
// the chat, one with a function call and one with a custom element, a page
// with generated interface and a page with tools that ask first. Only the
// generated interface page loads A2UI, and only the tools page loads MCP.
export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: [
        "index.html",
        "embed.html",
        "element.html",
        "a2ui.html",
        "tools.html",
      ],
    },
  },
});
