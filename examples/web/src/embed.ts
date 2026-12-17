import { mountChat } from "@pi-web/chat";
import { documentTool, startHarness } from "./harness";

// A page without a framework. `mountChat` brings what the chat draws with.
const field = document.querySelector<HTMLTextAreaElement>("#document");
const target = document.querySelector("#assistant");
if (!field || !target) throw new Error("Missing page elements");

// `?a2ui=1` turns generated interface on at both ends. Both halves load on
// demand, so the page carries none of that code otherwise.
const generated = new URLSearchParams(location.search).get("a2ui") === "1";
const { client } = await startHarness({
  tools: [documentTool(() => field.value)],
  ...(generated
    ? {
        database: "embed-a2ui",
        responseFormats: [
          (await import("@pi-web/a2ui/host")).createA2uiFormat(),
        ],
        demoReply: (await import("../../shared/a2ui-demo")).a2uiDemoReply,
      }
    : {}),
});
const chat = mountChat(target, {
  client,
  // The renderer comes from the chat package, built against the React it carries.
  a2ui: generated
    ? (await import("@pi-web/chat/a2ui")).createA2uiRenderer()
    : undefined,
  layout: "inline",
  locale: "zh-CN",
  renderers: {
    tools: {
      // The page's own card for one of its tools, built with plain DOM calls.
      read_document(element, { call, result }) {
        const card = document.createElement("p");
        card.dataset.testid = "document-card";
        card.style.margin = "8px 10px";
        // What the tool handed the page. It is untrusted like the rest:
        // checked before use, and written as text, never parsed.
        const { characters, lines } = (result?.details ?? {}) as {
          characters?: unknown;
          lines?: unknown;
        };
        card.textContent = result
          ? typeof characters === "number" && typeof lines === "number"
            ? `已读取当前文档，共 ${characters} 个字符，${lines} 行。`
            : "已读取当前文档。"
          : call.status === "failed"
            ? "读取文档失败。"
            : "正在读取当前文档…";
        element.append(card);
      },
    },
  },
});
// The handle drives the chat from the page, for example from a button of the application.
Object.assign(window, { chat });
