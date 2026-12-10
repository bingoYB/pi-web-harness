import { defineConfig } from "vite";

// Four pages: the React application, two pages without a framework that embed
// the chat, one with a function call and one with a custom element, and a page
// with generated interface. Only that last page loads A2UI.
export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: ["index.html", "embed.html", "element.html", "a2ui.html"],
    },
  },
});
