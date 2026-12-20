# 指南：React 应用

[English](./react.md) · **简体中文**

在 React 应用里放一个 agent，从空白页面一直到基于 hooks 的自有界面。每一步都
不需要密钥：演示模型可以离线作答。

其他指南：[纯 TypeScript](./plain-typescript.zh-CN.md)和
[扩展](./extension.zh-CN.md)。

## 1. 安装

```bash
pnpm add @pi-web-harness/adapter-web @pi-web-harness/model-pi-ai @pi-web-harness/runtime-host @pi-web-harness/ui-react
```

`react` 和 `react-dom`（18 或 19）是 peer 依赖。请让所有 `@pi-web-harness/*` 包保持
同一版本。

## 2. 启动宿主

宿主就是 agent 本身：它运行模型循环和工具，并把会话存进 IndexedDB。为整个应用
创建一个，放在所有组件之外，这样重新渲染或 React 的严格模式都不会创建第二个。

```ts
// agent.ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

export const harness = createWebHarness({
  ...createDemoModel(),
  databaseName: "my-app-agent",
});
export const { client } = harness;
```

每个组件用的都是 `client`。不管宿主在页面里、在 SharedWorker 里还是在扩展的
service worker 里，它都是同一个对象，所以移动宿主时下面的内容都不用改。

## 3. 显示聊天

```tsx
import { Chat } from "@pi-web-harness/ui-react";
import { client } from "./agent";

export function Assistant() {
  // "inline" fills its parent, which needs a height. "floating" is a button
  // in the corner of the page that opens a window.
  return <Chat client={client} layout="floating" />;
}
```

这就是完整的聊天：会话、对话记录、输入框、审批和设置。它渲染在 shadow root
里，所以你的样式进不去，它的样式也出不来。不需要导入样式表。

## 4. 让用户连接自己的模型

把固定模型换成 Provider 注册表。聊天随后会显示一个设置页，用户在那里添加你列出
的某种类型的端点，以及密钥。注册表把它们存在 harness 的数据库里。

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

export const harness = createWebHarness({
  databaseName: "my-app-agent",
  models: createProviderRegistry({
    // Only the kinds listed here reach your bundle, and each loads on first use.
    kinds: [openAICompatible, anthropicCompatible],
    // Answers until the user has chosen a model. Leave it out in production.
    fallback: createDemoModel(),
  }),
});
```

`Chat` 的 `providerKinds` 可以只提供注册表中的一部分类型。

在网页中，端点必须允许来自你的源的请求。设置页会测试连接，并指出是哪种原因
导致失败。[compatibility.zh-CN.md](../compatibility.zh-CN.md) 列出了验证过的
端点。

密钥是用户的。不要把你自己的服务商密钥分发到别人的浏览器里：请使用 README 在
[接入模型](../../README.zh-CN.md#接入模型)中描述的网关方式。

模型只有在被要求时才会先推理再回答。给 harness 传 `thinkingLevel`，例如 `"medium"`，
作为没有自己指定级别的运行的默认值。只有会推理的模型才会被要求推理：配置写明 `reasoning: true`，
或者端点的模型列表写明它会推理。用户按 id 添加的模型是 `false`，直到用户在设置里勾选，
或者由你的代码用 `client.providers.put` 标出你知道会推理的模型。
任务在 `prepare` 的返回值里用 `thinkingLevel` 要求推理，不采用 harness 的级别。
每种端点收到什么，见[架构文档 8.5 节](../architecture.zh-CN.md#85-推理)。

## 5. 给 agent 工具

宿主拥有的工具在宿主运行的地方运行：

```ts
import type { HostTool } from "@pi-web-harness/runtime-host";

const readDocument: HostTool = {
  name: "read_document",
  label: "Read document",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    return {
      content: [{ type: "text", text: editor.getText() }],
      details: null,
    };
  },
};

createWebHarness({
  // ...
  // "ask" makes the run wait for the user before each call.
  tools: [readDocument, { ...replaceSelection, policy: "ask" }],
});
```

询问里说的是宿主告诉它的话，用的是你的措辞：给工具一个 `approval`，或者给宿主
一个对所有工具（包括客户端提供的工具）生效的 `approvalPrompt`。两者都可以是调用
的函数，并且可以去查数据：

```ts
const replaceSelection: HostTool = {
  // ...
  label: "替换选中的文字",
  policy: "ask",
  approval: ({ args }) => ({
    target: editor.getSelectedText(),
    description: `替换为 ${String((args as { text?: string }).text ?? "").length} 个字符。`,
    remember: false, // asked about every time
  }),
};
```

`<Chat renderers={{ approval: MyCard }} />` 用你自己的卡片绘制这个问题。它的
`decide` 在前 400 毫秒内什么也不做，这样一次已经在路上的点击不会成为回答。

属于某个组件的工具由客户端提供，在组件挂载期间有效。宿主在运行这种工具之前会
先询问用户，除非你的 `toolPolicy` 另有规定。

```tsx
useEffect(
  () =>
    // Returns the function that withdraws the tools, which is what an effect returns.
    client.tools.provide([
      {
        name: "highlight_text",
        description: "Highlight a passage of the document on the page.",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
        // The arguments are what the model wrote. Check them before acting.
        execute: (args) => highlight(args),
      },
    ]),
  [],
);
```

## 6. 定制聊天

```tsx
<Chat
  client={client}
  locale="zh-CN"
  theme="auto"
  // Hide what your users must not change.
  features={{ settings: false, modelPicker: false }}
  // Any label, by key.
  labels={{ "composer.placeholder": "就这份文档提问" }}
  // Your own card for one of your tools.
  renderers={{ tools: { read_document: DocumentCard } }}
  // Images in replies load from these origins only. None by default.
  media={{ allowedOrigins: ["https://cdn.example.com"] }}
