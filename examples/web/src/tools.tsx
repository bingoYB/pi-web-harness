import { createMcpTools } from "@pi-web/mcp";
import { Chat } from "@pi-web/ui-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startHarness } from "./harness";

// Tools with a question before each call. This page is the only one that
// imports `@pi-web/mcp`, so the other pages do not carry its code.
const target = document.querySelector("#assistant");
const article = document.querySelector("#document");
if (!target || !article) throw new Error("Missing page elements");

// `?mcp=/path` adds the tools of an MCP server at that path of this origin.
const path = new URLSearchParams(location.search).get("mcp");
const address = path ? new URL(path, location.origin) : undefined;
if (address && address.origin !== location.origin)
  throw new Error("The MCP server of this example must be on this origin");

const { client } = await startHarness(() => article.textContent ?? "", {
  database: "tools",
  // Every tool call waits for the user's answer.
  toolPolicy: () => "ask",
  toolSources: address
    ? [createMcpTools({ servers: [{ name: "docs", url: address.href }] })]
    : [],
});

/** Mark the first place the document says `text`. */
function highlight(text: string) {
  const walker = document.createTreeWalker(
    article as Element,
    NodeFilter.SHOW_TEXT,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent?.indexOf(text) ?? -1;
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    range.surroundContents(document.createElement("mark"));
    return true;
  }
  return false;
}

// A tool that runs in the page that shows the chat, for as long as it is open.
// It changes what the user sees, which is why the host asks first.
client.tools.provide([
  {
    name: "highlight_text",
    description:
      "Highlight a passage of the document on the page. The text must appear in the document exactly.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "The passage to highlight." },
      },
      required: ["text"],
    },
    execute(args) {
      // The arguments are what the model wrote: check them before acting.
      const text =
        typeof args === "object" && args !== null && "text" in args
          ? args.text
          : undefined;
      if (typeof text !== "string" || !text.trim() || text.length > 500)
        throw new Error("Give the passage to highlight as `text`.");
      if (!highlight(text))
        throw new Error("The document does not contain that text.");
      return "The passage is highlighted.";
    },
  },
]);

createRoot(target).render(
  <StrictMode>
    <Chat client={client} locale="zh-CN" />
  </StrictMode>,
);
