# 指南：纯 TypeScript

[English](./plain-typescript.md) · **简体中文**

在不使用框架、或使用 React 以外框架的页面里放一个 agent。有两种方式，可以
组合使用：挂载现成的聊天应用，或者根据客户端的事件绘制你自己的界面。

其他指南：[React](./react.zh-CN.md) 和[扩展](./extension.zh-CN.md)。

## 1. 安装

```bash
pnpm add @pi-web-harness/adapter-web @pi-web-harness/model-pi-ai @pi-web-harness/chat
```

`@pi-web-harness/chat` 自带 React，所以页面不需要 React。如果一切都自己绘制，可以不装
它。

## 2. 启动宿主

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

const harness = createWebHarness({
  ...createDemoModel(), // Answers offline. See step 5 for a real model.
  databaseName: "my-app-agent",
});
const { client } = harness;
```

## 3. 挂载聊天

```html
<div id="assistant" style="height: 600px"></div>
```

```ts
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client,
  layout: "inline", // or "floating": a button in the corner that opens a window
  locale: "zh-CN",
});

// The handle is how the page talks to the chat.
chat.send("总结这个页面");
chat.newSession();
```

如果你手里只有模板，也可以用元素的形式：

```html
<pi-web-chat layout="floating" locale="zh-CN" theme="dark"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  // What does not fit in an attribute is a property.
  document.querySelector("pi-web-chat").client = client;
</script>
```

聊天应用位于 shadow root 中。颜色、字体和圆角通过自定义属性从外部设置，写在
该元素或任意祖先元素上：

```css
#assistant {
  --pi-color-accent: #7a3fb1;
  --pi-radius: 14px;
}
```

你自己对某个工具调用的绘制，是一个往元素里填内容的函数。part 每次变化时它都会
被再次调用。`renderers.approval` 用同样的方式绘制工具调用之前的问题。问题可以回答
时它会以 `armed` 为 true 被再次调用；在那之前它的 `decide` 什么也不做。

```ts
mountChat(element, {
  client,
  renderers: {
    tools: {
      read_document(element, { call, result, waiting }) {
        // The arguments and the result are model output and tool output.
        // Write them with `textContent`, never as HTML. `waiting`: the call
        // waits for the user's answer to its approval prompt.
        element.textContent = waiting
          ? "等待你确认"
          : result
            ? "已读取文档"
            : "正在读取…";
      },
    },
  },
});
```

页面自己的内容也用同样的方式放在固定的位置：`slots` 接收往元素里填内容的函数，
用于空对话（`emptyState`）、每个回答下方（`afterAnswer`）和标题栏（`headerActions`）。
`suggestions` 是空对话里的按钮，点击后发送自己的文字。

```ts
mountChat(element, {
  client,
  suggestions: [{ label: "总结这个页面" }],
  slots: {
    headerActions(element, { send, status }) {
      const button = document.createElement("button");
      button.setAttribute("part", "summarize"); // styled with #assistant::part(summarize)
      button.textContent = status === "running" ? "处理中…" : "总结";
      button.addEventListener("click", () => send("总结这个页面"));
      element.append(button);
    },
  },
});
```

回答下方的插槽拿到这个回答和这一轮的消息，其中有你的工具的结果。它们不可信：
用 `textContent` 写入。运行开始或结束时 `<pi-web-chat>` 会发出 `pi-state-change`，
供页面自己的启动入口使用。

## 4. 或者自己绘制

聊天应用做的每件事都经过客户端，你也可以这样做。

```ts
const { id: sessionId } = await client.sessions.create();

// Called with the whole session after every change. A message that did not
// change is the same object as before, so compare by identity to skip it.
const unsubscribe = client.sessions.subscribe(sessionId, ({ session }) => {
  render(session.messages);
  stopButton.hidden = session.run?.status !== "running";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const run = await client.runs.start({ sessionId, input: field.value });
  stopButton.onclick = () => client.runs.cancel(run.id);
});
```

`runs.start` 还接受 `thinkingLevel`，从 `"off"` 到 `"max"`，要求能推理的模型在这次运行中推理。
不传时采用 Host 的默认值。模型思考的内容以 `thinking` 片段出现在回答之前。

一条消息有一个 `role` 和一组 `parts`。绘制你认识的种类，其余的什么都不画：
次版本可能新增种类。

```ts
function render(messages: Session["messages"]) {
  list.replaceChildren(
    ...messages.map((message) => {
      const item = document.createElement("li");
      item.dataset.role = message.role;
      for (const part of message.parts) {
        if (part.type !== "text") continue;
        const text = document.createElement("p");
        // Model output. `textContent`, not `innerHTML`.
        text.textContent = part.text;
        item.append(text);
      }
      return item;
    }),
  );
}
```

等待用户答复的工具调用挂在运行上：

```ts
for (const approval of session.run?.approvals ?? []) {
  // All of it as text: `title`, `target` and `description` are the host's
  // words, which may quote the model, and `args` is what the model wrote.
  heading.textContent = approval.title ?? approval.tool;
  target.textContent = approval.target ?? "";
  detail.textContent = approval.description ?? "";
  // Keep the buttons disabled for a moment, so a click on its way cannot answer.
  allowButton.onclick = () => client.approvals.resolve(approval.id, "allow");
  denyButton.onclick = () => client.approvals.resolve(approval.id, "deny");
  // Offer "allow in this chat" only when the host does.
  alwaysButton.hidden = approval.remember === false;
}
```

客户端的其余部分：`sessions.list`、`rename` 和 `delete`，用于设置的
`providers` 和 `models`，用于一次性作业的 `tasks`，`memory`，以及用来了解宿主
能力的 `hello`。[docs/api/client.md](../api/client.md) 列出了每个方法。

## 5. 真实模型与工具

两者都在创建宿主的地方配置，在任何类型的应用中都一样。
[React 指南](./react.zh-CN.md#4-让用户连接自己的模型)展示了 Provider 注册表和
工具，那些代码都与 React 无关。如果挂载了聊天应用，用户就在它的设置页添加
Provider。没有挂载的话，请在你自己的表单里调用 `client.providers.put`、
`client.providers.setCredential` 和 `client.models.setDefault`。

## 6. 上线之前

- **阅读[威胁模型](../threat-model.zh-CN.md)。** 聊天应用不需要在内容安全策略
  中开任何例外，并且可以在要求 Trusted Types 的情况下运行。
- **标签页关闭时运行会停止**，除非宿主在 SharedWorker 里。见
  [长时间的运行与长会话](../../README.zh-CN.md#长时间的运行与长会话)。
- 视图消失时调用 **`unsubscribe()`**，应用关闭 agent 时调用
  **`harness.dispose()`**。
