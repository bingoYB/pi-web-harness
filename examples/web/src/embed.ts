import { mountChat } from "@pi-web-harness/chat";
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
          (await import("@pi-web-harness/a2ui/host")).createA2uiFormat(),
        ],
        demoReply: (await import("../../shared/a2ui-demo")).a2uiDemoReply,
      }
    : {}),
});
const SUMMARY = "请提取当前文档的要点";
const chat = mountChat(target, {
  client,
  // The renderer comes from the chat package, built against the React it carries.
  a2ui: generated
    ? (await import("@pi-web-harness/chat/a2ui")).createA2uiRenderer()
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
  // Buttons in an empty conversation. Each sends its text as the user's message.
  suggestions: [
    { label: "读取当前文档" },
    { label: "这份文档讲了什么？", text: "读取当前文档，告诉我它讲了什么" },
  ],
  // The page's own content in fixed places of the chat, drawn with DOM calls.
  // It is inside the chat's shadow root: embed.css styles it through `part`.
  slots: {
    emptyState(element) {
      const note = document.createElement("p");
      note.setAttribute("part", "welcome");
      note.textContent = "我会先读取上面的文档，再回答你的问题。";
      element.append(note);
    },
    afterAnswer(element, { turn }) {
      // What the page's tool returned in this turn. Tool output is page
      // content: only its length is shown, and as text.
      const read = turn
        .flatMap((message) => message.parts)
        .flatMap((part) =>
          part.type === "tool-result" &&
          part.name === "read_document" &&
          !part.isError
            ? [part]
            : [],
        );
      const last = read.at(-1);
      if (!last) return;
      // The count the tool handed over in `details`, checked like any
      // untrusted value, or else the length of the text the model read.
      const { characters } = (last.details ?? {}) as { characters?: unknown };
      const count =
        typeof characters === "number" ? characters : last.text.length;
      const source = document.createElement("p");
      source.setAttribute("part", "source");
      source.dataset.testid = "answer-source";
      source.textContent = `来源：当前文档，读取时共 ${count} 个字符`;
      element.append(source);
    },
    headerActions(element, { send }) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("part", "summarize");
      button.dataset.testid = "summarize";
      button.textContent = "提取要点";
      button.addEventListener("click", () => void send(SUMMARY));
      element.append(button);
    },
  },
});
// The handle drives the chat from the page, for example from a button of the application.
Object.assign(window, { chat });
