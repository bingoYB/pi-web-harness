import { createMcpTools } from "@pi-web-harness/mcp";
import type {
  ApprovalPrompt,
  ToolCallInfo,
} from "@pi-web-harness/runtime-host";
import { type ApprovalProps, Chat } from "@pi-web-harness/ui-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { documentTool, startHarness } from "./harness";

// Tools with a question before each call. This page is the only one that
// imports `@pi-web-harness/mcp`, so the other pages do not carry its code.
const target = document.querySelector("#assistant");
const article = document.querySelector("#document");
if (!target || !article) throw new Error("Missing page elements");

const query = new URLSearchParams(location.search);
// `?mcp=/path` adds the tools of an MCP server at that path of this origin.
const path = query.get("mcp");
const address = path ? new URL(path, location.origin) : undefined;
if (address && address.origin !== location.origin)
  throw new Error("The MCP server of this example must be on this origin");
// `?approvalTimeout=10000` answers no for the user after that many milliseconds.
const approvalTimeoutMs = Number(query.get("approvalTimeout")) || undefined;
// `?card=custom` draws the question with this page's own card.
const customCard = query.get("card") === "custom";

/**
 * What the question before a call says about it, in the user's language. The
 * host runs this where it can look things up: here, the document on the page.
 * The arguments are what the model wrote, so what is quoted from them is shown
 * as text.
 */
function describe({ tool, args }: ToolCallInfo): ApprovalPrompt | undefined {
  const given =
    typeof args === "object" && args !== null
      ? (args as Record<string, unknown>)
      : {};
  const documentText = article?.textContent ?? "";
  switch (tool) {
    case "read_document":
      // The title is the tool's label, "读取编辑器文档".
      return {
        target: "页面上的这篇文档",
        description: `助手会读到全文（${documentText.trim().length} 个字），并发给你选择的模型。`,
      };
    case "highlight_text": {
      const text = typeof given.text === "string" ? given.text : "";
      return {
        title: "高亮一段文字",
        target: `“${text}”`,
        description:
          text && documentText.includes(text)
            ? "会在文档里标出这段文字，刷新页面即可去掉。"
            : "文档里没有这段文字，这次调用会失败。",
        // It changes what the user sees, so it is asked about every time.
        remember: false,
      };
    }
    case "docs_lookup":
      return {
        title: "查询文档服务器",
        target: typeof given.q === "string" ? given.q : "",
        description: `查询内容会发给 MCP 服务器 ${address?.host ?? ""}。`,
      };
  }
  return undefined;
}

const { client } = await startHarness({
  tools: [documentTool(() => article.textContent ?? "")],
  database: "tools",
  // Every tool call waits for the user's answer.
  toolPolicy: () => "ask",
  approvalPrompt: describe,
  approvalTimeoutMs,
  toolSources: address
    ? [createMcpTools({ servers: [{ name: "docs", url: address.href }] })]
    : [],
});

/**
 * The page's own card for a question, as an application with a design of its
 * own draws one. Its buttons stay disabled until the prompt may be answered,
 * and nothing in it takes the focus.
 */
function ApprovalCard({ approval, armed, decide }: ApprovalProps) {
  return (
    <section data-testid="custom-approval" aria-label="需要你的确认">
      <h3>{approval.title ?? approval.tool}</h3>
      {approval.target && <p>{approval.target}</p>}
      {approval.description && <p>{approval.description}</p>}
      <button
        type="button"
        data-testid="custom-approval-yes"
        disabled={!armed}
        onClick={() => decide("allow")}
      >
        确认
      </button>{" "}
      <button
        type="button"
        data-testid="custom-approval-no"
        disabled={!armed}
        onClick={() => decide("deny")}
      >
        取消
      </button>
    </section>
  );
}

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
    <Chat
      client={client}
      locale="zh-CN"
      renderers={customCard ? { approval: ApprovalCard } : undefined}
    />
  </StrictMode>,
);
