# Pi Web Harness

[![CI](https://github.com/bingoYB/pi-web-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/bingoYB/pi-web-harness/actions/workflows/ci.yml)

[English](./README.md) · **简体中文**

完全运行在浏览器里的 Agent Harness。它把
[pi-agent-core](https://github.com/earendil-works/pi) 嵌入网页应用或浏览器扩展（Chrome 的
Manifest V3，或 Firefox 的 V2 和 V3），Agent 循环、工具、会话和存储都留在用户设备上，模型请求也从这里直接发出。

不需要搭建 Agent 后端。用户用自己的密钥，把 Agent 指向自己的模型端点。

![网页示例“Pi 工具箱”：JSON 工具报告第 3 行有错，右侧停靠的助手读取了工具（显示为已完成的 read_tool 调用），并用 Markdown 回答，代码块里给出出错的那一行和指向错误位置的 ^。](./docs/images/toolbox-assistant.zh-CN.webp)

> **状态：v1.0 已发布。** 十二个包已发布到 npm 的 `@pi-web-harness` 下。运行时、两个适配器、对话应用和示例都可运行，并在 Chrome 中有测试覆盖；在 Firefox 中也有，扩展自身的页面除外。
> 从 1.0 起哪些东西保持不变，见 [docs/versioning.zh-CN.md](./docs/versioning.zh-CN.md)。
> 详见[当前可用的能力](#当前可用的能力)。

## 为什么做这个

多数 Agent 方案默认有一台服务器：它保管供应商密钥、运行循环，再把结果流式推给一个很薄的客户端。
对于想留在本地的产品，这个形态并不合适。例如直接处理用户眼前页面的扩展，
或者不应该看到用户对话内容的网页工具。

Pi Web Harness 走另一条路：

- **Agent 运行在用户所在的地方。** 循环、工具执行和会话历史都留在标签页或扩展的 Service Worker 中。
- **模型连接归用户所有。** 端点、模型和密钥都由用户选择。请求从浏览器发往该端点，不经过其他地方。
- **一套 SDK，两种目标。** 网页应用和扩展共用同一套客户端 API、同一份协议和同一组 React 组件，只有适配器不同。

## 工作方式

```mermaid
flowchart LR
  UI["你的 UI<br/>(对话应用，或自行实现)"] --> Client["@pi-web-harness/client"]
  Client -->|transport| Host["@pi-web-harness/runtime-host"]
  Host --> Agent["pi-agent-core"]
  Host --> Store[("IndexedDB")]
  Agent --> Tools["你的工具"]
  Agent -->|"pi-ai，用户的密钥"| Model["模型端点"]
```

**Runtime Host** 持有 Agent 循环。**Client** 通过一份带版本号的小协议与它通信。
**Adapter** 决定 Host 运行在哪里、协议由什么承载：

| 目标     | Host 所在位置               | 传输方式                                    | 生命周期                                                             |
| -------- | --------------------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| 网页应用 | 页面内，每个标签页一个 Host | 进程内调用，标签页之间用 `BroadcastChannel` | 会话在刷新后保留。运行随所在标签页结束。其他标签页可以观察并取消它。 |
| 扩展     | MV3 Service Worker          | `chrome.runtime` Port，自动重连             | 面板关闭后运行仍继续，前提是浏览器没有回收 Worker。                  |

每次运行通过 Web Lock 由唯一一个 Host 持有。如果该标签页或 Worker 消失，
下一个读取该会话的 Host 会把运行标记为 `interrupted`，不会让它永远停在运行中，
也不会自行重放工具调用。

完整设计见 [docs/architecture.zh-CN.md](./docs/architecture.zh-CN.md)。

## 当前可用的能力

| 领域                                                                 | 现状                                                                                                                                                                                   |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 支持流式输出和工具调用的 Agent 循环                                  | 可用                                                                                                                                                                                   |
| 网页适配器，含多标签页协调                                           | 可用                                                                                                                                                                                   |
| 扩展适配器，含自动重连的客户端                                       | 可用：Chrome 的 Service Worker，Firefox 的事件页（Manifest V2 和 V3）                                                                                                                  |
| 会话持久化到 IndexedDB                                               | 可用，按最近使用排序，可重命名和删除                                                                                                                                                   |
| 幂等的 `run.start`、取消、中断运行恢复                               | 可用                                                                                                                                                                                   |
| 显式长期记忆（`put`、`search`、`delete`）                            | 可用                                                                                                                                                                                   |
| 任务：输入有类型、输出经过校验的单项模型调用                         | 可用                                                                                                                                                                                   |
| 模型直连：用户自行添加 Provider，密钥加密存储                        | 可用，支持 OpenAI 兼容和 Anthropic 兼容端点。已针对本地夹具端点验证，并由 `pnpm test:live` 用真实密钥跑过一个 OpenAI 兼容端点。没有直接调用过托管 API，也没有跑过 Anthropic 兼容端点。 |
| 能说明端点为什么不能用的连接测试                                     | 可用：CORS、CSP、扩展权限、密钥、模型、限流                                                                                                                                            |
| 可嵌入的对话应用：会话、Markdown、工具调用、设置                     | 可用，形式为 React 组件、函数调用或自定义元素，有英文和简体中文                                                                                                                        |
| 样式隔离、严格 CSP、键盘操作、无障碍检查                             | 可用，每一项都有浏览器测试                                                                                                                                                             |
| 结构化消息（思考过程、工具参数、图片、用量）                         | 可用：思考过程、带参数的工具调用、工具结果、用量，以及用户附带的图片                                                                                                                   |
| 增量事件，漏掉事件后自动重新同步                                     | 可用                                                                                                                                                                                   |
| 运行失败或取消后保留模型历史                                         | 可用，保留到最后一条完成的消息                                                                                                                                                         |
| 先询问再执行的工具、由页面或内容脚本提供的工具、HTTP 上的 MCP 服务器 | 支持。每次调用都有策略，对话里有确认提示，单条结果可增加的内容有上限。用脚本化的模型和 MCP 测试替身验证过。审批和客户端提供的工具也用真实模型跑过。没有用真实的 MCP 服务器验证。       |
| 基于 A2UI 的生成式 UI（可选开启）                                    | 支持：模型写出的表单和选项，在 Host 中校验，在对话中绘制。只有两端都要求时才开启。                                                                                                     |
| 比标签页活得更久的运行、运行期间的输入、中断之后继续                 | 可用：SharedWorker 中的 Host、工作期间保持唤醒的后台，以及 `run.resume`。用离线演示模型做过测量。                                                                                      |
| 长会话与图片                                                         | 可用：超出模型上下文窗口的会话会被摘要，输入可以带图片。用脚本化的模型验证过，摘要和图片也用真实模型跑过一次。                                                                         |
| 供应用使用的追踪钩子，没有遥测                                       | 有：`onTrace` 报告时间、结果和 token 数，不含内容                                                                                                                                      |
| 说明什么可能变化的策略、API 参考、威胁模型                           | 有：[版本策略](./docs/versioning.zh-CN.md)、[docs/api](./docs/api)、[威胁模型](./docs/threat-model.zh-CN.md)                                                                           |
| 浏览器                                                               | Chrome 和 Firefox：[运行过什么](./docs/compatibility.zh-CN.md#浏览器)。Safari 没有运行过。                                                                                             |
| npm 包                                                               | 已发布：十二个包的 1.0.1，由发布流程通过 npm trusted publishing 发布，附带来源证明                                                                                                     |

后续做什么、按什么顺序做，见 [docs/roadmap.zh-CN.md](./docs/roadmap.zh-CN.md)。

## 运行示例

需要 Node.js 22.19 或更高版本，以及 pnpm 11。

```sh
pnpm install
pnpm dev:web
```

打开 Vite 输出的地址，看到的是“Pi 工具箱”，一个小型工具站：JSON 格式化与校验、Base64 与 URL 编码、
正则表达式测试、Markdown 预览、文本对比、时间戳转换和颜色转换，全部在页面里运行，
完整的对话应用作为助手停靠在工具旁边。点击工具下方的问题，例如“这段 JSON 哪里有错？”：
助手不经询问直接读取工具，并用 Markdown 回答。点击“填入示例”：助手在替换输入之前先询问，
确认框写明替换哪个输入框、换成什么，页面随后提供撤销。在你添加 Provider 之前由离线演示模型回答，
不需要密钥。要使用真实模型，点击助手标题栏中的齿轮打开设置，添加一个 Provider，测试它，
然后在发送按钮旁选择它的模型。页面必须处于安全上下文，`localhost` 满足这一条件。
工具站可以在中文和英文之间、浅色和深色之间切换。

助手修改工具之前，会用工具站自己的话先问你。替换你输入的文字会被标记出来，而且每次都会问：

![助手在替换 JSON 输入之前先询问：标题为“允许‘替换输入’吗？”的确认框写明是哪个工具的哪个输入框、多少个字符换成多少个字符、新内容的开头，并提供“允许”和“不允许”。](./docs/images/toolbox-approval.zh-CN.webp)

Provider 是对话应用里的一个页面。连接测试会列出端点的模型，用户可以写明每个模型能做什么，密钥保存后不再显示：

<img src="./docs/images/toolbox-settings.zh-CN.webp" width="420" alt="对话应用的设置页：名为“示例服务”的 Provider，地址 https://api.example.com/v1，OpenAI 兼容，密钥已保存，连接测试找到两个模型，下方是第一个模型的能力：能否读图片、能否先思考再回答，以及单次回复上限。">

工具站和对话应用跟随系统主题，也可以手动选择：

![深色主题下的工具站：颜色转换工具显示一种蓝色的深浅变化，助手用 Markdown 回答它的对比度。](./docs/images/toolbox-dark.zh-CN.webp)

这些截图由 `pnpm screenshots` 生成：它用离线演示模型驱动构建好的示例。示例服务的应答由脚本自己给出，不会访问网络。

`/#/examples` 列出六个集成示例页面，每个页面展示一种嵌入方式：`/react.html` 是 React 应用里的浮动窗口，
`/embed.html` 使用函数调用，`/element.html` 使用自定义元素，`/tools.html` 在每次工具调用之前先询问，
`/a2ui.html` 用一个表单来回答，`/shared.html` 把宿主放在 SharedWorker 里。

扩展示例：

```sh
pnpm build:extension
```

在 Chrome 或 Edge 116 及以上版本中，以“加载已解压的扩展程序”方式加载 `examples/extension/dist`。
在 Firefox 128 及以上版本中，在 `about:debugging` 中把 `examples/extension/dist-firefox-mv2/manifest.json`（或 `-mv3` 的）
作为临时附加组件加载；在那里面板位于侧栏中。
打开一个普通网页，点击扩展图标授权访问该标签页，然后在侧边栏发送消息。
面板会在读取页面之前先询问你。
Provider 可以在侧边栏的设置中添加，也可以在扩展的选项页中添加，两者都会请求访问你所填写的主机。

两个示例各有说明：[examples/web](./examples/web) 和 [examples/extension](./examples/extension)。

## 使用方法

### 在网页应用中

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createDemoModel } from "@pi-web-harness/model-pi-ai";

const harness = createWebHarness({
  ...createDemoModel(), // 换成真实模型，见“接入模型”。
  tools: [readDocument],
  databaseName: "my-app-agent",
});
const { client } = harness;

const { id: sessionId } = await client.sessions.create();
// 每次变化后都会带着最新的会话被调用：新消息、更多文本、一次工具调用。
const unsubscribe = client.sessions.subscribe(sessionId, ({ session }) => {
  render(session.messages, session.run);
});

const { id: runId } = await client.runs.start({ sessionId, input: "你好" });

// client.runs.cancel(runId) 停止生成。
// client.sessions.list()、rename() 和 delete() 管理已存储的会话。
// 视图卸载时调用 unsubscribe()。
// 应用退出时调用 await harness.dispose()。
```

### 在扩展中

在后台脚本（Chrome 的 Service Worker 或 Firefox 的事件页）顶层启动 Host，这样浏览器才能唤醒它：

```ts
// background.ts
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

startExtensionHost({ ...model, tools: [readActiveTab] });
```

在任意扩展页面中连接。客户端的 `sessions`、`runs`、`tasks`、`providers`、`models`、`memory` 接口与网页端完全一致：

```ts
// side-panel.ts
import { connectExtensionClient } from "@pi-web-harness/adapter-webextension/client";

const client = connectExtensionClient();
```

Host 只接受来自扩展自身页面的连接。内容脚本会被拒绝，除非你开启 `contentTools`，
而开启之后它也只能提供工具，别的什么都做不了，见[工具](#工具)。
要在网页里绘制聊天，开启 `contentClients`，并让内容脚本用 `connectContentClient`
连接：它可以做页面能做的事，但不能修改提供方和密钥。开启之前先读
[威胁模型](./docs/threat-model.zh-CN.md#网页里的聊天)。
Worker 自身的代码使用 `startExtensionHost` 返回的 `client`。

### 对话应用

一个组件就是整个窗口：会话、消息记录、输入框和设置。
它渲染在 shadow root 中，所以它的样式和你页面的样式互不影响。

```tsx
import { Chat } from "@pi-web-harness/ui-react";

// 填满所在的元素，或者以按钮的形式浮在页面上。
<Chat client={client} layout="floating" locale="zh-CN" theme="auto" />;
```

不使用 React 的应用用一次调用挂载同一个对话应用，或者把它当作一个元素来用。`@pi-web-harness/chat` 自带 React。

```ts
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), { client });
chat.send("总结这个页面");
```

```html
<pi-web-chat layout="floating"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  document.querySelector("pi-web-chat").client = client;
</script>
```

无需 fork 就能把它变成你自己的：

```tsx
<Chat
  client={client}
  // 把用户不该改的东西藏起来。
  features={{ sessions: true, settings: false, modelPicker: false }}
  // 按 key 替换任意文案。全部传入就等于添加了一种语言。
  labels={{ "composer.placeholder": "针对这篇文档提问" }}
  // 为你自己的某个工具绘制专属卡片。
  renderers={{ tools: { read_document: DocumentCard } }}
  // 回复中的图片只从这些来源加载。
  media={{ allowedOrigins: ["https://cdn.example.com"] }}
/>;
```

```css
/* 设计 token 以自定义属性的形式穿过 shadow 边界。`tokens` 选项可以在代码里设置同样的值。 */
.assistant {
  --pi-color-accent: #7048e8;
  --pi-radius: 12px;
}
```

也可以基于 Hook 自行实现 UI：`useSessions`、`useChat`、`useSession`、`useProviders` 和 `useModels`。
完整的选项、设计 token 和部件列表见 [packages/ui-react](./packages/ui-react)。

### 生成式界面

借助 [A2UI](https://a2ui.org)，模型可以用一个表单或一组按钮来回答，而不是用文字提问；用户在其中的操作就是下一次运行的输入。
它只有在两端都开启时才生效，在那之前，你的包里没有它的任何代码。

![网页示例的生成式界面页面：离线演示模型用一个反馈表单来回答，表单画在对话里，前后各有一句文字。](./docs/images/a2ui.zh-CN.webp)

```ts
// 创建 Host 的地方。
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const { client } = createWebHarness({
  // ...
  responseFormats: [createA2uiFormat()],
});
```

```tsx
// 绘制对话的地方。
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";

const a2ui = createA2uiRenderer();

<Chat client={client} a2ui={a2ui} />;
```

模型写出的每个块，都要先经过 Host 校验，客户端才会看到；不合法时 Host 会告诉模型原因。
surface 不能从你没有允许的来源加载媒体，不能在用户确认地址之前打开链接，也只能通过用户点击的按钮把内容传给模型。
使用 `mountChat` 时，从 `@pi-web-harness/chat/a2ui` 取得渲染器。细节和限制见 [packages/a2ui](./packages/a2ui)。

### 工具

工具是由 Host 注册的 pi-agent-core `AgentTool`。它运行在 Host 所在的上下文中，
因此网页工具可以读取应用状态，扩展工具可以调用 `chrome.*` API。

```ts
import type { HostTool } from "@pi-web-harness/runtime-host";

const readDocument: HostTool = {
  name: "read_document",
  label: "读取文档",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute(_callId, _args, signal) {
    signal?.throwIfAborted();
    return {
      content: [{ type: "text", text: editor.getText() }],
      details: null,
    };
  },
};
```

**先询问。** 给工具加上 `policy: "ask"`，运行就会在每次调用之前等待用户。
对话里会显示工具和它的参数，并给出三个回答：允许、本次对话中都允许、不允许。
“不允许”会作为工具错误到达模型，运行继续进行。
Host 上的 `toolPolicy` 可以逐次调用地做决定，并且先于工具自己的策略：

```ts
createWebHarness({
  tools: [readDocument, { ...sendMail, policy: "ask" }],
  toolPolicy: ({ tool, args, provided }) =>
    tool === "delete_everything" ? "deny" : undefined,
});
```

**询问时说什么。** 工具名称是给模型看的。提示要用你的话说明这次调用做什么、作用在什么上、有什么后果。
这些由 Host 来写，所以它能查到模型参数指向的东西。没有其他说明时，工具的 `label` 就是标题。
参数仍留在提示上，点一下就能看到：

```ts
const deleteBookmark: HostTool = {
  name: "delete_bookmark",
  label: "删除书签",
  description: "Move a bookmark to the trash.",
  parameters: { type: "object", properties: { id: { type: "string" } } },
  policy: "ask",
  // Runs in the host, only for a call that asks. It may be async.
  approval: async ({ args }) => {
    const { id } = args as { id: string };
    return {
      target: (await bookmarks.get(id))?.title ?? id,
      description: "移入回收站，可以在回收站恢复。",
      destructive: true, // the yes looks like it
      remember: false, // no "allow in this chat" for this tool
    };
  },
  async execute(_callId, { id }) {
    await trash(id);
    return {
      content: [{ type: "text", text: "Moved to the trash." }],
      details: null,
    };
  },
};

createWebHarness({
  tools: [deleteBookmark],
  // For every tool, including those of MCP servers and those a page provides.
  approvalPrompt: ({ tool }) =>
    tool === "highlight_text" ? { title: "高亮一段文字" } : undefined,
  // Answer no for the user after two minutes. Default: wait until the run ends.
  approvalTimeoutMs: 120_000,
});
```

提示里的一切都作为文本显示，因为说明可能引用模型写的内容。
要按自己的设计绘制这个问题，把 `renderers.approval` 传给对话应用。
它拿到审批、`armed` 和 `decide`；前 400 毫秒内 `decide` 什么也不做，这样一次已经在路上的点击不会成为回答：

```tsx
<Chat client={client} renderers={{ approval: MyApprovalCard }} />;
```

**工具所在的对话。** Host 工具的 `execute` 会拿到第五个参数：会话、运行，以及 `data`，
即该会话中由你自己存放 JSON 的一个小存储。它随会话保存、随会话删除，从不发给客户端。
对话记录用工具的 `label` 称呼这次调用。设置 `shareDetails: true` 后，
工具返回的 `details` 会和模型读到的文本一起交给客户端，供你自己的卡片绘制：

```ts
const searchBookmarks: HostTool = {
  name: "search_bookmarks",
  label: "Search bookmarks",
  description: "Search the user's bookmarks.",
  parameters: { type: "object", properties: { query: { type: "string" } } },
  shareDetails: true,
  async execute(_callId, { query }, signal, _update, chat) {
    const seen = (chat?.data.get("seen") ?? []) as string[];
    const found = await bookmarks.search(query, { exclude: seen, signal });
    chat?.data.set("seen", [...seen, ...found.map((one) => one.id)]);
    return {
      content: [{ type: "text", text: describe(found) }],
      details: { ids: found.map((one) => one.id) }, // untrusted, like the text
    };
  },
};
```

details 最多 16 384 个字符的 JSON，对话应用不绘制它。
数据存在哪里、谁能修改，见[架构文档](./docs/architecture.zh-CN.md#97-工具所在的会话与应用数据)。

**在页面所在之处运行的工具。** 客户端可以在保持连接期间把自己的工具借给 Host。
Host 在运行其中任何一个之前都会询问用户，除非你的策略另有决定：

```ts
const stop = client.tools.provide([
  {
    name: "highlight_text",
    description: "Highlight a passage of the document on the page.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    execute: (args) => highlight(args), // check `args`: the model wrote them
  },
]);
```

在扩展中，页面只能从内容脚本里读取。在后台开启 `contentTools`，再从脚本里提供工具。
它在运行开始时才为前台的标签页建立连接，而这个连接除了提供工具什么都做不了：

```ts
// background.ts: `inject` puts the script into the tab on demand, which works with `activeTab`
startExtensionHost({ ...model, contentTools: { inject: "content.js" } });

// content.ts
import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";
import {
  readPageText,
  readSelection,
} from "@pi-web-harness/extension-tools/content";

provideContentTools([readPageText(), readSelection()]);
```

**MCP 服务器。** 可以通过 HTTP 访问的服务器经由 `toolSources` 成为工具。
它们的每个工具都会先询问，除非你另有设置：

```ts
import { createMcpTools } from "@pi-web-harness/mcp";

const mcp = createMcpTools({
  servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
});
createWebHarness({ toolSources: [mcp] /* ... */ });
```

在页面中，服务器必须允许页面的源。在扩展中，清单必须授予它的主机权限。
工具返回的内容会在 `toolResultLimit` 个字符处截断，默认 40 000，这样一个很长的页面就不会占满上下文。
工具结果是页面或服务器的内容：模型可能被它误导，这正是在运行会改动东西的工具之前先询问的原因。

向 Host 传入 `beforeToolCall`，可以在这一切之前检查或拦截一次调用。

### 长时间的运行与长会话

页面里的运行属于它的标签页。想让运行在应用还有任何标签页开着时都能继续，就把 Host 放进 SharedWorker，
页面只持有一个客户端：

```ts
// agent-worker.ts
import { startSharedWorkerHost } from "@pi-web-harness/adapter-web/shared-worker";

startSharedWorkerHost({ databaseName: "my-app-agent", models });
```

```ts
// 页面中
import { connectSharedWorker } from "@pi-web-harness/adapter-web/shared-worker-client";

const client = connectSharedWorker(
  new SharedWorker(new URL("./agent-worker.ts", import.meta.url), {
    type: "module",
  }),
);
```

在扩展中，后台会在运行进行期间保持唤醒，也只在这期间，所以关闭侧边栏不会打断运行。

Agent 工作时用户可以继续发消息，当前运行会接收它。被中断的运行可以继续。
中断那一刻正在执行的工具调用可能已经生效，也可能没有，所以要先由用户逐个决定：

```ts
await client.runs.start({ sessionId, input: "顺便检查一下脚注" }); // 并入当前运行
await client.runs.resume({ sessionId, decisions: { [toolCallId]: "fail" } });
```

超出模型上下文窗口的会话会为模型做摘要，消息记录保留每一条消息，并标出摘要发生的位置。
输入可以带图片，前提是模型能读图片：它的配置写明 `input: ["text", "image"]`，或者端点的模型列表写明它能读图片。
用户也可以在设置里勾选。

```ts
await client.runs.start({
  sessionId,
  input: "这张图表说明了什么？",
  images: [{ mediaType: "image/png", data: base64 }],
});
```

对话应用自己就能完成这一切：运行期间输入框保持可用，可以添加图片，并提供继续被中断运行的入口。

### 任务

不是每次模型调用都是对话。任务（Task）是提示词由你写好的单项调用：分析一个书签、生成一套分类、翻译一段选中的文字。
在 Host 上定义它，就可以在任何地方按名字调用。它不会碰任何会话。

```ts
import { defineTask } from "@pi-web-harness/runtime-host";

interface Bookmark {
  title: string;
  summary: string;
  tags: string[];
}

export const analyzeBookmark = defineTask<
  { url: string; text: string },
  Bookmark
>({
  name: "analyzeBookmark",
  // JSON Schema。结果在交给你之前会先按它校验。
  outputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      summary: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["title", "summary", "tags"],
    additionalProperties: false,
  },
  // 每次调用都在 Host 中执行，所以这里的一切都可以依赖输入。
  prepare: ({ url, text }) => ({
    systemPrompt: "You describe web pages for a bookmark manager.",
    prompt: `url: ${url}\n\n${text}`,
    temperature: 0.2,
    // 只发一次模型请求。设为 true 时，模型可以调用 `tools`，直到给出答案。
    loop: false,
  }),
});
```

在创建 Host 的地方注册，然后通过客户端调用：

```ts
const harness = createWebHarness({ ...model, tasks: [analyzeBookmark] });
// 在扩展中：startExtensionHost({ ...model, tasks: [analyzeBookmark] });

const { output, usage } = await client.tasks.run(analyzeBookmark, {
  url,
  text,
});
output.tags; // string[]

// 按名字调用，适合不想把任务定义打包进页面的情况：
await client.tasks.run<{ url: string; text: string }, Bookmark>(
  "analyzeBookmark",
  { url, text },
);

// 当作普通函数使用。中止 signal 会取消这次调用。
const analyze = client.tasks.bind(analyzeBookmark);
await analyze({ url, text }, { signal });
```

没有 `outputSchema` 时，输出就是回复文本。模型不支持工具调用时，设置 `outputMode: "text"`，
可以写在定义里，也可以只用于某一次调用。`parse` 用来读取不是 JSON 的回复；设置 `retries` 后，
结果不合格时会告诉模型哪里不对，再问一次。
失败时以 `HarnessError` 拒绝，它的 `code` 说明出了什么问题，例如 `INVALID_TASK_OUTPUT` 或 `TASK_CANCELLED`。
细节见[架构文档](./docs/architecture.zh-CN.md#11-任务)。

### 接入模型

Host 获得模型的方式有两种。

**直连，使用用户自己添加的 Provider。** 这是本项目的核心场景。给 Host 一个 Provider 注册表，而不是一个模型：

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { anthropicCompatible } from "@pi-web-harness/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

const { client } = createWebHarness({
  databaseName: "my-app-agent",
  models: createProviderRegistry({
    // 用户可以添加的端点类型。只有这些会进入你的打包产物。
    kinds: [openAICompatible, anthropicCompatible],
  }),
});
```

注册表把 Provider 配置、加密后的密钥和默认模型存在 Host 的数据库里，与会话放在一起，除非你另给它一个 `store`。
没有自己的 `store` 时，在交给某个 Host 之前，它的每个调用都以 `INVALID_OPTIONS` 失败。

一共有四种类型：大多数网关和本地服务使用的 OpenAI Chat Completions API、Anthropic 的 Messages API、
OpenAI 的 Responses API，以及 Azure OpenAI 资源的 Responses API。各自需要填什么，见
[`@pi-web-harness/model-pi-ai`](./packages/model-pi-ai)。

其余都是客户端代码，所以在页面中和在扩展页面中写法相同。
对话应用自带一个设置页，提供注册表所支持的端点类型（用 `providerKinds` 可以只提供其中一部分），
`<ProviderSettings client={client} />` 则是可以单独使用的同一个表单。也可以自己调用客户端：

```ts
await client.providers.put({
  id: "ollama",
  name: "Ollama",
  kind: "openai-compatible",
  baseUrl: "http://localhost:11434/v1",
  models: [{ id: "qwen3:8b", contextWindow: 32_768 }],
});
// 只写：密钥可以替换或清除，但无法读回。
await client.providers.setCredential("ollama", apiKey);

const test = await client.providers.test("ollama");
if (!test.ok) showWhy(test.reason, test.detail); // "blocked_by_cors"、"unauthorized" 等

const models = await client.models.list(); // 手动填写的，加上端点列出的
await client.models.setDefault({ providerId: "ollama", modelId: "qwen3:8b" });

// 运行使用默认模型，或者它自己指定的模型：
await client.runs.start({
  sessionId,
  input: "你好",
  model: { providerId: "ollama", modelId: "qwen3:8b" },
});
```

任何 OpenAI 兼容端点的接法都一样：OpenAI、某个网关，或者 Ollama、LM Studio 这样的本地服务。
任务运行在默认模型上，或者运行在它的 `prepare` 返回的 `model` 上。

**推理。** 只有指定了级别，模型才会被要求推理，级别是 pi 的级别，从 `off` 到 `max`。
在那之前什么都不变。Host 的 `thinkingLevel` 是运行的默认值，一次运行可以指定自己的级别，
任务在 `prepare` 的返回值里指定自己的级别。只有配置或端点的模型列表写明 `reasoning: true` 的模型才会被要求推理，
用户也可以在设置里勾选。
模型思考的内容在消息记录中显示为思考过程片段。

```ts
createWebHarness({ ...options, thinkingLevel: "medium" });
await client.runs.start({ sessionId, input: "Plan it", thinkingLevel: "high" });
await client.providers.put({
  ...profile,
  models: [{ id: "qwen3:8b", reasoning: true }],
});
```

每种端点在某个级别下收到什么，见[架构文档](./docs/architecture.zh-CN.md#85-推理)。

**每次运行的指令、温度和长度。** `systemPrompt` 可以是一个函数，在运行开始时拿到会话和该会话的数据。
`temperature` 随一次运行的每个请求发送。`maxTurns` 让一次已经询问模型这么多次、还要再问的运行结束，
状态为失败，错误码 `TURN_LIMIT`。下一条消息开启一次新的运行。

```ts
createWebHarness({
  ...options,
  systemPrompt: async ({ data }) =>
    instructionsFor(await language(), data.get("pinned")),
  temperature: 0.2,
  maxTurns: 10,
});
```

直连能否成功取决于两点，连接测试能把它们与密钥错误区分开：

- **在网页应用中，端点必须允许浏览器来源（CORS）。** 有些托管 API 允许，有些不允许，
  本地服务通常需要配置来源白名单。[docs/compatibility.zh-CN.md](./docs/compatibility.zh-CN.md)
  记录了已验证的情况。
- **在扩展中，Service Worker 需要该端点的主机权限。** 有了权限，请求不受 CORS 限制。
  在 manifest 中声明 `optional_host_permissions`，并在用户保存 Provider 时发起请求：

```tsx
// 侧边栏或选项页
import { requestEndpointPermission } from "@pi-web-harness/adapter-webextension/client";

<Chat client={client} requestAccess={requestEndpointPermission} />;
```

```ts
// background.ts
import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";

startExtensionHost({
  databaseName: "my-extension-agent",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

Host 会自己查看扩展的权限，所以缺少权限时，连接测试会直接说明。

**使用一个固定的模型。** 传入 `model` 和 `streamFn`，而不是 `models`。
`createPiModel` 从一个由你自己配置的 [pi-ai](https://github.com/earendil-works/pi) `Models` 集合生成这两个参数。
如果希望把供应商密钥留在服务端，就用这种方式：给 provider 一个 `resolve` 函数，从你的后端获取短期凭证。
[examples/web/src/gateway-model.ts](./examples/web/src/gateway-model.ts)
演示了这种方式，网页示例加上 `?model=<id>` 即可切换到它。

> **关于浏览器中的密钥。** 存储的密钥在静态时是加密的，这让它不会出现在存储检查工具和导出结果里。
> 但它防不住运行在同一页面中的脚本（脚本可以让 Harness 去使用密钥），也防不住能读取浏览器配置文件的人。
> 当密钥属于正在使用应用的那个人时，直连是合适的。不要把你自己的供应商密钥下发到别人的浏览器里。
> 详见 [SECURITY.md](./SECURITY.md)。

### 记忆

长期记忆是显式的。存什么、把什么交给模型，都由应用决定：

```ts
await client.memory.put({
  scope: "user",
  id: "tone",
  text: "偏好简短回答",
  tags: ["style"],
});
const entries = await client.memory.search("user", "简短", ["style"]);
```

### 追踪

Harness 不向任何人上报。要度量 Agent 做了什么，给 Host 传入 `onTrace`，把事件发到你想发的地方：

```ts
createWebHarness({
  // ...
  onTrace(event) {
    if (event.type === "model.request")
      console.debug(
        event.model?.modelId,
        event.endedAt - event.startedAt,
        event.usage,
      );
  },
});
```

一次运行、一次模型请求、一次工具调用、一次摘要或一个任务结束时都会有一个事件。
它携带名称、id、时间和 token 数，从不携带说了什么。完整列表见
[packages/runtime-host](./packages/runtime-host#tracing)。

## 包

| 包                                                                        | 职责                                                                          |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [`@pi-web-harness/protocol`](./packages/protocol)                         | 两端共享的类型、命令、事件和运行时校验                                        |
| [`@pi-web-harness/client`](./packages/client)                             | 不依赖框架的 SDK，可运行在任意传输层之上                                      |
| [`@pi-web-harness/runtime-host`](./packages/runtime-host)                 | Agent 运行时：准入、所有权、持久化、事件、任务                                |
| [`@pi-web-harness/persistence`](./packages/persistence)                   | IndexedDB 存储和内存存储、数据迁移、凭证保险库                                |
| [`@pi-web-harness/model-pi-ai`](./packages/model-pi-ai)                   | Provider 注册表与连接测试、固定的 pi-ai 绑定、离线演示模型                    |
| [`@pi-web-harness/adapter-web`](./packages/adapter-web)                   | 网页应用装配，含多标签页协调，也可以把 Host 放进 SharedWorker                 |
| [`@pi-web-harness/adapter-webextension`](./packages/adapter-webextension) | MV3 Service Worker Host、页面客户端，以及给内容脚本提供工具和页内界面用的入口 |
| [`@pi-web-harness/ui-react`](./packages/ui-react)                         | 作为 React 组件的对话应用、它的组成部分，以及底层的 Hook                      |
| [`@pi-web-harness/chat`](./packages/chat)                                 | 面向任意页面的对话应用：`mountChat()` 和 `<pi-web-chat>`，内含 React          |
| [`@pi-web-harness/a2ui`](./packages/a2ui)                                 | 可选开启的 A2UI 生成式界面：给 Host 用的响应格式，和给对话用的渲染器          |
| [`@pi-web-harness/mcp`](./packages/mcp)                                   | 把 HTTP 上的 MCP 服务器变成 Host 的工具                                       |
| [`@pi-web-harness/extension-tools`](./packages/extension-tools)           | 给扩展用的现成工具：读取页面、读取选中内容、截取和切换标签页                  |

## 仓库结构

```text
packages/    SDK 本体，每个发布包一个目录。
examples/    可运行的参考应用：网页和扩展。
e2e/         驱动已构建示例的浏览器冒烟测试。
scripts/     对构建产物的检查：体积和只有一份 React。
test/        单元测试共用的夹具。
docs/        架构、路线图与端点兼容性。
```

## 开发

```sh
pnpm check                    # lint、类型检查、单元测试、构建、构建产物检查、API 检查
pnpm check:packages           # 打包每个包，并在工作区之外使用这些压缩包
pnpm docs:api                 # 公开 API 变化后重新生成 docs/api
pnpm test:browser             # 在真实浏览器中运行冒烟测试，需先执行 pnpm build
pnpm test:browser --web-only  # 跳过扩展用例
pnpm test:firefox             # 在 Firefox 中运行同样的 Web 检查和扩展，需先执行 pnpm build
pnpm format                   # 应用格式化和安全的 lint 修复
```

浏览器测试会自动查找已安装的 Chromium、Chrome 或 Edge，也可以用 `CHROMIUM_PATH` 指定。
Firefox 测试驱动已安装的 Firefox，可以用 `FIREFOX_PATH` 指定。
约定见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 运行要求

- 网页适配器需要安全上下文（HTTPS 或 `localhost`），并支持 Web Locks、IndexedDB 和 `BroadcastChannel`。
- 扩展示例在 Chrome 或 Edge 116 及以上版本中使用侧边栏 API，在 Firefox 128 及以上版本中使用侧栏。
- 代码对浏览器的完整要求，以及哪些浏览器运行过，见
  [docs/compatibility.zh-CN.md](./docs/compatibility.zh-CN.md#浏览器)。

## 文档

- 指南：[React 应用](./docs/guides/react.zh-CN.md)、[纯 TypeScript](./docs/guides/plain-typescript.zh-CN.md)、
  [浏览器扩展](./docs/guides/extension.zh-CN.md)
- [API 参考](./docs/api)：每个包的每个导出，由构建产物生成（英文）
- [架构](./docs/architecture.zh-CN.md)：各部分如何组合，以及这样设计的原因
- [版本与兼容性](./docs/versioning.zh-CN.md)：两次发布之间什么保持不变
- [威胁模型](./docs/threat-model.zh-CN.md)：保护什么、防范谁、哪些不设防
- [兼容性](./docs/compatibility.zh-CN.md)：哪些模型端点和哪些浏览器验证过，以及验证的时间
- [路线图](./docs/roadmap.zh-CN.md)：从 v0.1 到 v1.0 的技术方案及其现状
- [发布](./RELEASING.md)：如何发布一个版本（英文）
- [贡献指南](./CONTRIBUTING.md) · [安全](./SECURITY.md) · [更新日志](./CHANGELOG.md)（英文）

## 致谢

基于 [pi](https://github.com/earendil-works/pi) 构建：`pi-agent-core` 提供 Agent 循环，`pi-ai` 提供模型访问。

## 许可证

[MIT](./LICENSE)
