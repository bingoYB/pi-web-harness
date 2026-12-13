# 指南：浏览器扩展

[English](./extension.md) · **简体中文**

在浏览器扩展里放一个 agent：宿主在后台中，聊天在侧边栏中，页面由内容脚本读取。
按 Chrome 的 Manifest V3 编写并在其中验证。同样的代码也能在 Firefox 中运行，
Manifest V2 或 V3 都可以，清单见[第 8 节](#8-firefox)。

其他指南：[React](./react.zh-CN.md) 和
[纯 TypeScript](./plain-typescript.zh-CN.md)。完整的扩展见
[examples/extension](../../examples/extension)。

## 各部分如何配合

| 部分     | 运行位置                 | 可以做什么                                           |
| -------- | ------------------------ | ---------------------------------------------------- |
| 宿主     | service worker 中        | 一切：模型循环、工具、存储、密钥                     |
| 客户端   | 侧边栏、弹出页、选项页中 | 协议提供的一切                                       |
| 内容脚本 | 网页中                   | 提供工具，别无其他。而且只有你开启后才可以。         |
| 网页聊天 | 绘制聊天的内容脚本       | 客户端能做的一切，设置除外。同样只有你开启后才可以。 |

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

## 6. 网页里的聊天

助手也可以待在用户正在看的网页里，放在扩展自己在那里绘制的面板中。面板由内容
脚本绘制；在你允许之后，内容脚本作为客户端连接宿主：

```ts
// background.ts
startExtensionHost({
  // ...
  contentClients: true,
});
```

```tsx
// page-chat.tsx，一个内容脚本
import { connectContentClient } from "@pi-web/adapter-webextension/content";
import { Chat } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";

const host = document.createElement("my-extension-chat");
// 封闭的 root：网页脚本拿不到 shadowRoot，也就读不到对话。
const shadow = host.attachShadow({ mode: "closed" });
// 用户键入的内容不会触发网站自己的快捷键。
for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input"])
  host.addEventListener(type, (event) => event.stopPropagation());
const container = document.createElement("div");
shadow.append(container);
document.documentElement.append(host);

const client = connectContentClient();
const root = createRoot(container);
root.render(
  <Chat
    client={client}
    layout="floating"
    defaultOpen
    // 提供方和密钥在选项页中修改。
    features={{ settings: false }}
  />,
);
// 面板关闭时：root.unmount()、client.disconnect()、host.remove()。
```

不用 React 时，`@pi-web/chat` 的 `mountChat(container, { client, layout: "floating" })`
效果相同。使用 WXT 时，`createShadowRootUi` 接受 `mode: "closed"` 和
`isolateEvents`，把 `Chat` 放进它的容器即可。

- **与页面相同的客户端**，只是后台会拒绝 `refuse` 列出的命令。默认是
  `CONTENT_CLIENT_REFUSED`：对提供方、密钥或默认模型的修改。所以把聊天里的设置
  藏起来，留在选项页中。`contentClients: { refuse: [] }` 会放开它们，你也可以把
  自己的命令加进列表。
- **只在打开时连接。** 已连接的客户端会在 worker 每次睡去时再把它唤醒。面板打开
  时创建客户端，关闭时断开。它只在网页可见时重新连接；扩展更新后就永远停止，
  需要重新加载网页。
- **一个经典脚本文件。** 像工具脚本一样把 React 打包进去，并在库模式构建中定义
  `process.env.NODE_ENV`。按需从右键菜单或命令里用 `scripting.executeScript` 放进
  标签页（这两者都会授予 `activeTab`），或者在 `content_scripts` 中声明。
- **页面工具。** 它发起的运行与侧边栏一样获得页面工具：开启 `contentTools` 后，
  后台会邀请前台标签页，也就是这一个。脚本也可以用 `client.tools.provide` 自己
  提供工具。
- **网页能看到其中一部分。** 网页在捕获阶段添加的监听器会收到用户在聊天里键入的
  每个按键。网页可以遮住面板，并通过自定义属性改变它的颜色。网页的内容安全策略
  不作用于它，所以也保护不了它。攻破了自身渲染进程的网页可以使用这个客户端：读取
  会话、运行代理、回答它的询问。[威胁模型](../threat-model.zh-CN.md#网页里的聊天)
  有详细说明，以及隔离得更好的替代方案：框架中的扩展页面。

## 7. 运行与后台的生命周期

Chrome 会停掉 30 秒内没有收到扩展事件的 service worker。打开着的侧边栏会让它
保持清醒。侧边栏关闭后，只要有运行或任务在进行，宿主会自己让 worker 保持
清醒，也只在那时这样做（`keepAlive`，默认开启）。

Chrome 仍然可能停掉 worker：浏览器关闭时、扩展更新时，或内存紧张时。被打断的
运行在下次打开侧边栏时会显示为已中断，聊天会提供继续的选项。可能已经生效的
工具调用，没有用户的决定不会被重复。

Firefox 同样会在事件页空闲 30 秒后将其挂起，而且在那里，打开着的端口和仍在
流式返回的响应都不算活动。同一个保活机制在宿主有工作时让它保持运行。

测量了什么、怎么测的，见
[适配器的 README](../../packages/adapter-webextension)。

## 8. Firefox

同样的脚本和页面可以在 Firefox 中运行。不同的是清单，以及后台是事件页而不是
service worker。大多数 Firefox 扩展发布的是 Manifest V2：

```json
{
  "manifest_version": 2,
  "background": { "scripts": ["background.js"], "persistent": false },
  "browser_action": { "default_title": "Open the assistant" },
  "sidebar_action": {
    "default_title": "Open the assistant",
    "default_panel": "index.html"
  },
  "permissions": ["activeTab", "scripting"],
  "optional_permissions": ["https://*/*", "http://*/*"],
  "browser_specific_settings": {
    "gecko": { "id": "assistant@example.com", "strict_min_version": "128.0" }
  }
}
```

Manifest V3 用 `"background": { "scripts": ["background.js"] }`，用 `action`
代替 `browser_action`，并用 `optional_host_permissions` 代替
`optional_permissions` 里的匹配模式。

- **后台是同一个文件。** 和 Chrome 一样构建成一个经典脚本，并在顶层启动宿主。
- **用 `browser`，不用 `chrome`。** 在 Manifest V2 中，Firefox 的 `chrome`
  接受回调，不返回 promise。`browser` 在两个版本中都返回 promise。适配器和
  `@pi-web/extension-tools` 在有 `browser` 时使用它；你自己的后台代码也应如此：
  `const ext = globalThis.browser ?? chrome`。
- **用侧栏代替侧边栏面板。** `sidebar_action` 显示同一个页面。没有
  `chrome.sidePanel`，所以从工具栏按钮打开侧栏；按钮点击是用户操作，这是
  Firefox 的要求：

  ```ts
  // Manifest V2 中是 `browserAction`，V3 中是 `action`。
  (ext.action ?? ext.browserAction).onClicked.addListener(() =>
    browser.sidebarAction.toggle(),
  );
  ```

- **请求某个端点的主机权限。** Firefox 只在处理函数第一次 await 之前承认这次
  点击，所以 `requestEndpointPermission` 必须是点击做的第一件事。
  `ProviderSettings` 和 `Chat` 就是这样调用的。
- **Manifest V3 的主机权限**从 Firefox 127 起在安装时授予，用户可以在附加组件
  管理器中收回。按端点请求和 `canReach` 在两个版本中的用法相同。
- **`scripting.executeScript`** 从 Firefox 102 起在 Manifest V2 中也有，所以
  `contentTools: { inject }` 不需要别的调用。
- **最低版本。** harness 需要 `AbortSignal.any`，Firefox 从 124 起支持；
  `optional_host_permissions` 从 128 起才被读取。示例要求 128，它也是一个
  延长支持版本（ESR）。
- **内容脚本客户端**和网页里的聊天与 Chrome 中的一样，条件同第 6 节。

示例两种都会构建：`examples/extension/dist-firefox-mv2` 和
`dist-firefox-mv3`。在 `about:debugging`、此 Firefox、临时载入附加组件中加载
任意一个。浏览器测试在 Firefox 中检查了什么、够不到什么，见
[compatibility.zh-CN.md](../compatibility.zh-CN.md#firefox)。

## 9. 上线之前

- **权限要得越少越好。** 只要一个端点的主机权限，用 `activeTab` 而不是所有
  站点。商店审核会看清单。
- **不要把你自己的密钥放进扩展。** 任何人都可以下载并解包扩展。密钥应该属于
  用户，或者放在你的网关后面。
- **不要使用 `externally_connectable`**，或者只列出你完全控制的页面。宿主接受
  来自扩展自身页面的连接。
- **侧边栏开着时更新扩展**，会留下一个停在旧构建上的页面。如果协议版本变了，
  它的命令会被拒绝，返回 `UNSUPPORTED_VERSION` 和一条提示重新加载的消息。规则见
  [versioning.zh-CN.md](../versioning.zh-CN.md)。
- **其他浏览器。** 测试过 Chrome 和 Firefox，没有测试 Safari 和其他 Chromium
  构建。已知的情况见
  [compatibility.zh-CN.md](../compatibility.zh-CN.md#浏览器)。
