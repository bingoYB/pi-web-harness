import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";
import {
  readPageText,
  readSelection,
} from "@pi-web-harness/extension-tools/content";

// Runs in the page. It offers two tools that read the page, when the
// background asks, and can do nothing else with the extension.
// A second injection into the same document is left alone.
const marked = globalThis as { piWebContentTools?: true };
if (!marked.piWebContentTools) {
  marked.piWebContentTools = true;
  provideContentTools([readPageText({ maxChars: 12_000 }), readSelection()]);
}
