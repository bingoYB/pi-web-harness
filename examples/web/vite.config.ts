import { defineConfig } from "vite";

// Three pages: the React application, and two pages without a framework that
// embed the chat, one with a function call and one with a custom element.
export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: { input: ["index.html", "embed.html", "element.html"] },
  },
});
