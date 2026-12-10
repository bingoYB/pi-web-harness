import { defineConfig } from "vite";

// The extension's pages: the side panel and the options page.
export default defineConfig({
  build: {
    target: "chrome116",
    rollupOptions: { input: ["index.html", "options.html"] },
  },
});