/>;
```

```tsx
import type { ToolProps } from "@pi-web-harness/ui-react";

function DocumentCard({ call, result, waiting }: ToolProps) {
  // `call.args`, `result.text` and `result.details` (what a tool with
  // `shareDetails` hands to clients) are model output and tool output: check
  // their shape and draw them as text, never as markup. `waiting`: the call
  // waits for the user's answer.
  if (waiting) return <p>可以读取这篇文档吗？</p>;
  return <p>{result ? "已读取文档" : "正在读取文档…"}</p>;
}
```

颜色、字体和圆角通过自定义属性穿过 shadow 边界：

```css
.assistant {
  --pi-color-accent: #7a3fb1;
  --pi-radius: 14px;
}
```

`features={{ thinking: true }}` 会在模型旁边加一个选择模型推理多少的控件：harness 的默认值、
不思考、低、中、高。它只在 Host 接受级别、且模型能推理时显示。

你自己的内容放在固定的位置：`slots` 用于空对话、每个回答下方和标题栏，`suggestions`
是空对话里的按钮。回答下方的插槽拿到这个回答和这一轮的消息，其中有你的工具的结果，
所以它可以显示工具找到了什么：

```tsx
import type { AnswerSlotProps } from "@pi-web-harness/ui-react";

function Sources({ turn }: AnswerSlotProps) {
  const searched = turn
    .flatMap((message) => message.parts)
    .some((part) => part.type === "tool-result" && part.name === "search");
  // Tool output is untrusted: draw it as text.
  return searched ? <p part="sources">来自你的搜索</p> : null;
}

// Once, outside the component, so the chat keeps what it drew.
const slots = { afterAnswer: Sources };

<Chat
  client={client}
  slots={slots}
  suggestions={[{ label: "总结这份文档" }]}
/>;
```

插槽在 shadow root 里：用 `.assistant::part(sources)` 设置它们的样式。`onStateChange`
告诉你自己的启动入口是否有运行在进行、是否在等用户，`features={{ launcher: false }}`
则隐藏聊天自带的启动按钮。

选项、自定义属性和 part 的完整列表见
[packages/ui-react](../../packages/ui-react)。

## 7. 或者构建你自己的界面

聊天应用是用 hooks 搭出来的，你可以直接使用这些 hooks。

```tsx
import { useChat, useSessions } from "@pi-web-harness/ui-react";
import { useState } from "react";

function OwnChat() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const { sessions } = useSessions(client);
  // With no session id, the first message creates the session.
  const chat = useChat(client, sessionId, { onSession: setSessionId });

  return (
    <>
      <nav>
        {sessions.map((one) => (
          <button key={one.id} onClick={() => setSessionId(one.id)}>
            {one.title || "未命名"}
          </button>
        ))}
      </nav>
      {chat.session?.messages.map((message) => (
        // A message keeps its identity while it does not change, so a
        // memoized component re-renders only for the message that streams.
        <MessageView key={message.id} message={message} />
      ))}
      {chat.approvals.map((approval) => (
        <AskFirst
          key={approval.id}
          approval={approval}
          onAnswer={(decision) => chat.decide(approval.id, decision)}
        />
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("input");
          if (field instanceof HTMLInputElement) void chat.send(field.value);
        }}
      >
        <input name="input" disabled={!chat.canSend} />
        {chat.running && (
          <button type="button" onClick={chat.cancel}>
            停止
          </button>
        )}
      </form>
    </>
  );
}
```

一条消息是一组 part：`text`、`thinking`、`tool-call`、`tool-result`、`image`、
`compaction`，启用生成式界面时还有 `a2ui`。次版本可能新增种类，所以遇到不认识
的种类就什么都不画。`Transcript`、`Composer`、`SessionList`、`Approvals` 和
`Markdown` 也都有导出，适合只替换聊天一部分的界面。

如果你自己绘制模型输出，请遵循聊天应用的做法：文本就当文本，链接仅限
`http`、`https` 和 `mailto`，不加载你没有允许的源的远程图片。`safeLink` 和
`Markdown` 已经替你做了这些。

## 8. 上线之前

- **阅读[威胁模型](../threat-model.zh-CN.md)。** 它说明了持有密钥的页面应该
  发送怎样的内容安全策略。
- **决定哪些工具要先询问。** 会改变某些东西、或者会把东西发出去的工具都应该。
  在它的 `approval` 里说明这次调用做什么、作用在什么上；如果一次“允许”不该覆盖下
  一次调用，就不要提供“在本次对话中允许”。
- **标签页关闭时运行会停止**，除非宿主在 SharedWorker 里。README 在
  [长时间的运行与长会话](../../README.zh-CN.md#长时间的运行与长会话)中说明了做法。
- 应用关闭 agent 时**调用 `harness.dispose()`**。
- **服务端渲染。** 在服务器上 `Chat` 渲染一个空元素，到浏览器里才绘制自己。
  宿主只能在浏览器里创建：它需要 IndexedDB。
