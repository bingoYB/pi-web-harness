import { useSyncExternalStore } from "react";
import { fill, type Lang, type Text } from "./text";

export type { Lang, Text };

const KEY = "pi-toolbox:lang";
const listeners = new Set<() => void>();

function stored(): Lang {
  try {
    return localStorage.getItem(KEY) === "en" ? "en" : "zh-CN";
  } catch {
    return "zh-CN";
  }
}

let current: Lang = stored();
document.documentElement.lang = current;

/** The language on screen. Read outside React too: the assistant's tools answer in it. */
export const getLang = () => current;

export function setLang(lang: Lang) {
  current = lang;
  document.documentElement.lang = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    // Private windows may refuse storage. The choice then lasts for this page.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useLang = () => useSyncExternalStore(subscribe, getLang);

/** The site's own labels. Tool names and descriptions live with each tool. */
const labels = {
  "site.name": { "zh-CN": "Pi 工具箱", en: "Pi Toolbox" },
  "site.tagline": {
    "zh-CN": "在浏览器里运行的开发者工具",
    en: "Developer tools that run in your browser",
  },
  "nav.home": { "zh-CN": "全部工具", en: "All tools" },
  "nav.examples": { "zh-CN": "集成示例", en: "Integration examples" },
  "nav.tools": { "zh-CN": "工具", en: "Tools" },
  "nav.skip": { "zh-CN": "跳到主要内容", en: "Skip to main content" },
  "header.lang": { "zh-CN": "English", en: "中文" },
  "header.langLabel": {
    "zh-CN": "切换到英文界面",
    en: "Switch to Chinese",
  },
  "theme.label": { "zh-CN": "主题", en: "Theme" },
  "theme.auto": { "zh-CN": "跟随系统", en: "System" },
  "theme.light": { "zh-CN": "浅色", en: "Light" },
  "theme.dark": { "zh-CN": "深色", en: "Dark" },
  "assistant.toggle": { "zh-CN": "AI 助手", en: "Assistant" },
  "assistant.label": { "zh-CN": "AI 助手", en: "Assistant" },
  "assistant.empty": {
    "zh-CN":
      "我能读取和操作你正在用的工具。读取直接进行，修改页面之前我会先问你。",
    en: "I can read and use the tool you have open. I read without asking, and I ask before I change the page.",
  },
  "assistant.placeholder": {
    "zh-CN": "问问当前工具，例如：这段 JSON 哪里有错？",
    en: "Ask about this tool, for example: what is wrong with this JSON?",
  },
  "assistant.demo": {
    "zh-CN":
      "正在使用离线演示模型，它只听得懂几句话。点击助手顶部的齿轮，添加你自己的模型服务和密钥。",
    en: "This is the offline demo model, which knows a few phrases only. Add your own model provider and key with the gear at the top of the assistant.",
  },
  "assistant.ask": { "zh-CN": "问助手", en: "Ask the assistant" },
  "assistant.close": { "zh-CN": "关闭助手", en: "Close the assistant" },
  "assistant.used": { "zh-CN": "用到的工具：", en: "Tools used: " },
  "assistant.suggest.read": {
    "zh-CN": "这个工具是做什么的？",
    en: "What does this tool do?",
  },
  "assistant.suggest.open": {
    "zh-CN": "打开 JSON 工具",
    en: "Open the JSON tool",
  },
  "assistant.failed": {
    "zh-CN": "助手没有启动：",
    en: "The assistant did not start: ",
  },
  "home.title": {
    "zh-CN": "浏览器里的开发者工具箱",
    en: "A developer toolbox in your browser",
  },
  "home.lead": {
    "zh-CN":
      "格式化 JSON、编解码、测试正则、对比文本……所有计算都在本机完成。右侧的 AI 助手能读取并操作这些工具，修改页面之前会先问你。它读到的内容只发给你在设置里添加的模型服务。",
    en: "Format JSON, encode and decode, test a regex, compare text. Everything is computed on this device. The assistant can read and use these tools, and asks before it changes the page. What it reads goes only to the model provider you add in its settings.",
  },
  "home.start": { "zh-CN": "打开 JSON 工具", en: "Open the JSON tool" },
  "home.askAssistant": { "zh-CN": "和助手聊聊", en: "Talk to the assistant" },
  "home.toolsTitle": { "zh-CN": "工具", en: "Tools" },
  "home.aboutTitle": { "zh-CN": "关于助手", en: "About the assistant" },
  "home.byok.title": { "zh-CN": "自带模型", en: "Your own model" },
  "home.byok.text": {
    "zh-CN":
      "在助手的设置里添加 OpenAI 或 Anthropic 兼容的服务和你的密钥。请求从这个页面直接发往那个服务，密钥加密后保存在本机。没有配置时使用离线演示模型。",
    en: "Add an OpenAI- or Anthropic-compatible provider and your key in the assistant's settings. Requests go from this page straight to it, and the key is stored encrypted on this device. Until then an offline demo model answers.",
  },
  "home.ask.title": { "zh-CN": "先问再改", en: "Asks before it changes" },
  "home.ask.text": {
    "zh-CN":
      "助手读取工具不用确认。替换输入、改选项、切换工具之前，它会用你的语言说明要做什么，等你允许。",
    en: "Reading a tool needs no answer. Before it replaces an input, changes an option or switches tools, it says what it will do, in your language, and waits for your yes.",
  },
  "home.local.title": { "zh-CN": "对话留在本机", en: "Chats stay here" },
  "home.local.text": {
    "zh-CN":
      "对话保存在这个浏览器的 IndexedDB 里，刷新后还在，多个标签页之间同步。没有后端，也没有统计。",
    en: "Chats are kept in this browser's IndexedDB. They survive a reload and stay in step across tabs. There is no backend and no telemetry.",
  },
  "home.developers": {
    "zh-CN": "想把同样的助手放进自己的应用？看看",
    en: "Want the same assistant in your own app? See the",
  },
  "examples.title": { "zh-CN": "集成示例", en: "Integration examples" },
  "examples.lead": {
    "zh-CN":
      "每个页面只演示一种接入方式，代码都很短，适合对照阅读。浏览器测试也在这些页面上运行。",
    en: "Each page shows one way to embed the chat, with little code, to read side by side. The browser tests run on these pages too.",
  },
  "examples.open": { "zh-CN": "打开页面", en: "Open the page" },
  "examples.source": { "zh-CN": "源码", en: "Source" },
  "examples.flags": { "zh-CN": "地址参数", en: "Query flags" },
  "tool.input": { "zh-CN": "输入", en: "Input" },
  "tool.output": { "zh-CN": "输出", en: "Output" },
  "tool.options": { "zh-CN": "选项", en: "Options" },
  "tool.sample": { "zh-CN": "填入示例", en: "Use a sample" },
  "tool.clear": { "zh-CN": "清空", en: "Clear" },
  "tool.copy": { "zh-CN": "复制结果", en: "Copy output" },
  "tool.copied": { "zh-CN": "已复制", en: "Copied" },
  "tool.changed": {
    "zh-CN": "助手修改了「{field}」。",
    en: "The assistant changed “{field}”.",
  },
  "tool.undo": { "zh-CN": "撤销", en: "Undo" },
  "tool.dismiss": { "zh-CN": "知道了", en: "Dismiss" },
  "tool.empty": {
    "zh-CN": "在左边输入内容，结果会显示在这里。",
    en: "Type on the left. The result shows here.",
  },
  "footer.local": {
    "zh-CN":
      "所有工具都在你的浏览器里运行。助手只连接你在设置里添加的模型服务。",
    en: "Every tool runs in your browser. The assistant connects only to the model provider you add in its settings.",
  },
  "footer.built": {
    "zh-CN": "基于 Pi Web Harness 构建",
    en: "Built with Pi Web Harness",
  },
} satisfies Record<string, Text>;

export type Label = keyof typeof labels;

/** A label in the language on screen. */
export function useT() {
  const lang = useLang();
  return (key: Label, values?: Record<string, string | number>) =>
    values ? fill(labels[key][lang], values) : labels[key][lang];
}

/** A label in a given language, for code outside React. */
export const label = (key: Label, lang: Lang = current) => labels[key][lang];
