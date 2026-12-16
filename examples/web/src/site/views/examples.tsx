import { useLang, useT } from "../i18n";
import type { Text } from "../text";

/** The pages that each show one way to embed the chat. The browser tests drive them. */
const EXAMPLES: {
  page: string;
  file: string;
  title: Text;
  text: Text;
  flags?: string[];
}[] = [
  {
    page: "react.html",
    file: "src/react.tsx",
    title: { "zh-CN": "React：浮动窗口", en: "React: a floating window" },
    text: {
      "zh-CN":
        '一个 React 应用渲染 <Chat layout="floating">，用页面自己的 React。宿主工具读取页面上的文档。',
      en: 'A React application renders <Chat layout="floating"> on its own React. A host tool reads the document on the page.',
    },
    flags: ["?model=<id>", "?context=1200", "?slow=5000"],
  },
  {
    page: "embed.html",
    file: "src/embed.ts",
    title: {
      "zh-CN": "不用框架：mountChat()",
      en: "No framework: mountChat()",
    },
    text: {
      "zh-CN":
        "一次函数调用挂载对话应用，内联布局，自定义主题和页面自己画的工具卡片。",
      en: "One function call mounts the chat, inline, with a theme and a tool card the page draws itself.",
    },
    flags: ["?a2ui=1"],
  },
  {
    page: "element.html",
    file: "src/element.ts",
    title: {
      "zh-CN": "自定义元素 <pi-web-chat>",
      en: "The <pi-web-chat> element",
    },
    text: {
      "zh-CN": "同样的对话应用写成一个元素：属性是选项，客户端是属性值。",
      en: "The same chat as an element: attributes are options, and the client is a property.",
    },
  },
  {
    page: "tools.html",
    file: "src/tools.tsx",
    title: { "zh-CN": "先问再用的工具", en: "Tools that ask first" },
    text: {
      "zh-CN":
        "每次工具调用之前都先问，确认框用宿主写的话说明调用。也可以换成页面自己画的确认卡片，或加上 MCP 服务器的工具。",
      en: "Every tool call asks first, in the host's words. The page can draw its own card instead, and add the tools of an MCP server.",
    },
    flags: [
      "?approvalTimeout=10000",
      "?card=custom",
      "?mcp=/path",
      "?slow=60000",
    ],
  },
  {
    page: "a2ui.html",
    file: "src/a2ui.tsx",
    title: { "zh-CN": "生成界面（A2UI）", en: "Generated interface (A2UI)" },
    text: {
      "zh-CN": "模型用表单和按钮代替文字提问。只有这个页面带 A2UI 的代码。",
      en: "The model asks with a form and buttons instead of text. Only this page carries the A2UI code.",
    },
    flags: ["?media=1", "?renderer=off"],
  },
  {
    page: "shared.html",
    file: "src/shared.tsx",
    title: {
      "zh-CN": "SharedWorker：比标签页活得久",
      en: "SharedWorker: runs that outlive a tab",
    },
    text: {
      "zh-CN":
        "宿主在 SharedWorker 里，所有标签页共用。关掉发起运行的标签页，运行还会继续。",
      en: "The host runs in a SharedWorker for every tab. Close the tab that started a run, and the run goes on.",
    },
  },
];

export function Examples() {
  const t = useT();
  const lang = useLang();
  return (
    <div className="examples">
      <header className="page-head">
        <h1 id="page-title" tabIndex={-1}>
          {t("examples.title")}
        </h1>
        <p>{t("examples.lead")}</p>
      </header>
      <ul className="example-list">
        {EXAMPLES.map((example) => (
          <li key={example.page} className="example">
            <h2 className="example-title">
              <a href={`./${example.page}`}>{example.title[lang]}</a>
            </h2>
            <p>{example.text[lang]}</p>
            <p className="meta">
              <span>
                {t("examples.source")} <code>examples/web/{example.file}</code>
              </span>
              {example.flags && (
                <span>
                  {t("examples.flags")}{" "}
                  {example.flags.map((flag) => (
                    <code key={flag}>{flag}</code>
                  ))}
                </span>
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
