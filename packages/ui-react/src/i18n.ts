import { createContext, useContext } from "react";

/**
 * Every label the components show. `{name}` marks a value that is filled
 * in. An application can replace any entry through the `labels` option, and
 * add a language by supplying all of them.
 */
export const en = {
  "chat.label": "Assistant",
  "chat.title": "Assistant",
  "chat.open": "Open assistant",
  "chat.close": "Close assistant",
  "chat.empty": "Send a message to start.",
  "chat.suggestions": "Suggestions",
  "chat.jumpToLatest": "Jump to latest",
  "chat.transcript": "Messages",
  "chat.earlier": "Show {count} earlier messages",

  "sessions.title": "Chats",
  "sessions.toggle": "Chats",
  "sessions.new": "New chat",
  "sessions.search": "Search chats",
  "sessions.empty": "No chats yet.",
  "sessions.noMatch": "No chat matches.",
  "sessions.untitled": "New chat",
  "sessions.more": "Load more",
  "sessions.running": "Running",
  "sessions.rename": "Rename “{title}”",
  "sessions.renameField": "Chat title",
  "sessions.delete": "Delete “{title}”",
  "sessions.confirmDelete": "Delete this chat? This cannot be undone.",

  "action.save": "Save",
  "action.cancel": "Cancel",
  "action.delete": "Delete",
  "action.copy": "Copy",
  "action.copied": "Copied",

  "composer.label": "Message",
  "composer.placeholder": "Ask anything",
  "composer.send": "Send",
  "composer.stop": "Stop",
  "composer.model": "Model",
  "composer.defaultModel": "Default model",
  "composer.defaultModelNamed": "Default ({model})",
  "composer.thinking": "Thinking",
  "thinking.default": "Default thinking",
  "thinking.off": "No thinking",
  "thinking.low": "Thinking: low",
  "thinking.medium": "Thinking: medium",
  "thinking.high": "Thinking: high",
  "composer.placeholderRunning": "Add something while it works",
  "composer.attach": "Attach images",
  "composer.attached": "Attached images",
  "composer.removeImage": "Remove {name}",

  "image.alt": "Attached image",
  "image.failed": "This image could not be loaded.",

  "compaction.label":
    "Earlier messages were summarized to fit the model's context",
  "compaction.none":
    "No summary could be made. The model no longer reads the earlier messages.",

  "resume.label": "Interrupted run",
  "resume.question": "Continue where it stopped?",
  "resume.unknown":
    "{tool} was running when the run was interrupted. It may or may not have taken effect.",
  "resume.retry": "Run it again",
  "resume.fail": "Treat it as failed",
  "resume.continue": "Continue",

  "status.idle": "Ready",
  "status.running": "Generating",
  "status.completed": "Done",
  "status.cancelled": "Stopped",
  "status.interrupted": "Interrupted",
  "status.failed": "Failed",

  "role.user": "You",
  "role.assistant": "Assistant",
  "role.tool": "Tool result",

  "part.thinking": "Thinking",
  "a2ui.generated": "Generated interface",
  "a2ui.failed": "This interface could not be shown.",
  "a2ui.unavailable":
    "This answer contains an interface that cannot be shown here.",
  "a2ui.blocked": "Media from {host} was not loaded.",
  "a2ui.link": "Open {url}?",
  "a2ui.open": "Open link",
  "approval.label": "Tool calls that wait for your answer",
  "approval.question": "Allow the assistant to use {tool}?",
  "approval.titled": "Allow “{title}”?",
  "approval.expires": "Not allowed if there is no answer by {time}.",
  "approval.allow": "Allow",
  "approval.always": "Allow in this chat",
  "approval.deny": "Don't allow",
  "tool.arguments": "Arguments",
  "tool.result": "Result",
  "tool.pending": "Waiting",
  "tool.running": "Running",
  "tool.waiting": "Waiting for your answer",
  "tool.completed": "Done",
  "tool.failed": "Failed",
  "tool.unknown": "Outcome unknown",

  "usage.tokens": "{input} in · {output} out",
  "usage.tokensCached": "{input} in, {cached} cached · {output} out",
  "usage.run": "This run: {usage} tokens",
  "usage.message": "{usage} tokens",

  "error.PROVIDER_ERROR": "The model provider reported an error.",
  "error.STORAGE_QUOTA": "The browser's storage for this site is full.",
  "error.TURN_LIMIT":
    "The assistant stopped: it took as many steps as one run may. Send a message to let it go on.",
  "error.RUN_FAILED": "The run failed.",
  "error.interrupted":
    "This run was interrupted. A tool call marked “outcome unknown” may or may not have taken effect.",

  "media.blocked": "Image from {host} was not loaded",
  "code.label": "Code",

  "settings.open": "Settings",
  "settings.back": "Back to chat",

  "providers.label": "Model settings",
  "providers.title": "Model providers",
  "providers.add": "Add",
  "providers.fixed":
    "This application uses a fixed model. There is nothing to configure.",
  "providers.empty":
    "No model provider yet. Once you add one, requests go straight from this device to it.",
  "providers.name": "Name",
  "providers.kind": "API type",
  "providers.kind.openai-compatible": "OpenAI compatible",
  "providers.kind.anthropic-compatible": "Anthropic compatible",
  "providers.kind.openai-responses": "OpenAI Responses",
  "providers.kind.azure-openai": "Azure OpenAI",
  "providers.kind.builtin": "Built in",
  "providers.url": "Base URL",
  "providers.key": "API key",
  "providers.keySaved": "Key saved",
  "providers.keyMissing": "No key",
  "providers.keyKeep": "Saved. Leave empty to keep it",
  "providers.keyOptional": "Optional for a local server",
  "providers.models": "Models",
  "providers.modelsHint":
    "One model ID per line. Leave empty to fetch them after the connection test passes.",
  "providers.deploymentsHint":
    "One deployment name per line. Azure does not list your deployments, so enter them here.",
  "providers.offered": "Available models: {models}",
  "providers.details": "What a model can do",
  "providers.detailsModel": "Model",
  "providers.images": "Reads images",
  "providers.reasoning": "Can think before answering",
  "providers.maxTokens": "Longest reply, in tokens",
  "providers.detailsHint":
    "Filled in from the endpoint's model list where it says. What you set here wins.",
  "providers.testMode": "Test",
  "providers.testBasic": "Connection and key only",
  "providers.testModel": "Send a minimal request to {model}",
  "providers.delete": "Delete",
  "providers.clearKey": "Clear key",
  "providers.save": "Save",
  "providers.saveAndTest": "Save and test",
  "providers.ok": "Connected in {ms} ms.",
  "providers.denied":
    "Access to this address was not granted. The connection test and chats will not work.",
  "providers.default": "Default model",
  "providers.noDefault": "Not set",
  "probe.permission_required":
    "The extension has no access to this address. Allow it when you save.",
  "probe.blocked_by_cors":
    "The server answers, but does not allow requests from this page (CORS).",
  "probe.blocked_by_csp":
    "This page's Content Security Policy forbids connecting to this address.",
  "probe.unreachable":
    "No connection. Check the address, the port and the network.",
  "probe.unauthorized": "The API key is invalid or has no access.",
  "probe.model_not_found": "The server does not have this model.",
  "probe.rate_limited": "Too many requests, or the quota is used up.",
  "probe.bad_response":
    "The answer is not the expected API. Check the base URL.",
} as const;

