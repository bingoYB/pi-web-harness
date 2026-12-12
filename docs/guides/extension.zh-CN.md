# 指南：浏览器扩展

[English](./extension.md) · **简体中文**

在 Manifest V3 扩展里放一个 agent：宿主在 service worker 中，聊天在侧边栏中，
页面由内容脚本读取。只在 Chrome 中验证过。

其他指南：[React](./react.zh-CN.md) 和
[纯 TypeScript](./plain-typescript.zh-CN.md)。完整的扩展见
[examples/extension](../../examples/extension)。

## 各部分如何配合

| 部分     | 运行位置                 | 可以做什么                                   |
| -------- | ------------------------ | -------------------------------------------- |
| 宿主     | service worker 中        | 一切：模型循环、工具、存储、密钥             |
| 客户端   | 侧边栏、弹出页、选项页中 | 协议提供的一切                               |
| 内容脚本 | 网页中                   | 提供工具，别无其他。而且只有你开启后才可以。 |

service worker 是放宿主的合适位置。模型请求从那里发出，所以有了主机权限就不受
CORS 限制；密钥位于扩展的源中，任何网页都碰不到。

## 1. 安装

```bash
pnpm add @pi-web/adapter-webextension @pi-web/model-pi-ai @pi-web/persistence @pi-web/ui-react
```

需要现成的读取页面或操作标签页的工具时，再加上 `@pi-web/extension-tools`。

## 2. 清单

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "116",
  "background": { "service_worker": "background.js" },
  "side_panel": { "default_path": "index.html" },
  "action": { "default_title": "Open the assistant" },
  "permissions": ["sidePanel", "activeTab", "scripting"],
  "optional_host_permissions": ["https://*/*", "http://*/*"]
}
```

- `optional_host_permissions` 让扩展可以在用户保存 Provider 时只申请那一个端点
  的主机权限。安装时不授予任何权限。
- `activeTab` 和 `scripting` 用于在用户点击扩展按钮之后读取其所在的页面。如果
  不读页面，可以去掉。
- 不需要 `content_scripts` 条目，也不需要针对网页的主机权限。

## 3. service worker

在脚本的顶层启动宿主，不要放在监听器里或 `await` 之后，这样 Chrome 才能用发给
它的消息唤醒 worker。

```ts
// background.ts
import {
  hasEndpointPermission,
  startExtensionHost,
} from "@pi-web/adapter-webextension/background";
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";

const store = createIndexedDBStore("my-extension-agent");
startExtensionHost({
  store,
  models: createProviderRegistry({
    store,
    // A service worker cannot load code on demand: every kind listed is in its bundle.
    kinds: [openAICompatible],
    // Tells the connection test apart: no permission, or the endpoint is down.
    canReach: hasEndpointPermission,
  }),
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
```

把 worker 构建成单个文件。它不能在运行时导入代码块。

## 4. 侧边栏

```tsx
// panel.tsx
import {
  connectExtensionClient,
  requestEndpointPermission,
} from "@pi-web/adapter-webextension/client";
import { Chat } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(
  <Chat
    client={connectExtensionClient()}
    // The kinds the service worker bundles.
    providerKinds={["openai-compatible"]}
    // Asks for access to the endpoint the user entered, and nothing wider.
    requestAccess={requestEndpointPermission}
  />,
);
```

给侧边栏的根元素一个高度（`height: 100vh`），因为聊天会填满它的父元素。不用
React 的话，用 `@pi-web/chat` 的 `mountChat` 和同一个客户端。

Chrome 停掉 service worker 之后，客户端会自己重新连接，聊天会重新加载会话。
弹出页、选项页或扩展的标签页用同样的方式连接，它们看到的是同一批会话。

## 5. 读取页面

页面只能由内容脚本读取，而内容脚本运行在你无法控制的页面里。所以它拿到的连接
只能提供工具，别的什么都做不了，而且只有你开启后才有：

```ts
// background.ts
startExtensionHost({
  // ...
  // Puts this file into the tab in front when a run starts.
  contentTools: { inject: "content.js" },
});
```

```ts
// content.ts
import { provideContentTools } from "@pi-web/adapter-webextension/content";
import { readPageText, readSelection } from "@pi-web/extension-tools/content";

provideContentTools([readPageText({ maxChars: 12_000 }), readSelection()]);
```

宿主在运行这些工具之前会先询问用户，除非你的 `toolPolicy` 另有规定。它们返回的
是页面的文字：模型会读到它，而它可能是专门写来操纵模型的。
[威胁模型](../threat-model.zh-CN.md)说明了有哪些限制。

使用 `activeTab` 时，用户在某个标签页点击扩展按钮后，Chrome 才授予对该标签页的
访问。`chrome://` 地址之类的浏览器页面无法读取。

只需要 `chrome.*`、不需要页面的工具在 worker 中运行：

```ts
import { listTabs } from "@pi-web/extension-tools/background";

startExtensionHost({ /* ... */ tools: [listTabs()] });
```

每个这样的工具都需要其 API 所需的权限。该包的
[README](../../packages/extension-tools) 列出了它们。

## 6. 运行与 worker 的生命周期

Chrome 会停掉 30 秒内没有收到扩展事件的 service worker。打开着的侧边栏会让它
保持清醒。侧边栏关闭后，只要有运行或任务在进行，宿主会自己让 worker 保持
清醒，也只在那时这样做（`keepAlive`，默认开启）。

Chrome 仍然可能停掉 worker：浏览器关闭时、扩展更新时，或内存紧张时。被打断的
运行在下次打开侧边栏时会显示为已中断，聊天会提供继续的选项。可能已经生效的
工具调用，没有用户的决定不会被重复。

测量了什么、怎么测的，见
[适配器的 README](../../packages/adapter-webextension)。

## 7. 上线之前

- **权限要得越少越好。** 只要一个端点的主机权限，用 `activeTab` 而不是所有
  站点。商店审核会看清单。
- **不要把你自己的密钥放进扩展。** 任何人都可以下载并解包扩展。密钥应该属于
  用户，或者放在你的网关后面。
- **不要使用 `externally_connectable`**，或者只列出你完全控制的页面。宿主接受
  来自扩展自身页面的连接。
- **侧边栏开着时更新扩展**，会留下一个停在旧构建上的页面。如果协议版本变了，
  它的命令会被拒绝，返回 `UNSUPPORTED_VERSION` 和一条提示重新加载的消息。规则见
  [versioning.zh-CN.md](../versioning.zh-CN.md)。
- **其他浏览器**没有测试过。已知的情况见
  [compatibility.zh-CN.md](../compatibility.zh-CN.md#浏览器)。