/** The key of one label, such as `"composer.placeholder"`. */
export type LabelKey = keyof typeof en;
/** Every label of the components, by key: a language. */
export type Labels = Record<LabelKey, string>;

export const zhCN: Labels = {
  "chat.label": "助手",
  "chat.title": "助手",
  "chat.open": "打开助手",
  "chat.close": "关闭助手",
  "chat.empty": "发送一条消息开始对话。",
  "chat.suggestions": "建议",
  "chat.jumpToLatest": "回到最新消息",
  "chat.transcript": "消息记录",
  "chat.earlier": "显示更早的 {count} 条消息",

  "sessions.title": "对话",
  "sessions.toggle": "对话列表",
  "sessions.new": "新对话",
  "sessions.search": "搜索对话",
  "sessions.empty": "还没有对话。",
  "sessions.noMatch": "没有匹配的对话。",
  "sessions.untitled": "新对话",
  "sessions.more": "加载更多",
  "sessions.running": "运行中",
  "sessions.rename": "重命名“{title}”",
  "sessions.renameField": "对话标题",
  "sessions.delete": "删除“{title}”",
  "sessions.confirmDelete": "删除这个对话？此操作无法撤销。",

  "action.save": "保存",
  "action.cancel": "取消",
  "action.delete": "删除",
  "action.copy": "复制",
  "action.copied": "已复制",

  "composer.label": "消息",
  "composer.placeholder": "输入消息",
  "composer.send": "发送",
  "composer.stop": "停止",
  "composer.model": "模型",
  "composer.defaultModel": "默认模型",
  "composer.defaultModelNamed": "默认（{model}）",
  "composer.thinking": "思考",
  "thinking.default": "默认思考",
  "thinking.off": "不思考",
  "thinking.low": "思考：低",
  "thinking.medium": "思考：中",
  "thinking.high": "思考：高",
  "composer.placeholderRunning": "运行中也可以继续补充",
  "composer.attach": "添加图片",
  "composer.attached": "已添加的图片",
  "composer.removeImage": "移除 {name}",

  "image.alt": "附带的图片",
  "image.failed": "图片无法加载。",

  "compaction.label": "较早的消息已被摘要，以适应模型的上下文长度",
  "compaction.none": "未能生成摘要，模型已不再读取更早的消息。",

  "resume.label": "被中断的运行",
  "resume.question": "从中断处继续吗？",
  "resume.unknown": "中断时 {tool} 正在执行，无法确定它是否已经生效。",
  "resume.retry": "重新执行",
  "resume.fail": "视为失败",
  "resume.continue": "继续",

  "status.idle": "就绪",
  "status.running": "生成中",
  "status.completed": "已完成",
  "status.cancelled": "已停止",
  "status.interrupted": "已中断",
  "status.failed": "运行失败",

  "role.user": "你",
  "role.assistant": "助手",
  "role.tool": "工具结果",

  "part.thinking": "思考过程",
  "a2ui.generated": "生成的界面",
  "a2ui.failed": "无法显示此界面。",
  "a2ui.unavailable": "这条回答包含一个此处无法显示的界面。",
  "a2ui.blocked": "未加载来自 {host} 的媒体。",
  "a2ui.link": "打开 {url}？",
  "a2ui.open": "打开链接",
  "approval.label": "等待你确认的工具调用",
  "approval.question": "允许助手使用 {tool} 吗？",
  "approval.titled": "允许“{title}”吗？",
  "approval.expires": "如果 {time} 前没有答复，将视为不允许。",
  "approval.allow": "允许",
  "approval.always": "本次对话中都允许",
  "approval.deny": "不允许",
  "tool.arguments": "参数",
  "tool.result": "结果",
  "tool.pending": "等待执行",
  "tool.running": "执行中",
  "tool.waiting": "等待你确认",
  "tool.completed": "已完成",
  "tool.failed": "失败",
  "tool.unknown": "结果未知",

  "usage.tokens": "输入 {input} · 输出 {output}",
  "usage.tokensCached": "输入 {input}（缓存命中 {cached}）· 输出 {output}",
  "usage.run": "本次运行：{usage} token",
  "usage.message": "{usage} token",

  "error.PROVIDER_ERROR": "模型服务返回了错误。",
  "error.STORAGE_QUOTA": "浏览器为此站点分配的存储空间已满。",
  "error.TURN_LIMIT":
    "助手已停下：这次运行的步数已到上限。发送消息可让它继续。",
  "error.RUN_FAILED": "运行失败。",
  "error.interrupted":
    "这次运行被中断。标记为“结果未知”的工具调用可能已经生效，也可能没有。",

  "media.blocked": "未加载来自 {host} 的图片",
  "code.label": "代码",

  "settings.open": "设置",
  "settings.back": "返回对话",

  "providers.label": "模型设置",
  "providers.title": "模型服务",
  "providers.add": "添加",
  "providers.fixed": "此应用使用固定的模型，不需要配置。",
  "providers.empty":
    "还没有配置模型服务。添加后，对话请求会直接从本机发往该服务。",
  "providers.name": "名称",
  "providers.kind": "接口类型",
  "providers.kind.openai-compatible": "OpenAI 兼容",
  "providers.kind.anthropic-compatible": "Anthropic 兼容",
  "providers.kind.openai-responses": "OpenAI Responses",
  "providers.kind.azure-openai": "Azure OpenAI",
  "providers.kind.builtin": "内置",
  "providers.url": "接口地址",
  "providers.key": "API Key",
  "providers.keySaved": "已保存 Key",
  "providers.keyMissing": "未设置 Key",
  "providers.keyKeep": "已保存。留空则保持不变",
  "providers.keyOptional": "本地服务可留空",
  "providers.models": "模型",
  "providers.modelsHint": "每行一个模型 ID。可留空，连接测试通过后会自动获取。",
  "providers.deploymentsHint":
    "每行一个部署名称。Azure 不会列出你的部署，需要在这里填写。",
  "providers.offered": "可用模型：{models}",
  "providers.details": "模型能力",
  "providers.detailsModel": "模型",
  "providers.images": "能读图片",
  "providers.reasoning": "能先思考再回答",
  "providers.maxTokens": "单次回复上限（token 数）",
  "providers.detailsHint":
    "服务商的模型列表写明的，已自动填好。这里的设置优先。",
  "providers.testMode": "测试方式",
  "providers.testBasic": "仅检查连接和 Key",
  "providers.testModel": "用 {model} 发一条最小请求",
  "providers.delete": "删除",
  "providers.clearKey": "清除 Key",
  "providers.save": "保存",
  "providers.saveAndTest": "保存并测试",
  "providers.ok": "连接正常，耗时 {ms} 毫秒。",
  "providers.denied": "未获得访问该地址的权限，连接测试和对话将无法进行。",
  "providers.default": "默认模型",
  "providers.noDefault": "未设置",
  "probe.permission_required": "扩展没有访问该地址的权限，请在保存时允许访问。",
  "probe.blocked_by_cors": "服务可以连通，但不允许当前页面的来源访问（CORS）。",
  "probe.blocked_by_csp": "当前页面的内容安全策略（CSP）禁止连接该地址。",
  "probe.unreachable": "无法连接，请检查地址、端口和网络。",
  "probe.unauthorized": "API Key 无效，或没有访问权限。",
  "probe.model_not_found": "服务端没有这个模型。",
  "probe.rate_limited": "请求过于频繁，或额度不足。",
  "probe.bad_response": "对方返回的不是预期的接口，请检查接口地址。",
};

/** The languages that ship with the components. */
export const catalogs = { en, "zh-CN": zhCN } satisfies Record<string, Labels>;
export type Locale = keyof typeof catalogs;
/** The name of each language in that language, for a language picker. */
export const localeNames: Record<Locale, string> = {
  en: "English",
  "zh-CN": "简体中文",
};

/** The shipped language that fits a BCP 47 tag best. Anything unknown gets English. */
export function matchLocale(tag: string | undefined): Locale {
  return tag?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

/** The language of the browser, for `locale: "auto"`. */
export function browserLocale(): Locale {
  return matchLocale(globalThis.navigator?.language);
}

/** Look a label up and fill in its values. */
export type Translate = (
  key: LabelKey,
  values?: Record<string, string | number>,
) => string;

export function createTranslator(
  locale: Locale,
  overrides: Partial<Labels> = {},
): Translate {
  const labels = { ...catalogs[locale], ...overrides };
  return (key, values) => {
    const template = labels[key] ?? en[key] ?? key;
    if (!values) return template;
    return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in values ? String(values[name]) : whole,
    );
  };
}

/** The language a component speaks when nothing above it chose one. */
export const TextContext = createContext<Translate>(createTranslator("zh-CN"));

/** The translator of the nearest `Chat`, or the default one outside of it. */
export function useText(): Translate {
  return useContext(TextContext);
}
