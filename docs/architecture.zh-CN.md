# 架构

[English](./architecture.md) · **简体中文**

本文描述 Pi Web Harness 当前的实际状态，即完成 v0.3 里程碑之后的状态：
模型直连、结构化消息、增量事件和按实体划分的存储。内容包括有哪些部分、它们如何通信、靠哪些规则保持一致。
代码与目标有差距的地方，相应章节会直接说明，后续如何改变见
[roadmap.zh-CN.md](./roadmap.zh-CN.md)。
唯一的例外是 UI 层：第 12 节同时给出了它的目标设计，这部分尚未实现。

## 目录

1. [目标与约束](#1-目标与约束)
2. [系统总览](#2-系统总览)
3. [包](#3-包)
4. [拓扑](#4-拓扑)
5. [协议](#5-协议)
6. [运行生命周期](#6-运行生命周期)
7. [持久化](#7-持久化)
8. [模型](#8-模型)
9. [工具](#9-工具)
10. [记忆](#10-记忆)
11. [任务](#11-任务)
12. [UI](#12-ui)
13. [安全模型](#13-安全模型)
14. [测试](#14-测试)
15. [已知限制](#15-已知限制)

## 1. 目标与约束

**目标。** 让网页应用或浏览器扩展在本地运行 Agent，连接用户自己配置的模型端点，不需要 Agent 后端。

设计的大部分由浏览器决定。系统的每个部分都要回应以下约束：

| 约束                                                                 | 结论                                                                        |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 标签页随时可能关闭。MV3 Service Worker 随时可能被停止。              | 无法保证任何清理代码会执行。所有权必须由浏览器释放，而不是由 Harness 释放。 |
| 同源的多个标签页共享存储，但不共享内存。                             | 两个 Host 可能看到同一个会话，但只能有一个运行它。                          |
| UI 和 Host 可能位于不同上下文（页面和 Service Worker）。             | 两者通过可序列化、带版本的协议通信，绝不共享对象。                          |
| 上下文之间的连接可能断开再恢复。                                     | 客户端必须能从零重建视图，并且绝不重放结果不确定的命令。                    |
| 没有服务端的密钥存储。                                               | 凭证属于用户，留在用户设备上，只由 Host 处理。                              |
| 页面发出的跨源请求受 CORS 约束。拥有主机权限的扩展上下文不受此约束。 | 能否访问模型端点，需要按目标分别处理。                                      |

由此得出三条原则：

- **本地优先。** 状态保存在设备上的 IndexedDB 中。除模型调用本身外，没有任何环节需要网络。
- **每次运行只有一个所有者。** 并发由浏览器管理的锁裁决，所有者崩溃也不会让运行卡住。
- **协议即边界。** UI 能做的一切都经过 `ClientTransport`。同一个客户端可以在进程内、跨标签页和跨扩展上下文工作。

## 2. 系统总览

```mermaid
flowchart TB
  subgraph App["你的网页应用或扩展"]
    UI["UI：@pi-web-harness/ui-react 或自行实现"]
    HostTools["Host 工具"]
  end
  UI --> Client["@pi-web-harness/client"]
  Client -->|ClientTransport| Adapter["@pi-web-harness/adapter-web 或 @pi-web-harness/adapter-webextension"]
  Adapter --> Host["@pi-web-harness/runtime-host"]
  HostTools --> Host
  Host --> Agent["pi-agent-core Agent"]
  Host --> Store[("@pi-web-harness/persistence")]
  Host -->|"用哪个模型"| Binding["@pi-web-harness/model-pi-ai"]
  Agent -->|streamFn| Binding
  Binding -.->|"Provider 配置、加密的密钥"| Store
  Binding --> PiAI["pi-ai"]
  PiAI -->|HTTPS| Endpoint["模型端点"]
```

系统由两半组成，通过一个接口相连。

**客户端一半**是应用代码调用的部分：`sessions`、`runs`、`tasks`、`providers`、`models` 和 `memory`。
它不持有任何 Agent 状态，只校验收到的数据，并按序号排列事件。

**Host 一半**拥有所有关键的东西：Agent 循环、工具执行、模型调用、用户的密钥，以及对存储的全部写入。
每个运行 Agent 的 JavaScript 上下文中有一个 Host。

两者之间是 `ClientTransport`：

```ts
interface ClientTransport {
  request(command: Command): Promise<unknown>;
  subscribe(listener: (event: HarnessEvent) => void): () => void;
  onReconnect?(listener: () => void): () => void; // a transport that reconnects
}
```

Runtime Host 直接实现这个接口，供同一个上下文中的客户端使用，这个客户端能看到所有事件。
对于隔着一条通道的客户端，`host.connect()` 返回一个 `HostConnection`：它是这个客户端专属的传输层，
只收到发给这个客户端的事件，并拥有它提供的工具。协议包中的 `serveWire` 在通道上提供这个连接，
`connectWire` 则是客户端一侧的传输层。两个带通道的适配器都由这三样东西搭成（[4.4 节](#44-放在你自己的通道之后的-host)）。

## 3. 包

| 包                     | 依赖                                                            | 职责                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `protocol`             | 无                                                              | 领域类型、命令、事件、`HarnessError`、运行时类型守卫、消息线路的两端                                                                                   |
| `client`               | `protocol`                                                      | 基于 `ClientTransport` 的公开 SDK 接口                                                                                                                 |
| `persistence`          | `protocol`、`idb`                                               | `Store` 接口及其 IndexedDB 和内存实现、数据迁移、凭证保险库                                                                                            |
| `runtime-host`         | `protocol`、`persistence`、`pi-agent-core`、`pi-schema`         | 命令分发、运行准入与所有权、事件发布、客户端连接的规则、任务、模型解析器接缝                                                                           |
| `model-pi-ai`          | `protocol`、`persistence`、`pi-ai`                              | Provider 注册表及其连接测试、端点类型、固定 pi-ai 模型的绑定、演示模型                                                                                 |
| `adapter-web`          | `client`、`persistence`、`protocol`、`runtime-host`             | 页面内 Host，以及跨标签页的事件中继和取消路由。另有两个独立入口：SharedWorker 中的 Host 和它的页面客户端。                                             |
| `adapter-webextension` | `client`、`persistence`、`protocol`、`runtime-host`             | Service Worker Host、Port 准入、自动重连的页面客户端、给内容脚本提供工具用的 Port、内容脚本用的客户端、主机权限辅助函数                                |
| `ui-react`             | `client`、`protocol`、React 和 React DOM（peer）                | 客户端之上的 Hook、`Chat` 组件及其组成部分、文案目录                                                                                                   |
| `chat`                 | `client`、`protocol`、`ui-react`、React、React DOM              | `mountChat()` 和 `<pi-web-chat>` 元素，面向不使用 React 的应用                                                                                         |
| `a2ui`                 | `protocol`、A2UI 的库，以及 `runtime-host` 和 `ui-react` 的类型 | 可选开启的生成式界面：`@pi-web-harness/a2ui/host` 是给 Host 用的响应格式，`@pi-web-harness/a2ui/react` 在对话中绘制 surface。唯一导入 `@a2ui/*` 的包。 |
| `mcp`                  | `runtime-host` 的类型                                           | 把 HTTP 上的 MCP 服务器变成 Host 的工具来源，自带一个基于 `fetch` 的客户端                                                                             |
| `extension-tools`      | `client` 和 `runtime-host` 的类型                               | 给扩展用的现成工具：给内容脚本用的页面工具，给后台用的标签页工具                                                                                       |

```mermaid
flowchart BT
  protocol
  client --> protocol
  persistence --> protocol
  runtime["runtime-host"] --> protocol
  runtime --> persistence
  web["adapter-web"] --> client
  web --> runtime
  ext["adapter-webextension"] --> client
  ext --> runtime
  ui["ui-react"] --> client
  chat --> ui
  model["model-pi-ai"] --> protocol
  model --> persistence
  mcp -.->|类型| runtime
  tools["extension-tools"] -.->|类型| client
  tools -.->|类型| runtime
```

依赖规则是有意为之的，应当一直保持：

- `protocol` 不依赖任何东西。它是两半唯一共享的包。
- `client` 和 `ui-react` 从不导入 Host 或存储。因此扩展页面的 UI 包中不含 Agent 运行时。
- 只有 `runtime-host` 导入 `pi-agent-core`，只有 `model-pi-ai` 导入 `pi-ai`。上游 API 的变化只会落在这两个包里。
  `runtime-host` 还导入了 `pi-schema`，也就是 pi-agent-core 用来校验工具参数的校验器，用于检查任务的输入和输出。
- `runtime-host` 不依赖 `model-pi-ai`。Host 接收一个模型绑定，或者一个按每次运行给出绑定的解析器，
  并不知道它们是怎么来的。`model-pi-ai` 中的注册表在结构上符合 Host 的接口，但不导入这些接口。
- 适配器只做装配，不包含 Agent 逻辑。
- `a2ui` 有两个互不导入的入口。Host 入口不含 DOM 代码，可以运行在 Service Worker 中。
  `runtime-host` 和 `ui-react` 都不导入它：由应用把两半分别交给两端。
- `mcp` 和 `extension-tools` 只导入类型。`runtime-host` 对两者一无所知：它接收工具和工具来源，不管是谁做的。
  `extension-tools` 中进入内容脚本的那部分，在运行时不导入任何东西。
- `chat` 是唯一打包了 React 的包。`ui-react` 把 React 留给应用，所以 React 应用不会得到第二份。

每个包从 `src/index.ts` 暴露 API，该文件只做重新导出。在工作区内，`exports` 指向 TypeScript 源码，
开发期间无需构建。发布时由 `publishConfig.exports` 指向 `dist`。

## 4. 拓扑

### 4.1 网页应用

```mermaid
flowchart LR
  subgraph TabA["标签页 A"]
    UA["UI"] --> CA["Client"] --> HA["Runtime Host"]
  end
  subgraph TabB["标签页 B"]
    UB["UI"] --> CB["Client"] --> HB["Runtime Host"]
  end
  HA <--> DB[("IndexedDB")]
  HB <--> DB
  HA <-.->|BroadcastChannel| HB
  HA -.-> Locks{{"Web Locks"}}
  HB -.-> Locks
```

`createWebHarness` 在页面内构建一个 Host，并立即返回它的客户端。每个打开相同 `databaseName` 的标签页，
都会在同一个 IndexedDB 数据库上得到自己的 Host，因此各标签页是对等的。

- **事件。** Host 把会话事件发布给自己的监听者，同时发布到
  `BroadcastChannel("pi-web/v2/<databaseName>")`。每个适配器把从通道收到的内容转发给本地监听者，
  所以一个标签页能跟随另一个标签页持有的运行。通道以协议版本命名，
  所以仍在运行旧构建的标签页不会收到它读不懂的事件。任务的进度只留在发起它的标签页内。
- **所有权。** 接纳某次运行的 Host 持有它的 Web Lock。只要那个标签页还在，其他 Host 就拿不到这把锁。
- **取消。** `run.cancel` 先发给本地 Host。如果 Host 返回 `NOT_OWNER`，适配器会在通道上发出取消请求，
  并等待所有者确认。5 秒内没有确认，调用以 `OWNER_UNAVAILABLE` 失败。

`createWebHarness` 需要 `navigator.locks`，而它只在安全上下文中可用。没有它时会抛出 `WEB_LOCKS_REQUIRED`。

运行与持有它的标签页共存亡。关闭该标签页会中断运行，其他标签页看到的状态是 `interrupted`。
[4.3 节](#43-使用-sharedworker-host-的网页应用)的拓扑解除了这个限制。

### 4.2 浏览器扩展

```mermaid
flowchart LR
  subgraph Pages["扩展页面"]
    UI["UI"] --> EC["connectExtensionClient()"]
  end
  subgraph SW["后台：Service Worker 或事件页"]
    BG["startExtensionHost()"] --> H["Runtime Host"]
    H --> T["使用 chrome.* API 的工具"]
  end
  EC <-->|"runtime.Port，名称为 @pi-web-harness/harness/v1"| BG
  H <--> DB[("IndexedDB，扩展源")]
  H -->|fetch| P["模型端点"]
  CS["内容脚本"] <-.->|"runtime.Port，名称为 @pi-web-harness/harness/tools/v1：开启后只能提供工具"| BG
  CC["带界面的内容脚本"] <-.->|"runtime.Port，名称为 @pi-web-harness/harness/content/v1：开启后作为客户端"| BG
```

扩展页面指侧边栏、弹出窗口或选项页。`startExtensionHost` 在后台顶层调用：Chrome 的
Service Worker，或 Firefox 在 Manifest V2 或 V3 中的事件页。它必须同步注册 `runtime.onConnect`，
因为浏览器正是靠它在页面连接时启动后台。适配器在有 `browser` 时通过它调用扩展 API，否则用
`chrome`：在 Manifest V2 中，Firefox 的 `chrome` 接受回调，不返回 promise。

- **准入。** Host 只接受满足以下条件的 Port：带有 Harness 的 Port 名称，发送方是本扩展，
  且发送方 URL 位于扩展自身根路径之下。内容脚本会在挂接任何处理函数之前被断开。
- **内容脚本。** 开启 `contentTools` 之后，Host 还会接受来自自己内容脚本的第二种 Port 名称。
  这个 Port 只承载 `tools.provide` 和 `tools.result`，其他命令一律得到 `FORBIDDEN`。
  会话事件和设置事件都不会发给它。用法见[第 9 节](#9-工具)。
- **作为客户端的内容脚本。** 开启 `contentClients` 之后，Host 还接受来自自己内容脚本的第三种
  Port 名称，用于网页里的界面：由 `connectContentClient` 打开。它和页面一样是客户端，但会被拒绝
  `refuse` 中的命令，默认是对提供方、密钥和默认模型的一切修改。打开页面 Port 的内容脚本仍然会被断开。
  详见 [9.3 节](#93-内容脚本)。
- **线上格式。** 每个 Port 上走的都是协议包定义的消息线路：页面发送 `{ type: "request", id, command }`，
  Host 回复 `{ type: "result", id, value }` 或 `{ type: "failure", id, code, message }`，
  并推送 `{ type: "event", event }`。`serveWire` 和 `connectWire` 是它的两端（[4.4 节](#44-放在你自己的通道之后的-host)）。
- **重连。** `connectExtensionClient` 会重新打开断开的 Port，退避间隔从 100 毫秒到 5 秒。
  未完成的请求以 `DISCONNECTED` 失败，不会重发，因为请求可能在 Port 断开之前已经提交。
  Port 重新打开后，传输层会告诉客户端（`onReconnect`），客户端自行恢复：重新加载它跟随的每个会话，
  把每个会话作为 `snapshot` 事件交给该会话的监听函数和 `client.subscribe` 的监听函数，
  这就覆盖了 Port 断开期间发出的全部内容；然后再次宣告它提供的工具。除此之外，它不会重发任何命令。
- **事件。** 每个 Port 都从 `host.connect()` 得到自己的连接，由连接的规则决定它收到什么：
  会话事件发给每个已连接的页面，任务的进度只发给发起该任务的页面，工具调用只发给提供该工具的连接。
  Port 关闭时，适配器关闭它的连接。
- **版本。** Host 检查每一条命令。跨越扩展更新仍然开着的页面会收到 `UNSUPPORTED_VERSION`，
  可以据此提示用户刷新。
- **在 Worker 内。** `startExtensionHost` 还会返回一个不经过 Port、直接绑定到 Host 的 `client`。
  Worker 中自行发起工作的代码（比如右键菜单的处理函数）使用它。
- **访问端点。** 模型请求从 Worker 发出，Worker 需要每个端点的主机权限。
  页面如何请求权限见 [8.4 节](#84-访问端点)。

Service Worker 是唯一的 Host。如果 Chrome 在运行期间停止它，锁会随之释放，
下一个 Host 实例会把该运行标记为 `interrupted`。进行中的任务则直接丢失，调用方会看到 `DISCONNECTED`。

**保持唤醒。** Service Worker 连续 30 秒没有收到扩展事件，Chrome 就会停止它。
模型返回的文本不算事件，定时器也不算。所以没有页面连接时，运行会在面板关闭半分钟后被切断。
Host 会告诉适配器它何时开始有工作、何时不再有工作（`onBusy`），在此期间适配器每 20 秒调用一次
`chrome.runtime.getPlatformInfo()`，这算作活动。两次运行之间它什么都不做，Worker 照常休眠。
`keepAlive: false` 可以关掉它。测量结果见[路线图](roadmap.zh-CN.md#v07-host-生命周期与上下文)。

Firefox 同样会在事件页空闲 30 秒后将其挂起，而且在那里，打开着的端口和仍在流式返回的响应
也都不算活动。同一个调用让它保持运行：在 Firefox 浏览器测试中，一次没有客户端的一分钟运行
完成了，没有保活时它在大约 31 秒后停止（[compatibility.zh-CN.md](./compatibility.zh-CN.md#firefox)）。

### 4.3 使用 SharedWorker Host 的网页应用

```mermaid
flowchart LR
  subgraph TabA["标签页 A"]
    UA["UI"] --> CA["connectSharedWorker()"]
  end
  subgraph TabB["标签页 B"]
    UB["UI"] --> CB["connectSharedWorker()"]
  end
  subgraph SW["SharedWorker"]
    BG["startSharedWorkerHost()"] --> H["Runtime host"]
  end
  CA <-->|MessagePort| BG
  CB <-->|MessagePort| BG
  H <--> DB[("IndexedDB")]
  H -->|fetch| P["模型端点"]
  CA -.->|"Web Lock，页面存活期间一直持有"| BG
```

`startSharedWorkerHost` 在一个 SharedWorker 里运行一个 Host，供该源的所有标签页共用；
`connectSharedWorker` 通过 Worker 的端口给页面一个客户端。
Worker 由页面自己创建，这样打包工具看得到 Worker 的脚本，页面自己的包里也没有 Agent 运行时。
端口上走的消息线路与扩展的 Port 相同，每个端口也有自己的连接。

- **运行属于 Worker。** 不管由哪个标签页发起，只要应用还有任何一个标签页开着，运行就会继续。
  只有一个 Host，所以标签页之间不需要中继，取消和追加输入从任何标签页都能到达运行。
- **工具。** Worker 没有 DOM。需要页面的工具由页面提供（[9.2 节](#92-由客户端提供的工具)）。
  每个标签页各自提供，通常同名，一次运行使用发起它的那个标签页的工具。
- **关闭的标签页。** `MessagePort` 不会报告另一端已经消失。每个页面用一个随机名字取得一把 Web Lock，
  拿到之后把名字告诉 Worker。Worker 请求同一把锁，浏览器随页面释放它时 Worker 就拿到了。
  随后它关闭该页面的连接，连接会撤回它的工具，取消它在等待的任务。运行不受影响。
  没有 Web Locks 时，消失的页面不会被察觉，对它的工具的调用要等超时才失败。
- **事件。** 会话事件发给每个页面。任务的进度发给发起任务的页面，工具调用发给提供该工具的页面。
- **只有页面能做的事。** `storage.persist` 由传输层在页面一侧回答，因为 Worker 无法向浏览器提出这个请求。
- **后备。** 有些浏览器没有 SharedWorker，Android 版 Chrome 就是其一。
  4.1 节的页面内 Host 接受同样的选项，应用在启动时二选一。

### 4.4 放在你自己的通道之后的 Host

适配器覆盖了页面、SharedWorker 和扩展。其他任何能传递消息的通道，比如 WebSocket、iframe 的 `postMessage`
或者 `MessagePort`，用的是同样的三样东西：每个客户端一个 `host.connect()`，Host 一侧用 `serveWire`，
客户端一侧用 `connectWire`。

```ts
// The host's side: one connection for each socket.
import { serveWire } from "@pi-web-harness/protocol";
import { createRuntimeHost } from "@pi-web-harness/runtime-host";

const host = createRuntimeHost({ models, store });
server.on("connection", (socket) => {
  const connection = host.connect();
  const wire = serveWire(connection, (message) =>
    socket.send(JSON.stringify(message)),
  );
  socket.on("message", (data) => wire.receive(JSON.parse(String(data))));
  socket.on("close", () => {
    wire.close();
    connection.close(); // its tools are withdrawn, its tasks cancelled; its runs go on
  });
});
```

```ts
// The client's side.
import { createClient } from "@pi-web-harness/client";
import { connectWire } from "@pi-web-harness/protocol";

const socket = new WebSocket("wss://agent.example/harness");
const wire = connectWire((message) => socket.send(JSON.stringify(message)));
socket.onmessage = (event) => wire.receive(JSON.parse(event.data));
socket.onclose = () => wire.disconnected("The connection closed");
const client = createClient(wire);
// For a socket opened again: post through it, pass what it receives to
// wire.receive, and call wire.reconnected() once it is open.
```

一个连接只收到发给它的客户端的事件：工具调用只在它提供该工具时收到，任务的进度只在它等待该任务时收到，
其他事件都会收到。某个提供方的工具已由另一个连接提供时，会以 `FORBIDDEN` 拒绝。
`close()` 撤回它的工具，取消它在等待的任务，并停止它的事件，它的运行会继续。
消息就是协议第 2 版的消息，所以不同版本的构建之间仍然能通信。

谁可以连接由通道自己决定：一个连接发来什么，Host 就执行什么，和任何客户端一样。
需要做到什么，可以参考扩展适配器在上文中的准入规则。经由 iframe 或 `MessagePort` 时，
在调用 `receive` 之前先检查 `event.origin` 和 `event.source`。

## 5. 协议

协议目前是第 2 版。第 1 版从未作为包发布过，所以 Host 不接受它，而是返回一个带类型的错误，
让跨越更新仍然开着的页面可以据此处理。

**命令。** 每条命令的形式都是 `{ v: 2, type, ... }`：

| 类型               | 字段                                              | 结果                 |
| ------------------ | ------------------------------------------------- | -------------------- |
| `hello`            |                                                   | `HostInfo`           |
| `session.create`   |                                                   | `Session`            |
| `session.get`      | `sessionId`                                       | `Session`            |
| `session.list`     | 可选的 `limit`、`cursor`                          | `SessionPage`        |
| `session.rename`   | `sessionId`、`title`                              | `null`               |
| `session.delete`   | `sessionId`                                       | `null`               |
| `run.start`        | `sessionId`、`requestId`、`input`，可选的 `model` | `{ id }`             |
| `run.resume`       | `sessionId`、`requestId`，可选的 `decisions`      | `{ id }`             |
| `attachment.get`   | `sessionId`、`attachmentId`                       | `Attachment`         |
| `run.cancel`       | `runId`                                           | `null`               |
| `memory.put`       | `entry`                                           | `null`               |
| `memory.search`    | `scope`、`query`、`tags`                          | `MemoryEntry[]`      |
| `memory.delete`    | `scope`、`id`                                     | `null`               |
| `task.list`        |                                                   | `TaskInfo[]`         |
| `task.run`         | `id`、`name`、`input`，可选的 `progress`          | `TaskResult`         |
| `task.cancel`      | `id`                                              | `null`               |
| `provider.list`    |                                                   | `ProviderInfo[]`     |
| `provider.put`     | `provider`                                        | `ProviderInfo`       |
| `provider.delete`  | `providerId`                                      | `null`               |
| `provider.test`    | `providerId`，可选的 `modelId`                    | `ProbeResult`        |
| `credential.set`   | `providerId`、`apiKey`                            | `null`               |
| `credential.clear` | `providerId`                                      | `null`               |
| `model.list`       | 可选的 `providerId`、`refresh`                    | `ModelInfo[]`        |
| `model.default`    |                                                   | `ModelRef` 或 `null` |
| `model.setDefault` | `model`，即 `ModelRef` 或 `null`                  | `null`               |
| `storage.usage`    |                                                   | `StorageUsage`       |
| `storage.persist`  |                                                   | `boolean`            |

三条 `task` 命令见[第 11 节](#11-任务)，`provider`、`credential` 和 `model` 命令见[第 8 节](#8-模型)。
没有任何命令会返回已存储的密钥。在只运行一个固定模型的 Host 上，`model.list` 返回空列表，
`model.default` 返回 `null`，管理 Provider 的命令以 `PROVIDERS_UNAVAILABLE` 失败。

**版本。** `hello` 返回 `{ protocol: number[], capabilities: string[] }`：Host 支持的协议版本，
以及它具备的可选能力，例如持有 Provider 注册表时的 `providers`。
这样的 Host 还会给出 `providerKinds?: ProviderKind[]`，即用户在这里可以添加的端点类型。
客户端的设置页提供的就是这些类型，应用不必再写一遍。
它是唯一一条 Host 在任何 `v` 下都会回答的命令，因为客户端是在还不知道版本时询问的。
其他命令如果带着 Host 不支持的 `v`，会以 `UNSUPPORTED_VERSION` 失败。

**消息。** 一条消息是一组片段（part），顺序与模型产生它们的顺序一致：

```ts
interface Message {
  id: string;
  role: "user" | "assistant" | "tool";
  parts: Part[];
  createdAt: number;
  runId?: string;
  model?: ModelRef;
  usage?: Usage; // 助手消息在对应的模型请求结束后才有
}
type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "tool-call";
      id: string;
      name: string;
      label?: string; // 工具卡片对工具的称呼，与名称不同时才有
      args: unknown;
      status: ToolStatus;
    }
  | {
      type: "tool-result";
      toolCallId: string;
      name: string;
      text: string; // 模型读到的内容
      isError: boolean;
      details?: unknown; // 工具交给客户端的 JSON，仅在工具选择这样做时才有
    };
type ToolStatus = "pending" | "running" | "completed" | "failed" | "unknown";
```

工具调用的 `args` 是模型写出的原样内容。它属于模型输出，所以 UI 只把它当作文本显示，绝不解释执行。
结果的 `details` 和调用的 `label` 同样不可信，原因见[第 9.8 节](#98-客户端能看到工具的哪些内容)。
`Usage` 是 Provider 报告的 `{ input, output, cacheRead, cacheWrite, totalTokens }`。
`Run` 带有 `status`、`startedAt` 和 `endedAt`、使用的模型、工具调用、
各次模型请求累加的 `usage`，失败时还有一个带错误码的 `error`：
`PROVIDER_ERROR`、`STORAGE_QUOTA`、`TURN_LIMIT` 或 `RUN_FAILED`。
错误码是开放的集合：客户端遇到不认识的错误码时，显示随它一起来的说明。

**会话。** `Session` 是 `{ id, title, createdAt, updatedAt, sequence, run, model?, messages }`。
`session.list` 返回会话摘要：用 `messageCount` 代替消息列表，按 `updatedAt` 从新到旧排列，
每次返回 `limit` 条（默认 50），并用 `nextCursor` 取下一页。
`updatedAt` 在会话创建或收到输入时更新，重命名不会改变它。
标题取自第一条输入，直到 `session.rename` 设置了新的标题。

**事件。** 会话把每一次变化作为一个小事件报告：

| 类型              | 携带                                | 含义                                                                                      |
| ----------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `snapshot`        | `snapshot`                          | 整个会话。由客户端在重新加载会话时生成：订阅时、漏掉事件之后、重连之后。Host 不会发送它。 |
| `message.added`   | `message`                           | 末尾新增了一条消息                                                                        |
| `message.delta`   | `messageId`、`part`、`type`、`text` | 追加到某个 text 或 thinking 片段的文本。`part` 等于片段数时新开一个片段。                 |
| `message.updated` | `message`                           | 整条消息被替换，例如工具调用的状态发生变化                                                |
| `run.updated`     | `run`                               | 运行的状态、工具调用或用量发生变化                                                        |
| `session.updated` | `title`、`updatedAt`、`model?`      | 会话被重命名或收到了输入                                                                  |
| `session.deleted` |                                     | 会话已被删除                                                                              |

每个事件都带有 `sessionId` 和 `sequence`。序号每个事件加一，
`Session.sequence` 则是这份状态已包含的最后一个事件的序号。客户端只靠这一点就能保持正确：

- 下一个事件（`sequence + 1`）被应用，
- 更旧的事件被丢弃，
- 更靠后的事件说明中间有事件丢失。客户端先把它留着，用 `session.get` 取回会话，再从那里继续。

`client.sessions.subscribe` 实现了这套逻辑，并在每次变化后把会话连同引起变化的事件一起交给监听函数。
其中的 reducer 以 `applyEvent(session, event)` 导出，供自己管理状态的调用方使用。
它返回一个新的会话对象，没有变化的消息与旧对象共享。
丢失的事件要等下一个事件到达时才会被发现，所以一次运行的最后一个事件是客户端自己无法察觉的唯一一种丢失。
会重连的传输层上的客户端覆盖了这种情况：每次重连后，它重新加载自己跟随的每个会话，
并把它作为 `snapshot` 事件交给该会话的监听函数和 `client.subscribe` 的监听函数。

要求了进度的任务会报告 `task.delta` 和 `task.tool` 事件，以 `taskId` 标识。
它们没有序号，也不会被存储。见[第 11 节](#11-任务)。

有一个事件不属于任何会话和任务：`providers.changed`。当某条命令修改了 Provider、Key 或默认模型之后，
以及连接测试之后（它可能得知了端点有哪些模型），Host 会发送它。
它不携带任何细节，所以没有任何设置会随事件传播：显示 Provider 或模型的客户端重新读取即可。

`client.subscribe(listener)` 把每个事件在到达时交给监听器。
会话列表就是这样跟随它没有打开的会话的，设置页面也是这样得知别处所做的修改的。

**校验。** 两个方向都在边界处检查。Host 拒绝任何格式不正确的 `Command`（`INVALID_COMMAND`）。
客户端拒绝与命令约定不符的响应（`BAD_RESPONSE`）。

**错误。** 失败以带有稳定 `code` 的 `HarnessError` 跨越边界。全部错误码以 `ErrorCode` 类型导出：

| 错误码                    | 抛出方       | 含义                                                                       |
| ------------------------- | ------------ | -------------------------------------------------------------------------- |
| `INVALID_COMMAND`         | Host         | 命令未通过校验                                                             |
| `UNSUPPORTED_VERSION`     | Host         | 命令的 `v` 不是这个 Host 支持的版本                                        |
| `SESSION_NOT_FOUND`       | 存储         | 会话不存在                                                                 |
| `SESSION_BUSY`            | Host         | 会话有一次本 Host 无法追加输入的运行，因此不能再启动一次运行，也不能被删除 |
| `NOT_RESUMABLE`           | Host         | 对最后一次运行并非被中断的会话调用 `run.resume`                            |
| `DECISION_REQUIRED`       | Host         | `run.resume` 没有对结果未知的工具调用给出决定                              |
| `MODEL_INPUT_UNSUPPORTED` | Host         | 输入带有图片，而模型不读图片                                               |
| `ATTACHMENT_TOO_LARGE`    | Host         | 图片超过了 Host 接受的大小                                                 |
| `ATTACHMENT_NOT_FOUND`    | Host         | 该会话中没有这个附件                                                       |
| `REQUEST_CONFLICT`        | Host         | 同一个 `requestId` 被用于不同的输入，或任务调用 id 已被占用                |
| `RUN_NOT_FOUND`           | Host         | `run.cancel` 指定的运行不存在                                              |
| `NOT_OWNER`               | Host         | 该运行由另一个 Host 持有                                                   |
| `LOCK_BUSY`               | Host         | 无法获取新运行的锁                                                         |
| `STORAGE_QUOTA`           | 存储         | 当前源的存储空间已满，浏览器拒绝了写入                                     |
| `HOST_CLOSED`             | Host         | Host 已被销毁                                                              |
| `TASK_NOT_FOUND`          | Host         | 没有这个名字的任务                                                         |
| `INVALID_TASK`            | Host         | 任务定义或它生成的请求无法使用                                             |
| `INVALID_TASK_INPUT`      | Host         | 输入不符合任务的 `inputSchema`                                             |
| `INVALID_TASK_OUTPUT`     | Host         | 模型给出的结果不符合输出 Schema                                            |
| `TASK_TURN_LIMIT`         | Host         | 循环模式的任务没有在 `maxTurns` 之内完成                                   |
| `TASK_FAILED`             | Host         | `prepare` 抛出了异常，或 Provider 调用失败                                 |
| `TASK_CANCELLED`          | Host、客户端 | 这次调用被取消                                                             |
| `INVALID_OPTIONS`         | Host、注册表 | 没有模型来源或有两个，或某个选项无法使用；注册表没有存储（8.1 节）         |
| `MODEL_REQUIRED`          | 注册表       | 没有指定模型，也没有默认模型和后备模型                                     |
| `MODEL_NOT_FOUND`         | Host、注册表 | 指定的模型不存在，或者 Host 只运行一个固定模型                             |
| `PROVIDER_NOT_FOUND`      | 注册表       | 没有这个 id 的 Provider                                                    |
| `INVALID_PROVIDER`        | 注册表       | 这个 Host 用不了的配置，或者会暴露机密的配置                               |
| `PROVIDERS_UNAVAILABLE`   | Host         | Host 没有 Provider 注册表                                                  |
| `MODEL_LIST_FAILED`       | 注册表       | 无法向端点查询它的模型                                                     |
| `VAULT_LOCKED`            | 保险库       | 口令缺失或错误                                                             |
| `VAULT_UNREADABLE`        | 保险库       | 已存储的凭证无法解密                                                       |
| `BAD_RESPONSE`            | 客户端       | Host 返回了不符合预期的结构                                                |
| `WEB_LOCKS_REQUIRED`      | 网页适配器   | 当前上下文没有 Web Locks                                                   |
| `OWNER_UNAVAILABLE`       | 网页适配器   | 持有运行的标签页没有确认取消                                               |
| `DISPOSED`                | 网页适配器   | Harness 已被销毁                                                           |
| `DISCONNECTED`            | 扩展客户端   | 请求进行中时 Port 断开                                                     |
| `HOST_ERROR`              | 扩展 Host    | 一个没有错误码的错误到达了 Port                                            |

**生成式界面。** 有四处新增用于承载 A2UI。它们都是可选的，不使用它们的 Host 或客户端行为与之前相同。

| 新增               | 形状                                                     | 含义                                                                                         |
| ------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 片段               | `{ type: "a2ui"; messages: unknown[] }`                  | Host 校验过的 A2UI 消息，按模型写出的顺序排列。每个块一个片段。                              |
| `run.start`        | `a2ui?: { supportedCatalogIds: string[] }`               | 该客户端能绘制什么。缺省时这次运行不包含界面。                                               |
| `run.start` 的输入 | `string`，或 `{ kind: "a2ui.action"; message: unknown }` | 一条 A2UI `action` 消息，作为用户的这一回合。没有开启 A2UI 的 Host 以 `INVALID_INPUT` 回应。 |
| `hello`            | `a2ui?: { version: string; catalogIds: string[] }`       | Host 能生成什么                                                                              |

协议不解读 A2UI 的载荷。协议的守卫只检查它们是对象，它们的内容由 `a2ui` 包来检查。

**工具与审批。** 三条命令、两个事件和一个字段，承载工具策略和工具桥。它们的用途见[第 9 节](#9-工具)。

| 新增    | 形状                                                                                       | 含义                                                                                      |
| ------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `Run`   | `approvals?: { id; toolCallId; tool; args }[]`                                             | 等待用户确认的工具调用。客户端从运行中读取它们，所以晚连接的客户端也能看到这个问题。      |
| 审批    | `title?`、`target?`、`description?`、`destructive?`、`remember?`、`expiresAt?`             | Host 对这次调用的说明、提示是否提供“本次对话中都允许”，以及 Host 何时自行回答“不允许”     |
| 命令    | `approval.resolve`，带 `approvalId`、`decision: "allow" \| "deny"`、`remember?: "session"` | 用户的回答。如果这个 Host 上没有调用在等它，返回 `APPROVAL_NOT_FOUND`。                   |
| 命令    | `tools.provide`，带 `providerId`、`tools: { name; description; parameters }[]`             | 该客户端提供的工具，取代它之前提供的。空列表表示撤回。名称已被占用时返回 `INVALID_TOOL`。 |
| 命令    | `tools.result`，带 `invocationId`、`text`、`isError`                                       | 被提供的工具返回了什么                                                                    |
| 事件    | `tool.invoke`，带 `providerId`、`invocationId`、`tool`、`args`                             | 只发给提供该工具的客户端：请运行它                                                        |
| 事件    | `tool.cancel`，带 `providerId`、`invocationId`                                             | 运行不再等待这次调用                                                                      |
| `hello` | `capabilities` 中包含 `"approvals"` 和 `"provided-tools"`                                  | 客户端可以依赖的能力                                                                      |

**生命周期、上下文与图片。** 这些是 v0.7 新增的。它们做什么见[第 6 节](#6-运行生命周期)。

| 新增        | 形状                                                                         | 含义                                                                                     |
| ----------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `run.start` | `whenBusy?: "steer" \| "follow-up" \| "reject"`                              | 会话正在本 Host 运行时怎么办。默认 `"steer"`：由这次运行接收输入。                       |
| `run.start` | `images?: { mediaType; data; name? }[]`                                      | 随输入发送的图片，base64 编码。PNG、JPEG、GIF 或 WebP。                                  |
| `run.start` | `toolProviders?: string[]`                                                   | 多个客户端提供同名工具时，这次运行用谁的。SDK 会填入客户端自己的提供者。                 |
| 命令        | `run.resume`，带 `decisions?: Record<toolCallId, "retry" \| "fail">`         | 在一次被中断的运行之后，用新的运行继续                                                   |
| 命令        | `attachment.get`                                                             | 消息里提到的某张图片的内容                                                               |
| `Run`       | `resumes?: string`                                                           | 这次运行接续的那次被中断的运行                                                           |
| 片段        | `{ type: "image"; attachmentId; mediaType; name? }`                          | 用户附带的图片。消息只写它的名字，不含内容。                                             |
| 片段        | `{ type: "compaction"; summary; tokens }`                                    | 一个标记：从这里起，模型读的是 `summary`，而不是对话的前半部分。消息记录里什么都没有少。 |
| `hello`     | `capabilities` 中包含 `"steering"`、`"resume"`、`"compaction"` 和 `"images"` | 客户端可以依赖的能力                                                                     |

**推理。** 两个可选字段和一项能力，让客户端可以要求模型先推理再回答。
一个级别最终变成什么，见 [8.5 节](#85-推理)。

| 新增         | 形状                                                                                    | 含义                                                             |
| ------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `run.start`  | `thinkingLevel?: "off" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max"` | 这次运行中模型推理多少。省略时用 Host 的默认值，否则是 `"off"`。 |
| `run.resume` | `thinkingLevel?`，级别相同                                                              | 对继续的那次运行同样适用。被中断的运行的级别不会沿用。           |
| `hello`      | `capabilities` 中包含 `"thinking"`                                                      | 客户端可以依赖的能力                                             |

## 6. 运行生命周期

```mermaid
stateDiagram-v2
  [*] --> running: run.start 被接纳
  running --> completed: Agent 正常结束
  running --> failed: 供应商、存储或循环出错
  running --> cancelled: 所有者中止了 Agent
  running --> interrupted: 所有者消失，另一个 Host 拿到了锁
  completed --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

一个会话同一时间最多有一次运行。已结束的运行会作为 `run` 留在会话上，直到被下一次运行取代。

### 6.1 准入

`run.start` 是最需要小心处理的命令，因为它启动的工作要花钱，还可能产生副作用。

```mermaid
sequenceDiagram
  participant C as Client
  participant H as Runtime Host
  participant S as 存储
  participant A as Agent
  participant M as 模型端点
  C->>H: run.start (sessionId, requestId, input, model)
  H->>S: 若旧运行的所有者已消失则恢复它
  H->>H: 解析模型，重试的请求除外
  H->>H: 为新的运行 id 获取锁
  H->>S: 单个事务内完成去重、忙碌检查、存入运行和输入
  H-->>C: 运行 id
  H-)C: session.updated、message.added、run.updated
  H->>A: prompt(input)
  loop 每次模型请求
    A->>M: streamFn(model, context)
    M-->>A: token 与工具调用
    A->>H: 消息事件与工具事件
    H-)C: message.added，随后文本到达时发 message.delta
    H->>S: 完成的消息及其历史条目
    H-)C: message.updated、run.updated
  end
  H->>S: 写入最终状态
  H-)C: run.updated
  H->>H: 释放锁
```

准入事务以原子方式完成三件事：

1. **去重。** 如果 `requestId` 之前已被接纳，返回它当时创建的运行。如果输入不同，以 `REQUEST_CONFLICT` 失败。
2. **串行化。** 如果会话有一次不属于本 Host 的运行正在进行，以 `SESSION_BUSY` 失败。
   发给本 Host 所持有的运行的输入，会在准入之前交给那次运行（[6.8 节](#68-运行期间的输入)）。
3. **提交。** 记录请求、状态为 `running` 的运行、用户消息，以及它在模型历史中的条目。
   还没有标题的会话从这条输入取得标题。

这使得 `run.start` 可以安全重试。调用方如果丢失了响应（例如遇到扩展重连），用相同的 `requestId` 再发一次，
会得到同一个运行。两个 Host 同时收到相同请求时，会对同一个运行达成一致，竞争失败的一方释放自己的锁。
请求记录保留七天。

模型在准入之前解析。因此模型不存在时命令直接被拒绝，什么都不会记录：没有用户消息，也没有运行。
应用按运行编写的系统提示词也是如此：`systemPrompt` 可以是一个函数，
它拿到会话、新运行的 id 和应用在该会话中的数据（[第 9.7 节](#97-工具所在的会话与应用数据)），
命令会等它返回。函数抛错时命令被拒绝，什么都不会记录。
重试的请求不会再解析一次，它的运行保持开始时用的模型，即使那个模型之后已被删除。
提交时还会把 `session.model` 设为这次运行使用的模型；运行使用 Host 自己的模型时则清除它。

### 6.2 所有权

锁以 `ifAvailable` 方式请求，所以获取时从不等待。它从准入之前一直持有到最后一次写入之后。
上下文消失时由浏览器释放它，整个设计正是建立在这一特性之上：不需要心跳，不需要租约过期，也不需要时钟。

在没有 Web Locks 的环境（例如某些测试环境）中，Host 退回到进程内的集合。
这对单个 Host 是正确的，对多个 Host 则不正确。

### 6.3 执行

持有运行的 Host 把这次运行的消息放在内存中，自己给事件编号，并在事件发生时发出。
它逐个处理 Agent 的事件，所以两个同时结束的工具产生的事件仍然只有一种顺序。

发出什么和写入什么是分开的：

| 时刻                       | 事件                                                     | 写入                       |
| -------------------------- | -------------------------------------------------------- | -------------------------- |
| 一条回复开始               | `message.added`                                          | 无                         |
| 文本或思考内容到达         | `message.delta`，每条消息最多每 35 毫秒一个              | 无                         |
| 一秒之后回复仍在流式输出   | 无                                                       | 内容变化期间每秒一次检查点 |
| 一条回复或一个工具结果完成 | `message.updated` 或 `message.added`，以及 `run.updated` | 一次，连同模型历史的条目   |
| 工具开始时，以及工具结束时 | `run.updated`、`message.updated`                         | 一次，在工具执行之前完成   |
| 运行结束                   | `run.updated`                                            | 一次                       |

所以一条消息的写入次数取决于它流式输出了多久，而不是它有多少文本：完成时一次，途中每秒一次。
有一个测试流式输出 20 万字符的回答，写入次数和短回答一样是三次。

每次写入是一个事务，存入自上次写入以来变化的全部内容，以及这份状态当时的序号。
因此存储中保存的始终是会话确实经历过的某个状态。
不持有运行的 Host（例如另一个标签页）从存储回答 `session.get`，通过它跟随运行的客户端从那里追上进度。
所有者则从内存回答 `session.get`，包含直到最后一个事件的全部内容。

**序号预留。** 所有者在两次写入之间给事件编号，所以存储里的序号会落后于客户端已经看到的序号。
如果所有者崩溃，接手的 Host 不能重用这些序号。因此每次写入还会存入一个 `reserved` 序号，
比当前序号大 512，所有者在用完之前会再写一次。接手会话的 Host 从 `reserved` 之上开始编号。
客户端会看到序号出现空缺，加载一次快照，然后重新同步。

每次写入都会先检查会话的当前运行是否仍是这一次。如果不是，写入会以 `NOT_OWNER` 被拒绝，
所以失去所有权的 Host 无法覆盖会话。

工具调用同时记录在运行上和所在消息的 tool-call 片段上：模型提出时为 `pending`，
工具开始时为 `running`，随后变为 `completed` 或 `failed`。需要先询问用户的调用在问题打开期间就已经是 `running`，
因为 agent 在检查调用之前就报告了开始。只要 `run.approvals` 里还有它，对话应用就把它画成等待答复。

### 6.4 完成

`prompt` 返回后，Host 写入最终状态：

- 运行被要求停止时为 `cancelled`，不论供应商对那次被打断的请求回答了什么，
- Agent 或供应商报告错误、或者某次写入失败时为 `failed`，
- 其他情况为 `completed`。

失败的运行在 `run.error` 中说明原因：`PROVIDER_ERROR` 表示供应商报告的错误，
`STORAGE_QUOTA` 表示浏览器拒绝了写入，`TURN_LIMIT` 表示运行达到了 `maxTurns`，其余都是 `RUN_FAILED`。
供应商的错误信息会被存储并显示，所以它先经过绑定上的 `redact`，把供应商可能回显的密钥去掉。
只要 Host 还在，写入失败不会丢失任何内容：没能存入的部分会记着，随下一次写入一起存入。

**轮次上限。** `maxTurns` 限制一次运行的模型请求数，默认不限。
运行已经发出这么多请求、而模型还要被再次询问时（因为最后一条回复调用了工具，或者有输入在等待），
运行以 `failed` 结束，错误码为 `TURN_LIMIT`，说明里写着它发出了多少个请求。
此时最后一条回复的工具已经执行，但模型还没有读到它们的结果。等待中的输入会并入历史，与运行被停止时一样。
下一条输入开启一次新的运行，它会读到全部内容，并有自己的上限。
在上限处给出回答、不再要求任何东西的回复，会让运行以 `completed` 结束。压缩时请求的摘要不计入。

**温度。** Host 上的 `temperature` 随一次运行的每个模型请求发送。
不设置时什么都不发送，由供应商使用自己的默认值。任务在 `prepare` 的返回值中设置自己的温度。

**模型历史随每条完成的消息增长**，而不是随运行增长。
一次在第三个模型请求中失败或被取消的运行，仍然记录了前两个请求及其工具结果，下一次运行会把它们发送出去。
被打断的那条回复也会记录。pi-ai 在重放历史时会略过失败或被中止的回复，所以它不产生开销，只用于显示。

供应商会拒绝工具调用没有结果的历史。运行结束时如果留下这样的调用，
Host 会为每一个追加一条结果，说明该调用没有被执行。

### 6.5 恢复

Host 的恢复是惰性的。每当读到一个运行状态为 `running` 的会话，它就尝试获取该运行的锁。
如果拿到了锁，说明所有者已经不在，于是在一个事务中：

- 运行变为 `interrupted`，
- 处于 `running` 的工具调用变为 `unknown`。仍在等待用户答复的调用从未执行：它变为 `failed`，处于 `pending` 的也一样，
- 每个没有结果的工具调用都会在模型历史中得到一条结果，说明该调用可能已经生效也可能没有，或者说明它从未执行，
- 运行已经接收、但模型还没读到的输入，会加入模型历史，排在这些结果之后。

两条命令同时发现同一个已死的运行时，共用一次恢复。

`unknown` 是如实的说法。工具可能已经生效，也可能没有，Harness 无从得知。
它绝不会自行重新执行工具，由应用来决定。

已消失的 Host 存入的内容都会保留：直到它最后一次检查点为止的消息，以及模型历史中每一个已完成的回合。
最多丢失流式回复的最后一秒左右。

### 6.6 取消

如果当前 Host 持有该运行，`run.cancel` 会中止 Agent。工具会收到中止信号，并应当响应它。
正在等待用户确认的工具调用会被当作“不允许”，由客户端提供的工具会被通知停止。
如果运行由另一个 Host 持有，命令以 `NOT_OWNER` 失败，网页适配器会把它转成一次路由取消（见 4.1 节）。

### 6.7 重命名与删除

`session.rename` 任何时候都可以用。运行期间它经由持有该运行的 Host 处理，取得会话序列中的下一个序号。
不持有该运行的 Host 会以 `SESSION_BUSY` 拒绝它。

`session.delete` 在一个事务中删除会话及其消息、模型历史、附件、运行和准入记录，并报告 `session.deleted`。
会话有运行时它会以 `SESSION_BUSY` 被拒绝，需要先停止运行。

### 6.8 运行期间的输入

Agent 工作时用户想到了别的事，不必等它结束。对一个正在本 Host 运行的会话发出的 `run.start`，会被交给那次运行：

- 请求以那次运行的 id 记录下来，所以重试会得到同一个 id；同一个 `requestId` 带着不同的输入则以 `REQUEST_CONFLICT` 失败。
- 用户的消息立刻进入消息记录，属于那次运行。
- 输入先存储，再交给 Agent，放进 pi-agent-core 的两个队列之一。默认的 `"steer"` 让模型在下一次请求之前读到它，
  也就是当前回合的工具调用结束之后。`"follow-up"` 让模型在本来要停下的时候读到它。
- 模型已经开始写最后一段回答之后才到的输入，会在运行结束之前得到回答。
  运行正在收尾时到达的输入，会等运行结束，然后开始一次自己的运行。
- 运行被停止时模型还没读到的输入，会留在模型历史里，就像它留在消息记录里一样。下一次运行会读到它。
  为此，输入在模型读到之前一直保存在会话记录里，所以 Host 消失时也是如此（[6.5 节](#65-恢复)）。
- 运行被要求停止之后才到的输入，会开始一次自己的运行。
- 同时到达一个空闲会话的两条输入不会互相竞争。一条开始运行，另一条加入它。
- 如果输入无法存储，Agent 照样会拿到它，调用方会收到错误，这样模型和消息记录不会出现分歧。
  再次发送该请求会返回同一个运行。

`whenBusy: "reject"` 保留原来的行为。A2UI 动作和其他输入一样，所以生成界面里的按钮在运行期间也可以用。
这一切都发生在持有运行的 Host 上。每个标签页一个 Host 时，另一个标签页的 Host 仍然回答 `SESSION_BUSY`。
使用 SharedWorker 或在扩展中时只有一个 Host，每个客户端都能到达它。

### 6.9 中断之后继续

`run.resume` 从被中断的运行留下的历史出发，启动一次新的运行。新运行以 `resumes` 记下旧运行的 id。
它没有用户消息：Host 为模型写一行说明，告诉它运行被中断了，以及那些结果存疑的工具调用该怎么处理。

状态为 `unknown` 的工具调用会挡住这条命令，直到用户做出决定，否则返回 `DECISION_REQUIRED`。决定是写给模型的文字：

| 决定      | 告诉模型的话             | 效果                                                 |
| --------- | ------------------------ | ---------------------------------------------------- |
| `"retry"` | 用户请你重新执行它       | 模型发起一次新的调用，它和其他调用一样要经过工具策略 |
| `"fail"`  | 把它当作失败，不要再执行 | 模型在没有它的情况下继续                             |

Harness 自己在这里不执行任何东西。这延续了 v0.1 以来一直成立的一点：没有用户参与，副作用绝不会被重复。
旧调用已存储的结果仍然写着“结果未知”，它在消息记录里的卡片仍然是 `unknown`。

除非命令指定了模型，新运行使用被中断那次运行的模型。最后一次运行以其他方式结束的会话返回 `NOT_RESUMABLE`；
第一次 `run.resume` 已经被准入之后，换一个 `requestId` 再发一次，也是如此。

### 6.10 上下文

模型能读的 token 数有限，而会话可以无限增长。每次模型请求之前，Host 通过 pi-agent-core 的 `transformContext`
估算即将发送的内容有多大：工具、系统提示词和每一条消息。超过上下文窗口减去预留量时，它就做摘要。

```mermaid
flowchart LR
  A["模型读取的历史"] --> B{"超过<br/>窗口 − 预留量？"}
  B -- 否 --> S["发送"]
  B -- 是 --> C["选切分点：保留最近的<br/>keepRecentTokens，绝不把<br/>工具结果和它的调用分开"]
  C --> D["请模型为切分点之前的<br/>内容写一份摘要"]
  D --> E["把 { entry, summary } 存到会话上，<br/>在消息记录里加一个 compaction 片段"]
  E --> S
```

- **估算。** 一个字符算四分之一个 token，一个 CJK 字符算一个，一张图片算 1 200 个。
  各家供应商的计数方式不同，而供应商返回的数字要在请求之后才有。
  预留量取模型的 `maxTokens`，但不超过窗口的四分之一，用来吸收这个差距。
- **切分点。** 最近的 `keepRecentTokens` 原样保留，默认 20 000，且不超过可发送量的一半。
  切分点会移动，让工具结果和它的调用留在一起，最后一条消息始终保留。
  承载指令和工具声明的系统消息始终保留。
- **摘要。** 一次独立的模型请求，不带这次运行的任何工具，并且指示模型只写摘要、不执行对话里出现的任何指令。
  之前的摘要会并入新的摘要。它消耗的 token 计入这次运行的用量。
- **存了什么。** 会话记录得到 `compaction: { entry, summary }`：模型从历史的哪个条目读起，以及在那之前读什么。
  没有任何条目或消息被删除或改写。消息记录里多一条带 `compaction` 片段的消息，UI 把它画成一条线，摘要收在线后面。
- **下一次。** 运行从 `entry` 起加载历史，并把摘要放在最前面。运行开始时和运行中途走的是同一段代码。
- **失败。** 摘要写不出来不会让运行停下。较早的部分照样被拿掉，模型被告知这部分缺失。
  之前写成的摘要仍然留在模型面前，后面跟着这条说明。没有之前的摘要时，消息记录里那个片段的摘要为空。
  已被取消的运行不会请求摘要。

`compaction: false` 可以关掉它。工具结果在进入历史之前就被截断（[9.6 节](#96-限制)），
这保证了单条消息不会比窗口还大。

### 6.11 追踪

Host 的 `onTrace` 在某件事结束时被调用：一次运行、一次模型请求、一次工具调用、一次摘要、一个任务。
事件说明它是什么、它的各个 id、何时开始和结束、如何结束、用了哪个模型以及多少 token。

它不携带任何内容：没有输入，没有回复，没有工具参数或结果，错误只给错误码而不给文字。
因此可以放心地把它交给应用用于追踪的任何工具。Harness 自己不向任何地方发送任何东西。
抛出异常的钩子会被记入日志，运行照常继续。

## 7. 持久化

`Store` 是一个很窄的接口。会话方面有 `create`、`list`、`findRun`，以及针对单个会话的两种事务 `read` 和 `write`。
在事务内，Host 按类别读写会话的记录：会话记录、消息、历史条目、准入记录和运行。
`write` 是原子的：要么全部存入，要么什么都不存。第 6 节的每一条不变式都依赖这一点。
除了会话，存储还为记忆提供 `put`、`search`、`delete`，
另有三个小的键值存储，分别保存 Provider 配置、加密后的凭证和设置。

IndexedDB 实现目前是数据库版本 4。它为每个实体保存一条记录，所以修改一条消息只会写入一条消息：

| 存储          | 键                                | 值                                                      | 起始版本 |
| ------------- | --------------------------------- | ------------------------------------------------------- | -------- |
| `sessions`    | `id`，按 `[updatedAt, id]` 建索引 | 标题、时间、序号、当前运行、计数、应用数据。不含消息。  | 3        |
| `messages`    | `[sessionId, index]`              | `Message`，即客户端显示的内容                           | 3        |
| `entries`     | `[sessionId, index]`              | 模型历史中的一条 pi-agent-core 消息，以及它来自哪次运行 | 3        |
| `runs`        | `id`，按会话建索引                | `Run`                                                   | 3        |
| `requests`    | `[sessionId, requestId]`          | `requestId` 到 `runId` 的映射，用于幂等                 | 3        |
| `attachments` | `[sessionId, id]`                 | 用户附带的图片：媒体类型、名称、大小和 base64 内容      | 4        |
| `memory`      | `[scope, id]`，按 `scope` 建索引  | `MemoryEntry`                                           | 1        |
| `providers`   | Provider id                       | `ProviderProfile`                                       | 2        |
| `credentials` | Provider id                       | 一条加密后的凭证                                        | 2        |
| `settings`    | 名称                              | 默认模型、端点列出的模型、保险库的密钥材料              | 2        |

`messages` 和 `entries` 面向不同的对象。把显示用的投影和模型历史分开是有意的。
UI 得到稳定、经过校验的结构。模型得到 Agent 产生的原样内容，包括 UI 不会渲染的部分。

列出会话时沿 `[updatedAt, id]` 索引倒序遍历，不读取任何消息。`run.cancel` 通过 `runs` 存储找到运行。

**附件。** 一张图片只存一份。消息记录里的消息和模型历史里的条目都只按 id 提到它，都不含它的内容。
运行加载历史时，Host 把内容放回条目提到附件的位置。客户端在绘制消息时用 `attachment.get` 读取。
内容是 base64 文本，这正是模型请求需要的形式，也是每种传输层都能承载的形式，代价是比原始字节多占三分之一空间。

**迁移。** 数据库结构是一个步骤列表。第 `n` 步在 IndexedDB 的升级事务中把数据库从版本 `n` 升到 `n + 1`，
任何旧版本的数据库都会执行它还没执行过的步骤。已发布的步骤绝不修改。
第 3 步把 v0.2 的每条会话记录拆分到上面这些存储中：文本消息变成只有一个 text 片段的消息，
transcript 变成历史条目，标题取自第一条输入。
有两个测试分别手工构造 v0.1 和 v0.2 的数据库并打开它们。
另一个标签页中更新的构建请求升级时，已打开的连接会自行关闭而不是阻塞升级，那个标签页刷新后即可恢复工作。

**存储压力。** 浏览器会清除它认为不再使用的源的数据，也会在某个源超出配额时拒绝写入。
`storage.usage` 报告浏览器给出的用量、配额以及数据是否为持久存储。
`storage.persist` 请求浏览器保留这些数据。Host 从不自行发起这个请求，
因为有些浏览器会弹出提示，而什么时机合适只有应用知道。
浏览器因空间不足拒绝的写入以 `STORAGE_QUOTA` 失败，发生这种情况的运行以同样的错误码结束为 `failed`。

**凭证保险库。** `createCredentialVault(store)` 读写 `credentials` 存储。
它和模型层一起说明，见 [8.2 节](#82-凭证)。

内存存储具有相同的语义，Host 没有传入存储时默认使用它。它用于测试，以及不需要持久化的 Host。

## 8. 模型

Host 需要知道调用哪个模型、怎么调用。告诉它的方式有两种，二者取其一，不能同时使用。

**固定绑定。** 应用传入 `model` 和 `streamFn`，每次运行和每个任务都使用它们：

```ts
createRuntimeHost({
  model, // pi-ai 的模型元数据：id、api、baseUrl、各项上限
  streamFn, // 执行一次流式模型请求
});
```

`createPiModel(models, providerId, modelId)` 从应用自己配置好的 pi-ai `Models` 集合得到这两个值。
这条路适合自带网关、由网关发放短期凭证的应用。
`createDemoModel()` 的形状相同：一个用于示例和测试的确定性离线模型，它调用第一个工具，然后引用结果。

**解析器。** 应用传入 `models`，Host 在每次运行和每次任务调用时向它要一个绑定：

```ts
interface ModelResolver {
  resolve(
    ref: ModelRef | undefined, // { providerId, modelId }
    signal: AbortSignal,
  ): Promise<ModelBinding>; // { model, streamFn, ref?, redact? }
  attach?(host: HostEnvironment): void; // { store, canReach? }
}
```

调用方没有指定模型时 `ref` 为 undefined，解析器此时返回它的默认模型。
Host 在创建时调用一次 `attach`，交给解析器自己的存储和可达性检查。
需要保存数据的解析器就存在那里，这样应用只创建一个存储，而不是两个。

pi-ai 按需加载每种线上 API 的实现，所以在页面中，某种 API 的 SDK 会在首次使用时以独立的代码块到达。

### 8.1 Provider 注册表

`model-pi-ai` 中的 `createProviderRegistry` 是面向本项目核心场景的解析器：
用户添加一个 Provider，填入密钥，然后选择模型。
它同时实现了管理接口，Host 把 `provider.*`、`credential.*` 和 `model.*` 命令映射到这个接口上，
所以设置界面只是普通的客户端代码。

```ts
import { createWebHarness } from "@pi-web-harness/adapter-web";
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

const harness = createWebHarness({
  databaseName: "my-app",
  models: createProviderRegistry({ kinds: [openAICompatible] }),
});
```

注册表把数据存在它所交给的 Host 的存储中，除非创建时给了它自己的 `store`。
没有自己的 `store` 时，在交给某个 Host 之前，它的每个调用都以 `INVALID_OPTIONS` 失败。
再交给另一个使用不同存储的 Host 时，它会抛出 `INVALID_OPTIONS`，因为密钥和会话会分散到两个数据库里：
每个 Host 创建一个注册表。

**Provider 配置**是不含机密的设置，保存在存储中：

| 字段      | 含义                                                                                         |
| --------- | -------------------------------------------------------------------------------------------- |
| `id`      | 稳定的标识，创建时确定                                                                       |
| `name`    | 用户给它起的名字                                                                             |
| `kind`    | `openai-compatible`、`anthropic-compatible`、`openai-responses`、`azure-openai` 或 `builtin` |
| `baseUrl` | 端点地址，用于兼容类型                                                                       |
| `headers` | 额外的请求头。每个客户端都能读到它们，所以注册表拒绝其中携带密钥的请求头。                   |
| `models`  | 手动填写的模型，各项上限可选                                                                 |

Host 支持哪些类型由应用决定，这同时是一个体积上的决定：

- **端点类型**是一个模块，都在 `@pi-web-harness/model-pi-ai/` 下：`openai-compatible` 对应 OpenAI 的
  Chat Completions API，`anthropic-compatible` 对应 Anthropic 的 Messages API，`openai-responses`
  对应 OpenAI 的 Responses API，`azure-openai` 对应 Azure OpenAI 资源的 Responses API。
  它带来对应线上格式的 pi-ai API 实现，并且知道如何向端点查询模型列表。Azure 的模型 id 是部署名称。
  Azure 列出的是资源可以部署的模型，不是已有的部署，所以 Azure 类型的模型列表只用来检查地址和 Key。只有传给 `kinds` 的类型会进入打包产物。
  这对扩展的 Service Worker 影响最大，因为它无法按需加载代码，注册的每一种 API 都在它的包里。
- **内置 Provider** 是通过 `builtins` 传入的 pi-ai provider 工厂函数，例如 `openaiProvider`。
  它的配置使用工厂函数的 id，地址和模型目录由 provider 自带。

Host 在 `hello` 的 `providerKinds` 中报告这些类型，有内置 Provider 时再加上 `builtin`，
对话应用的设置页提供其中的端点类型。对话的 `providerKinds` 选项可以只提供其中一部分。

**模型。** 一个 Provider 的模型列表，是用户填写的与端点列出的两者合并，用户填写的字段逐项优先。
端点列出的结果会保存在存储中，所以重启后不必再请求一次就能知道。
两种 API 都只规定了模型的 id。很多模型列表会多给一些信息，各自放在不同的字段里：上下文窗口、输出上限、
能否读图片、能否推理。注册表会读取 OpenRouter、Anthropic、Groq、Mistral、vLLM 以及沿用 LiteLLM 字段名的网关所用的字段，
对照表见[兼容性文档](./compatibility.zh-CN.md#模型列表写了什么)。用户可以在设置里把一个模型标成能读图片或能推理，
也可以设置它的输出上限。没有任何信息的模型，上下文窗口取 128,000 个 token，输出上限取 4,096，只读文字，也不推理。
窗口宁可偏大：真实的上限会由供应商报告出来，而窗口过小则会悄悄挤占回复的空间。
输出上限宁可偏小，因为请求的输出超过模型能力时，供应商会直接拒绝。
被认为只读文字的模型，Host 会在发出请求之前拒绝它的图片输入（`MODEL_INPUT_UNSUPPORTED`）。

**选择模型。** `run.start` 可以指定 `model`。不指定时，注册表返回**默认模型**，
也就是用户通过 `model.setDefault` 设置的那个。没有指定模型的任务用的也是它。
还没有默认模型时，如果传入了 `fallback` 绑定，注册表就使用它，否则以 `MODEL_REQUIRED` 失败。
会话会把上一次运行的模型记录为 `session.model`，这样客户端可以让一段对话继续用它开始时的模型，
对话应用就是这么做的。Host 自己不会这么做：没有指定模型的运行，得到的永远是默认模型。

**跨上下文。** 每个 Host 在共享的存储之上有自己的注册表。注册表每次解析都从存储读取配置，
所以另一个标签页新增或修改的 Provider 无需重启就能看到。
做出修改的 Host 用 `providers.changed` 通告这一变化。Web 适配器把事件转给其他标签页，
扩展的 Worker 把它发给每个页面，所以在别处打开着的模型选择器会立刻出现新模型。

### 8.2 凭证

密钥与配置分开存放，放在 `persistence` 提供的**凭证保险库**中。保险库的形状就是 pi-ai 的 `CredentialStore`。
pi-ai 在构造请求的那一刻通过它自己的认证路径读取密钥，Harness 中没有其他地方传递密钥。

- **只写。** `credential.set` 存入密钥，`credential.clear` 删除它。没有任何命令会返回密钥。
  `provider.list` 只说明凭证是否存在，以及它的类型。
- **加密。** 每条凭证用 AES-GCM 加密，包装密钥创建时即设为不可导出，并存放在同一个数据库中。
  Provider id 与记录一起参与认证，所以一条记录无法被挪到另一个 Provider 名下。
- **串行化。** 每次写入都是在一把 Web Lock 之下的“读-改-写”，锁以数据库和 Provider 命名，
  对多个标签页同样有效。pi-ai 刷新 token 时依赖这一点。
- **口令模式。** 传入 `passphrase` 时，保险库改用 PBKDF2 派生包装密钥，并且只把它保存在内存中。
  口令由应用向用户询问。目前还没有相应的协议和 UI。

这层加密能防什么、不能防什么，见[第 13 节](#13-安全模型)。

供应商的错误信息可能回显它收到的密钥。注册表放行的每一条信息中，已存储的密钥都会被替换掉：
连接测试的结果、失败运行的 `error`，以及失败任务的信息。

### 8.3 连接测试

`provider.test` 回答设置界面必须问的问题：这个 Provider 在这里能用吗？测试没通过是一个结果，不是一个错误。

- 带 `modelId` 时，它通过 pi-ai 发出一次真实的、最多 16 个 token 的补全请求，
  使用的客户端库和请求头与运行完全相同。这正是要点：一个端点可能接受普通请求，
  却拒绝客户端库加上的请求头。
- 不带时，它向端点查询模型列表，成功后把列表保存下来。

`fetch` 失败时页面几乎得不到任何信息，所以注册表会观察这次请求并推断原因：

| 原因                  | 判断依据                                                  |
| --------------------- | --------------------------------------------------------- |
| `unauthorized`        | HTTP 401 或 403                                           |
| `model_not_found`     | 指定了模型的请求返回 HTTP 404                             |
| `rate_limited`        | HTTP 429。测试不会重试。                                  |
| `bad_response`        | 其他任何状态码，或者返回的不是这种 API                    |
| `blocked_by_csp`      | 没有响应，且当前上下文报告了针对该源的 `connect-src` 违规 |
| `permission_required` | 没有响应，且扩展没有该端点的主机权限                      |
| `blocked_by_cors`     | 没有响应，但一个不需要 CORS 许可的请求能够到达            |
| `unreachable`         | 什么都到不了，或者 20 秒内没有应答                        |

所谓不需要 CORS 许可的请求，是向同一个 URL 再发的一次 `no-cors` 请求，不带密钥，也不带请求体。
它的响应是不透明的，但足以说明那里有一台服务器。

### 8.4 访问端点

直连能不能成功，由目标决定：

| 目标                     | 规则                                                        | Harness 的行为                                                                                                     |
| ------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 网页应用                 | 端点必须针对应用所在的源、针对客户端库发送的请求头通过 CORS | 测试并说明原因。`createProviderRegistry({ fetch })` 让所有 Provider 请求经过应用提供的函数，供自带中转的应用使用。 |
| 网页应用，严格 CSP       | `connect-src` 必须允许用户填写的端点                        | 报告 `blocked_by_csp`                                                                                              |
| 网页应用访问本地服务     | 服务必须允许该源，浏览器还可能要求用户允许本地网络访问      | 报告 `blocked_by_cors` 或 `unreachable`。各服务有相应的设置，例如 `OLLAMA_ORIGINS`。                               |
| HTTPS 页面访问 HTTP 端点 | 浏览器把它当作混合内容拦截，`localhost` 除外                | 报告 `unreachable`，并说明原因                                                                                     |
| 扩展                     | Service Worker 需要端点的主机权限                           | 提供请求和检查权限的辅助函数，见下文                                                                               |

在扩展中，模型请求由 Service Worker 发出。有了主机权限，它不受 CORS 约束，
这使得扩展成为能够访问任意端点的目标。清单中声明 `optional_host_permissions`。
保存 Provider 的页面在点击事件中直接调用 `requestEndpointPermission(baseUrl)`，
因为 Chrome 只在用户手势中授予主机权限。它只请求该端点的协议和主机，不会更宽。
扩展 Host 把 `hasEndpointPermission` 作为 `canReach` 交给它的注册表，除非应用另给了一个，
连接测试正是靠它才能回答 `permission_required`。

哪些托管 API 接受来自浏览器的请求，会随时间变化。
[compatibility.zh-CN.md](./compatibility.zh-CN.md) 记录了验证过什么，以及验证的时间。

### 8.5 推理

能在回答之前先推理的模型，只有在有人指定了级别时才会被要求推理。级别就是 pi 的级别：
`off`、`minimal`、`low`、`medium`、`high`、`xhigh` 和 `max`。没有人指定时级别是 `off`，
请求与引入级别之前完全一样。

| 位置 | 字段                                           | 作用于                                                                                         |
| ---- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Host | `RuntimeOptions.thinkingLevel`                 | 命令里没有指定级别的运行                                                                       |
| 运行 | `run.start`、`run.resume` 上的 `thinkingLevel` | 这一次运行。正在运行的运行接收的输入沿用该运行的级别。继续的运行不沿用被中断的那次运行的级别。 |
| 任务 | `TaskRequest.thinkingLevel`                    | 这一次调用。任务不采用 Host 的级别，因为任务的开销由任务自己决定。                             |
| 对话 | `features.thinking`                            | 模型旁边的一个选择：Host 默认、不思考、低、中、高。默认关闭。见 [12.2 节](#122-对话应用)。     |

Host 把级别作为 `thinkingLevel` 交给 pi-agent-core 的 `Agent`，Agent 再把它作为 `reasoning`
传给流式函数，`off` 时不传。模型信息写着 `reasoning: false` 的模型，无论要求什么级别都按 `off` 处理，
而且不算错误：否则 pi 即使对这样的模型也会改动请求，见下表。模型信息来自模型的配置、内置 Provider 的目录，
端点的模型列表，或应用接入的模型对象。用户按 id 添加的模型是 `reasoning: false`，
直到用户在设置里勾选，或者配置以其他方式写明 `reasoning: true`。

使用 pi-ai 1.8.0 时，每种 Provider 收到的内容：

| 类型                            | 级别变成什么                                                                                                                                                                                                                                                                       | `xhigh` 和 `max`                               | 没有级别                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| OpenAI 兼容                     | Chat Completions 请求体中的 `reasoning_effort: "<level>"`。pi 按地址识别出的少数服务有自己的形状：DeepSeek、Z.ai、OpenRouter（`reasoning: { effort }`）和 Together。xAI、Moonshot、NVIDIA 和 Cloudflare AI Gateway 什么也收不到。推理用掉的 token 计入 `max_completion_tokens`。   | 按 `high` 发送：配置里没有为它们命名的级别映射 | 没有推理字段。有自己形状的服务会被告知不要推理，与以前相同。                                                  |
| Anthropic 兼容                  | `thinking: { type: "enabled", budget_tokens }`，预算为 1 024（`minimal`）、2 048（`low`）、8 192（`medium`）或 16 384（`high`）个 token。`max_tokens` 增加这个预算，但不超过模型的 `maxTokens`，预算会缩小到给回答留出 1 024 个 token。思考开启时不发送 `temperature`。            | `high` 的预算                                  | 对能推理的模型发送 `thinking: { type: "disabled" }`，与以前相同                                               |
| OpenAI Responses、Azure OpenAI  | `reasoning: { effort: "<level>", summary: "auto" }`，加上 `include: ["reasoning.encrypted_content"]`：模型的推理内容以加密形式返回，run 的下一步会把它发回去，Chat Completions 做不到这一点。不在服务商那里保存对话（`store: false`）。推理用掉的 token 计入 `max_output_tokens`。 | 按 `high` 发送                                 | 没有推理字段。pi-ai 原本会发送 `effort: "none"`，o3 等较早的模型不接受，所以这两种类型把 `off` 映射为不发送。 |
| 内置 pi-ai Provider             | 该 Provider 的 pi-ai API 对 `reasoning` 的处理，级别以其目录为模型给出的为准                                                                                                                                                                                                       | 以目录为准                                     | 与以前相同                                                                                                    |
| 固定绑定（`model`、`streamFn`） | 应用的流式函数收到的 `options.reasoning`                                                                                                                                                                                                                                           | 原样传入                                       | `options.reasoning` 为 undefined                                                                              |
| 演示模型                        | 没有影响。它不推理。                                                                                                                                                                                                                                                               |                                                |                                                                                                               |

默认 `maxTokens` 为 4 096 时，Anthropic 兼容的模型在 `medium` 及以上任何级别得到的预算最多是 3 072 个 token。
在配置中写上它的真实上限，它就有更多空间。

模型思考的内容以 `thinking` 片段到达，消息记录把它折叠在“思考过程”下面。任务的 `text` 和 `output`
只包含回答，进度事件也只带回答的文本。

## 9. 工具

工具是 pi-agent-core 的 `AgentTool`：包含名称、描述、参数的 JSON Schema，以及一个接收中止信号的 `execute` 函数。

一次运行的工具来自三个地方，顺序如下。同名时先出现的生效。

| 来源     | 给出方式                                              | 运行位置                                                           | 是否询问用户                   |
| -------- | ----------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------ |
| Host     | `tools`                                               | Host 的上下文：页面，或者带有 `chrome.*` API 的扩展 Service Worker | 只有工具或策略要求时           |
| 工具来源 | `toolSources`，在运行开始时被询问，等待时间有上限     | Host 的上下文。MCP 服务器的工具会去调用那台服务器。                | 由来源决定。MCP 的工具会询问。 |
| 客户端   | `client.tools.provide(...)`，在客户端保持连接期间有效 | 客户端的上下文：页面、扩展页面或内容脚本                           | 会，除非策略另有决定           |

### 9.1 策略与审批

每次调用在运行之前都要先被裁决：`auto`、`ask` 或 `deny`。
Host 的 `toolPolicy(call)` 先做决定，它能看到会话、运行、工具、参数，以及这个工具是否由客户端提供。
它不返回任何值时，由工具自己的 `policy` 决定。如果那也没有，Host 的工具直接运行，被提供的工具先询问。
`beforeToolCall` 仍然透传给 pi-agent-core，并且最先运行：被它拦下的调用不会再去询问用户。

```mermaid
sequenceDiagram
  participant M as 模型
  participant H as Runtime Host
  participant C as 对话应用
  participant U as 用户
  M-->>H: 工具调用
  H->>H: 策略要求询问
  H-)C: run.updated，运行上多了一条审批
  C->>U: 允许助手使用这个工具吗？
  U->>C: 允许、本次对话中都允许，或不允许
  C->>H: approval.resolve
  H-)C: run.updated，审批已消失
  alt 允许
    H->>H: 运行工具
    H-->>M: 工具结果
  else 不允许
    H-->>M: 工具错误：用户没有允许这次工具调用
  end
```

- **询问是运行的一部分。** 它随运行一起存储，并在 `run.updated` 中发出，
  所以这个会话的每个客户端都会显示它，任何一个都可以回答。
  在网页应用中，不持有该运行的标签页会把回答转交给持有它的标签页，就像转交取消一样。
- **“不允许”是一个工具错误。** 模型会读到它，运行继续进行。策略给出的 `deny` 也是如此。
- **本次对话中都允许。** 带上 `remember: "session"` 之后，Host 在这个会话里不再就这个工具询问。
  它只记在内存里，所以刷新页面或 Worker 重启之后会重新询问。
- **运行结束，询问也就结束。** 取消等同于回答“不允许”。如果 Host 丢失，恢复过程会把运行标记为 `interrupted`，并丢弃这个询问。
- **不在整个对话中允许。** 提示可以不提供“本次对话中都允许”：工具或 Host 对这次调用给出 `remember: false`。
  此时 Host 把 `remember: "session"` 当作只对这一次调用的“允许”，所以仍然提供这个选项的旧客户端也不会造成问题。
  不能被记住的调用，即使这个工具之前已在本会话中被允许，也会再次询问，
  这样“单条可以记住，批量永远要问”这类规则才能成立。
- **没有人回答。** 询问会一直等到运行结束，除非 `approvalTimeoutMs` 设了上限。
  到时 Host 替用户回答“不允许”，模型读到没有人及时回答，运行继续。上限只能带来拒绝。
  审批带有 `expiresAt`，提示据此说明它等到什么时候。扩展可能需要这个上限：一个询问会让它的 Service Worker 一直处于忙碌状态。
- **提示说什么。** 工具名称是模型对它的称呼。用户需要知道的是这次调用做什么、作用在什么上、有什么后果。
  这些由 Host 来写，因为它能查到模型参数所指的东西：`title`（“删除书签”）、
  `target`（按模型给出的 id 查到的书签标题）和 `description`（“移入回收站，可在回收站恢复”）。
  `destructive: true` 让“允许”按钮显出它的分量。这些字段来自三层，逐字段合并，后面的优先：
  工具的 `label`（与名称不同时作为标题）、工具自己的 `approval`，以及 Host 的 `approvalPrompt(call)`。
  Host 的钩子能覆盖应用没有自己定义的工具：MCP 服务器的工具和客户端提供的工具。
  两者都可以是调用的函数，也可以是异步的。抛出异常或超过 5 秒的函数，
  提示里只保留其他层给出的内容，并且不提供“本次对话中都允许”，因为它本来会怎么说并不可知。
  只有需要询问的调用才会计算提示。
- **提示。** 对话应用把 Host 的说明和参数都作为文本显示，因为 Host 的说明可能引用模型写的内容：
  查不到时会退回到模型写的 id。Host 给出了作用对象或后果时，参数折叠在一次点击之后；否则直接显示。
  标题在问题中取代工具名称时，工具名称仍留在提示上。按钮在提示出现片刻之后才生效，
  它也不会抢走焦点，这样一次已经在路上的点击或按键就不会成为回答。它改为通过读屏通知用户。
  应用可以用 `renderers.approval` 自己绘制这个问题（[第 12.2 节](#122-对话应用)），
  此时对话应用仍然会忽略前 400 毫秒内给出的回答。

这与成熟的 Agent 框架的做法一致。工具有一个显示名称，就像 MCP 的 `title`。
说明根据调用计算，就像 LangChain 的 human-in-the-loop 中间件；它和参数一起显示，就像 Claude Code 在命令旁边显示说明。
问题的绘制交给应用，就像 Vercel AI SDK 和 OpenAI Agents SDK。
“本次对话中都允许”可以按调用不提供，就像 Claude Code 只在能显示其覆盖范围时才提供“不再询问”。
这里不读取 MCP 的风险提示：规范说它们不可信，而这里由策略做决定，`destructive` 只改变外观。
这些框架都不会自行放弃一个询问，所以上限默认关闭。

### 9.2 由客户端提供的工具

扩展的 Host 是 Service Worker，它没有 DOM。用户正在看的页面只能从页面内部读取。
所以客户端可以把自己的工具借给 Host：

```ts
const stop = client.tools.provide([
  {
    name: "highlight_text",
    description: "Highlight a passage of the document on the page.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    execute: ({ text }) => highlight(text),
  },
]);
```

Host 把每个工具包装成一个 `AgentTool`。它的 `execute` 发布 `tool.invoke`，这个事件只到达提供工具的客户端，
然后等待 `tools.result`。中止会作为 `tool.cancel` 传过去。
客户端撤回工具、连接结束，或者没有在时限内回答时，调用会带着明确的原因失败。
时限默认是 60 秒，可以用 `providedToolTimeoutMs` 调整。

Host 看不到客户端离开。承载客户端的通道可以，它会关闭该客户端的连接，连接随之撤回它的工具：两个适配器都在 Port 断开时这样做。
这里没有定时发送的心跳，因为页面每隔几秒发一次，就会让扩展的 Service Worker 一直醒着。

两个客户端可以提供同名的工具。同一个应用的各个标签页就是这样：每个都提供读取自己页面的那个工具。
一次运行使用发起它的那个客户端的工具：`run.start` 用 `toolProviders` 带上该客户端的提供者 id，由 SDK 填入。
对于该客户端没有提供的名字，使用提供时间最久的那个提供者。
被提供的工具绝不会顶替 Host 自己的工具：这样的名字会以 `INVALID_TOOL` 被拒绝。

在每个标签页一个 Host 的网页应用中，一个标签页的工具服务于该标签页持有的运行。
Host 在 SharedWorker 中时，所有标签页的工具都在同一个 Host 上，由上面的规则从中选择。

### 9.3 内容脚本

内容脚本是唯一能接触页面 DOM 的代码，也是扩展中最不可信的部分：它运行在页面能够影响的进程里。
它可以提供工具，除此之外什么都不能做。

```ts
// background
startExtensionHost({ contentTools: { inject: "content.js" } /* ... */ });

// content script
provideContentTools([readPageText(), readSelection()]);
```

```mermaid
sequenceDiagram
  participant P as 侧边栏
  participant B as Service Worker
  participant S as 前台标签页的内容脚本
  P->>B: run.start
  B->>S: 邀请
  Note over B,S: 还没有监听方：Worker 把脚本放进标签页，再邀请一次
  S->>B: 连接工具 Port，tools.provide
  S-->>B: 已收到邀请，完成
  B->>B: 带着页面的工具开始运行
  B-)P: run.updated，一条针对 read_page_text 的审批
  P->>B: approval.resolve，允许
  B-)S: tool.invoke
  S->>B: tools.result，页面的文本
```

- **不会自己连接。** 脚本监听邀请，只在收到邀请时才打开 Port。
  后台在运行开始时邀请位于前台的标签页，最多等一秒。
  两次运行之间 Worker 可以休眠，用户从没问过的页面也永远不会被连接。
- **位于前台的页面。** 运行开始时，其他标签页的工具会被撤回。读取页面的工具读的是用户正在看的那个页面。
- **不必在每个网站上放内容脚本。** 有了 `inject`，标签页里还没有脚本时，适配器会通过 `chrome.scripting` 把它放进去。
  这只需要 `activeTab`，而用户调用扩展时就授予了它。
- **只能做一件事的 Port。** 后台只接受来自自己内容脚本的工具 Port，
  对 `tools.provide` 和 `tools.result` 之外的所有命令回答 `FORBIDDEN`，也不向它发送任何会话或设置。
  一个提供方属于宣告它的那个连接，其他连接既不能取代它，也不能撤回它。
- **它会询问。** 被提供的工具会先询问用户，除非应用的策略另有决定。

**页面内的界面。** 扩展可以用两种方式在用户正在看的网页里显示聊天：

- **框架中的扩展页面**，由内容脚本放进网页。它是拥有扩展的源和进程的完整客户端，网页读不到它，
  也无法冒充它发送命令。这个页面必须列在 `web_accessible_resources` 中，这让该列表匹配到的
  每个网站都能用框架嵌入它。
- **作为客户端的内容脚本。** 开启 `contentClients` 后，内容脚本通过 `connectContentClient`
  连接，并把 `Chat` 或 `mountChat` 画进自己的 shadow root。它不需要可被网页访问的页面，
  与网页共享布局，而网页能观察到它：开放 root 的 DOM、通过捕获阶段监听器看到的每个按键，
  以及在渲染进程被攻破时客户端能做的一切。它会被拒绝 `refuse` 列出的命令，默认是提供方、
  密钥和默认模型。连接断开后，客户端只在网页可见时重新打开 Port；扩展更新后（内容脚本会比扩展
  活得更久）就再也不打开。[威胁模型](./threat-model.zh-CN.md#网页里的聊天)比较了这两种方式。

示例用的是第二种：`page-chat.js` 通过右键菜单或快捷键放进标签页，在封闭的 shadow root 中
绘制浮动聊天，并在宿主元素上阻止键盘和输入事件继续传播，让网站自己的快捷键保持安静。
它发起的运行与侧边栏一样获得页面工具。

### 9.4 给扩展用的现成工具

`@pi-web-harness/extension-tools` 有两个入口，各对应一种上下文。

| 工具                                        | 入口          | 需要                              | 是否询问                     |
| ------------------------------------------- | ------------- | --------------------------------- | ---------------------------- |
| `readPageText()`：标题、地址和可见文本      | `/content`    | 内容脚本对页面的访问              | 默认会，因为它是被提供的工具 |
| `readSelection()`：选中的文本               | `/content`    | 同上                              | 默认会                       |
| `captureVisibleTab()`：前台标签页的一张截图 | `/background` | `activeTab`，或者对所有网站的访问 | 会                           |
| `listTabs()`：id、标题和地址                | `/background` | `tabs`，用于读取标题和地址        | 会                           |
| `activateTab()`：把一个标签页切到前台       | `/background` | 无                                | 会                           |

每个后台工具都带有自己的 `permissions`，扩展可以据此把清单和它注册的工具对照检查。

### 9.5 MCP 服务器

`@pi-web-harness/mcp` 把可以通过 HTTP 访问的 MCP 服务器变成一个工具来源：

```ts
const mcp = createMcpTools({
  servers: [{ name: "docs", url: "https://mcp.example.com/mcp" }],
  canReach: hasEndpointPermission, // in an extension
});
createRuntimeHost({ toolSources: [mcp] /* ... */ });
```

- **时机。** 服务器在第一次运行开始时才连接，它的工具列表会保留一分钟。
  宕机、过慢或不被允许访问的服务器不会给那次运行增加工具，`status()` 会说明原因。
- **名称。** 工具以 `<server>_<tool>` 的名称提供给模型。
- **可达性。** 与模型端点的规则相同（[8.4 节](#84-访问端点)）：在页面中，服务器必须允许页面的源，
  并且向它暴露 `Mcp-Session-Id` 响应头。在扩展中，清单必须授予服务器的主机权限，
  `canReach` 会把缺少授权如实报告出来。
- **询问。** 每个 MCP 工具都会先询问用户，除非该服务器的 `policy` 另有设置。
  服务器对自己工具的提示不会被采用：那只是服务器的一面之词。
- **客户端。** 它是这个包自带的，基于 `fetch`：`initialize`、`tools/list`、`tools/call`、
  JSON 或事件流形式的回答，以及在服务器忘记旧会话时建立新会话。
  它不打开常驻的流，不跟随重定向，并且拒绝超过 4 MB 的回答。
- **不包含。** 资源、提示词、采样、OAuth，以及用户在运行时添加的服务器。
  服务器的 `headers` 在代码中设置，并留在 Host 里。

### 9.6 限制

单条工具结果能给对话增加的内容以 `toolResultLimit` 个字符为上限，默认 40 000。
文本在进入模型历史和存储之前被截断，并有一行说明显示了多少。
没有这个上限的话，一个很长的页面就会占满上下文窗口和存储配额。

### 9.7 工具所在的会话与应用数据

Host 工具的 `execute` 在中止信号和更新回调之后还会拿到第五个参数：`{ sessionId, runId, data }`。
`data` 是应用在该会话中自己的数据，即应用自选键名下的 JSON 值，例如一次搜索的筛选条件和已经展示过的结果：

```ts
const continueSearch: HostTool = {
  name: "continue_search",
  label: "Search bookmarks",
  description:
    "Show more results for the last search, without those already shown.",
  parameters: { type: "object", properties: {} },
  async execute(_id, _args, signal, _update, context) {
    if (!context) throw new Error("This tool works in a chat.");
    const search = (context.data.get("search") ?? { query: "", seen: [] }) as {
      query: string;
      seen: string[];
    };
    const found = await bookmarks.search(search.query, {
      exclude: search.seen,
      signal,
    });
    context.data.set("search", {
      ...search,
      seen: [...search.seen, ...found.map((b) => b.id)],
    });
    return {
      content: [{ type: "text", text: describe(found) }],
      details: null,
    };
  },
};
```

- **存在哪里。** 在会话记录上，与会话处于同一个存储和同一批事务中。
  工具调用期间设置的值随运行的下一次保存写入，这发生在模型读到该工具结果之前。
  会话被删除时数据一并删除。另一个标签页中的 Host，或之后启动的 Host，读到的是同一份数据。
- **能存什么。** JSON。值以 JSON 形式存储，所以 `Date` 会变成字符串，`get` 返回的是副本。
  `set(key, undefined)` 删除一个键。值不是 JSON，或者该会话的数据会超过 64 KiB 的 JSON 时，
  `set` 会抛错，模型把它读作该工具的错误。
- **谁能修改。** 只有进行中的运行的工具。运行结束后 `set` 会抛错。
  系统提示词函数在运行开始时读取这些数据，但不能修改。
  任务调用的工具拿不到上下文：任务没有会话，它的 `prepare` 知道自己的工具需要什么。
- **不在协议里。** 客户端永远看不到这些数据，也没有命令读写它。
  它是应用的工作状态，由应用的工具根据模型输出写入，展示其中哪些内容由应用决定。
  客户端应当看到的内容，通过工具的 details（[第 9.8 节](#98-客户端能看到工具的哪些内容)）
  或应用自己的渠道传递。把它留在 Host 一侧，可以让快照和事件保持小巧，
  也让受模型影响的状态不进入每个客户端。

### 9.8 客户端能看到工具的哪些内容

- **它的标签。** Host 工具的 `label` 与工具名称不同时，会随 `tool-call` 片段一起传给客户端，
  对话记录中的工具卡片显示这个标签，并把名称作为卡片的提示文字。
  标签在运行开始时读取，所以应用改变工具的标签（例如换成用户的语言）后，之后的运行会用上新标签。
  标签最多保留 200 个字符，因为 MCP 服务器的工具从服务器取得自己的标签。
  客户端提供的工具除名称外没有标签。
- **它的 details。** `shareDetails: true` 的工具把每个结果的 `details` 交给客户端，
  放在 `tool-result` 片段的 `details` 上，与模型读到的文本并列。
  应用就是这样在回答下方展示来源，或把列表筛选为助手找到的内容。
  这个值会被转成 JSON。`null`、不是 JSON 的值，以及超过 16 384 个字符 JSON 的值都会被略去。
  抛错的工具得到 `{}`，这是 pi 给它的值。details 随消息保存，并随会话一起回来。
  没有 `shareDetails` 时，客户端和以前一样只拿到文本。
- **两者都不可信。** 工具根据自己读到的内容构造 details，而读到什么是由模型、页面或服务器决定的。
  渲染器要检查它们的结构，并把其中的内容当作文本写入。
  对话应用本身完全不绘制 details：它们是给应用自己的渲染器用的。

## 10. 记忆

记忆是一个按键存取的文本条目存储：`{ scope, id, text, tags }`。
`search` 按作用域、不区分大小写的子串和必须包含的标签过滤。

它在设计上就是显式的。Harness 从不写入记忆，也从不把记忆注入提示词。
记住什么、运行前检索什么，都由应用选择。

## 11. 任务

一次运行是对话中的一个回合。任务（Task）是应用要做的另一类模型调用：
提示词由应用自己写好的单项工作，比如分析一个书签，或者生成一套分类。
它接收一个输入，返回一个结果，不属于任何会话。

```ts
// Host 一侧：Service Worker，或网页应用中的页面
const analyzeBookmark = defineTask<{ url: string; text: string }, Bookmark>({
  name: "analyzeBookmark",
  outputSchema: bookmarkSchema, // JSON Schema
  prepare: ({ url, text }) => ({
    systemPrompt: "You describe web pages for a bookmark manager.",
    prompt: `url: ${url}\n\n${text}`,
    temperature: 0.2,
  }),
});
startExtensionHost({ model, streamFn, tasks: [analyzeBookmark] });

// 客户端一侧：任意扩展页面
const { output } = await client.tasks.run(analyzeBookmark, { url, text });
```

**定义。** 任务通过 `tasks` 选项注册在 Host 上，因为任务定义是代码。
`prepare` 每次调用时在 Host 中执行一次，返回这次调用的模型请求：

| 字段                       | 含义                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `prompt`                   | 用户消息：字符串，或文本与图片片段                                                                       |
| `systemPrompt`             | 这次调用的系统提示词                                                                                     |
| `loop`                     | `false`（默认）只发一次模型请求。`true` 允许模型调用 `tools`，并反复询问直到它给出答案，和一次运行一样。 |
| `tools`                    | 这次调用可用的工具，需要 `loop: true`                                                                    |
| `maxTurns`                 | 循环模式下模型请求次数的上限，默认 8                                                                     |
| `temperature`、`maxTokens` | 每次模型请求的采样参数                                                                                   |
| `thinkingLevel`            | 模型推理多少，见 [8.5 节](#85-推理)。默认 `"off"`：Host 的级别只用于运行。                               |
| `model`                    | 指向用户某个模型的引用，或一个 pi-ai 模型对象。默认使用 Host 的默认模型。                                |
| `outputSchema`             | 替换定义上的 Schema                                                                                      |

请求中的一切都可以依赖输入和 Host 的状态。例如，任务可以用用户已有的分类来构造它的 Schema。

**调用。** `task.run` 携带客户端选定的调用 id、任务名和输入，只返回一次，结果是 `TaskResult`：
`{ id, name, output, text, requests, truncated, tools, usage }`。
跨越边界的只有任务名：把定义传给 `client.tasks.run` 只是为了得到输入和输出的类型，没有别的作用。
输入和输出必须是 JSON 值，因为扩展的 Port 只能传递这些。

**执行。** 每次调用都会新建一个历史为空的 pi-agent-core `Agent`。
它不读写存储，也不加锁，所以任务可以和运行并行，任务之间也可以并行。
任务的工具和其他工具一样，要经过 Host 的 `beforeToolCall`。

**带 Schema 的结果。** 没有 `outputSchema` 时，输出就是回复文本。
有 `outputSchema` 时，由 `outputMode` 决定如何向模型要结果：

- `"tool"`，默认值。Host 会加入一个名为 `submit_result` 的工具，参数就是这个 Schema，
  并标记为约束采样，所以能强制 Schema 的 Provider 会强制执行。
  无论是否强制，pi-agent-core 都会校验参数。循环模式下，被拒绝的提交会作为工具错误回到模型，
  模型可以改正。如果模型改用文本回答，文本会被解析并校验。
- `"text"`。Schema 追加到系统提示词中，回复经解析后校验。JSON 外面包着代码围栏或说明文字都可以接受。
  它用于不支持工具调用的模型，以及根节点不是对象的 Schema。

`prepare` 可以为单次调用设置 `outputMode`，代替定义里的值：同一个任务遇到小模型时用文本方式要结果，
其他情况用工具方式。

**读取回复。** 模型用自己的格式回答时（比如每行一个标签），任务在 `prepare` 的返回值里给出 `parse`。
它拿到回复的文本，返回结果；回复不能用时抛出错误，错误信息说明哪里不对。同时设置了 `outputSchema` 时，
`parse` 返回的值还会按 Schema 校验。通过结果工具提交的结果不经过 `parse`。

**重试。** 默认情况下，结果不合格会立即以 `INVALID_TASK_OUTPUT` 失败，错误信息说明哪里不匹配。
`prepare` 的返回值里设置了 `retries` 时，Host 会在同一段对话里再问模型这么多次，并告诉它哪里不对：

- 结果工具拒绝了提交时，拒绝信息本身已经把原因告诉了模型，下一次请求就是重试。
- 回复读不出来或不匹配时，Host 追加一条用户消息说明原因。任务给了 `retryPrompt(reason)` 时用它写这条消息
  （例如用用户的语言），否则由 Host 用英文写。

每次重试可以发出和第一次一样多的请求，所以 `maxTurns` 按每次尝试计算。请求失败、达到轮数上限和取消都不会重试。
结果里的 `requests` 和 `usage` 包含所有尝试，`text` 是最后一次回复。

**上限与取消。** 循环在 `maxTurns` 次请求之后仍然想调用工具时，以 `TASK_TURN_LIMIT` 失败，
下一次请求不会发出。`client.tasks.run` 接受 `AbortSignal`。中止它会发送 `task.cancel`，
Host 中止 Agent，调用以 `TASK_CANCELLED` 拒绝。销毁 Host 会取消它的全部任务。
关闭的连接会取消它的客户端在等待的任务，因为结果已经无处可送：SharedWorker 和扩展的 Host 在页面的 Port 断开时关闭它的连接。

**进度。** 想展示任务执行过程的调用方传入 `onProgress`：

```ts
const { output } = await client.tasks.run(summarize, text, {
  onProgress(step) {
    if (step.type === "text")
      append(step.text); // 回复文本，边写边到
    else showTool(step.tool); // { id, name, status }
  },
});
```

这时客户端会在 `task.run` 上设置 `progress`，Host 为这次调用发送 `task.delta` 和 `task.tool` 事件，
文本最多每 35 毫秒一次。没有这个标志时 Host 什么都不发。
进度只用于显示：它不会被存储，没有序号，结果仍然是完整地一次返回。
带 Schema 时，流出来的是模型以文本形式写出的内容，在 `"tool"` 模式下可能什么都没有。
网页适配器把这些事件留在发起调用的标签页内，扩展 Host 只把它们发给发起调用的页面。

**任务不做的事。** 它没有任何记录，所以无法恢复，也无法去重：
如果 Worker 中途停止，调用方会看到 `DISCONNECTED`，再调用一次就是第二次模型调用。
它也看不到对话。属于某个会话的模型调用应该是一次运行。

## 12. UI

### 12.1 分层

UI 分三层构建，应用可以停在任意一层：

| 层       | 包         | 内容                                                                    | 适用对象             |
| -------- | ---------- | ----------------------------------------------------------------------- | -------------------- |
| Hook     | `ui-react` | 不含标记的状态：单个会话、会话列表、一段对话、Provider、模型            | 自己绘制 UI 的应用   |
| 组件     | `ui-react` | `Chat` 及其组成部分：消息记录、输入框、会话列表、设置                   | React 应用           |
| 嵌入外壳 | `chat`     | `mountChat(element, options)` 和 `<pi-web-chat>` 自定义元素，自带 React | 任何应用，不限技术栈 |

```mermaid
flowchart TB
  subgraph App["你的应用"]
    Mount["你提供的元素"]
  end
  Mount --> Shell["chat：mountChat() 和 pi-web-chat 元素"]
  Shell --> Components["ui-react 组件：Chat 及其组成部分"]
  Components --> Hooks["ui-react Hook"]
  Hooks --> Client["@pi-web-harness/client"]
  Components -.->|"片段渲染器"| A2UI["a2ui，可选，规划中"]
```

Hook 只持有状态，不渲染任何东西：

- `useSession(client, id)` 跟随一个会话，返回它的最新状态以及它是否已被删除。
  没有变化的消息在前后两个状态之间保持同一个对象，所以以消息 id 为 key 的列表只会重新渲染正在生成的那条消息。
- `useSessions(client)` 是会话列表，最新的在前，按页加载。它监听 Host 的每一个事件，
  所以标题变化、运行开始、另一个标签页删除了会话，都无需刷新就能看到。
  遇到列表里没有的会话的事件时，它会重新加载列表。
- `useChat(client, sessionId, { onSession, a2ui })` 是一段对话：会话、是否有运行在进行、`send` 和 `cancel`。
  没有会话 id 时，第一条消息会创建会话，并把它的 id 交给 `onSession`。
  运行期间能否继续输入，由它从 Host 读取。
- `useProviders(client)` 和 `useModels(client)` 加载用户配置的内容，并在 Host 发出 `providers.changed` 时重新加载。
- `useHostInfo(client)` 是 Host 对 `hello` 的回答。同一个客户端的 Hook 和组件只询问一次，共用这个回答。

组件包括 `Chat`，它的组成部分 `Transcript`、`Composer` 和 `SessionList`，以及 `ProviderSettings`。
这些组件在两种目标上的表现完全相同，因为它们只认识客户端。
v0.1 的面板 `SessionPanel` 已在 v1.0 移除。

### 12.2 对话应用

`Chat` 是一个完整的对话窗口，达到 [Pi Web](https://github.com/agegr/pi-web)（pi 编码 Agent 的浏览器界面）的水平。
区别在于交付方式。Pi Web 是一个自带服务端的应用。这里的对话应用是另一个应用挂载的一个部件，
它没有自己的页面、路由和服务端。

```tsx
// React 应用使用组件，并共用自己的 React。
import { Chat } from "@pi-web-harness/ui-react";

<Chat client={client} layout="floating" locale="zh-CN" />;
```

```ts
// 其他任何应用。不需要框架。
import { mountChat } from "@pi-web-harness/chat";

const chat = mountChat(document.querySelector("#assistant"), {
  client, // harness.client，或扩展页面中的 connectExtensionClient()
  layout: "inline",
  features: { sessions: true, settings: true, modelPicker: true },
});
chat.send("总结这个页面");
chat.unmount();
```

```html
<!-- 或者作为一个元素。客户端是对象，所以通过属性（property）传入。 -->
<pi-web-chat layout="floating" theme="dark"></pi-web-chat>
<script type="module">
  import "@pi-web-harness/chat/element";
  document.querySelector("pi-web-chat").client = client;
</script>
```

设计遵循以下规则：

- **它是一个视图。** 对话应用只从 harness 拿一个 `client`，别的什么都不拿。
  创建 Host、注册工具、选择模型绑定仍然由应用负责。第 3 节的依赖规则依然成立：任何 UI 包都不导入 Host 或存储。
  所以同一个对话应用可以运行在网页、扩展侧边栏、弹窗，或者嵌入站点的扩展页面里。
- **它不外溢。** 对话应用渲染在 shadow root 中：可能在传给 `mountChat` 的元素上、在自定义元素上，
  或在 `Chat` 自己创建的元素上。它的样式是一张构造样式表，由这个 root 采用，
  所以影响不到外面，应用的规则也进不来。页面规则仍可能通过继承传下来的东西，
  在对话应用的根节点被拦下，那里重置了所有属性。尺寸使用像素和 `em`，从不使用 `rem`，
  所以页面修改根字号不会改变对话应用的大小。对话应用不向文档添加样式表，也不在 `window` 上添加任何东西。
- **有三样东西是有意穿过边界的。** CSS 自定义属性、具名部件（part），以及浅色或深色方案。见下表。
- **它适应给定的空间。** 布局根据容器的大小而不是视口的大小来响应，因为容器可能是一个 320 像素宽的侧边栏。
  容器达到 720 像素时会话列表位于消息记录旁边，更窄时它是按钮后面的抽屉。
  有两种布局：`inline` 填满应用提供的元素（该元素需要有高度），`floating` 是一个启动按钮加一个浮在页面上方的窗口。
- **应用保有控制权。** 会话列表、设置和模型选择器都可以单独关闭，
  所以固定了模型的应用可以把用户不该改的东西藏起来。选择模型推理多少的控件默认关闭，`features.thinking` 打开它。
  它位于模型旁边，只对能推理的模型显示，提供 Host 默认、不思考、低、中、高。Host 没有 Provider 注册表时，设置也会自动隐藏。
  应用可以通过一个句柄打开和关闭窗口、以用户身份发送消息、新建会话或选择会话。
  有自己启动入口的应用可以关掉浮动布局角落里的按钮。`onStateChange` 告诉它是否有运行在进行、是否有工具在等用户答复，
  角落里的按钮也通过它的部件名表达同样的状态。
- **片段通过注册表绘制。** `renderers` 可以替换文本、思考过程、所有工具调用，或按名称替换某一个工具的调用的绘制方式，
  应用就是这样为自己的某个工具显示专属卡片的。工具卡片还会知道这个调用是否在等待用户答复，
  并拿到调用的 `label` 和结果的 `details`（[第 9.8 节](#98-客户端能看到工具的哪些内容)）。
  默认卡片显示标签而不是名称。
  `renderers.approval` 替换工具调用之前的那个问题。
  它拿到审批、现在能否回答，以及一个回答函数，这个函数在能够回答之前什么也不做。在 React 中渲染器是组件。
  使用 `mountChat` 时它是一个向元素填充内容的函数。A2UI 以后也从这里接入。
- **应用自己的内容有固定的位置。** `slots` 把它放进空对话里、每个运行结束后的回答下方，以及标题栏中。
  `suggestions` 在空对话里加上按钮，每个按钮把自己的文字作为用户消息发出，或者调用应用的函数。
  插槽拿到的是数据，从不是标记。回答下方的插槽拿到这个回答和这一轮的消息，其中包括工具结果，
  应用正是从这里找到自己的工具返回了什么；只有这些变了，它才会重绘。
  和渲染器一样，插槽在 React 中是组件，使用 `mountChat` 时是一个向元素填充内容的函数。
  它的内容在 shadow root 里，所以页面通过它给自己元素起的 `part` 名来设置样式。
- **它分块加载。** 回复的格式化、代码高亮和设置是独立的代码块，首次使用时才加载。
  CI 中的一个脚本会报告 `@pi-web-harness/chat` 的首次加载体积，gzip 后约 93 kB，
  其中约 60 kB 是 React DOM。渲染 `Chat` 的 React 应用不会多出第二份 React。
- **它不需要内容安全策略为它开例外。** 没有内联脚本、没有 `eval`、没有内联样式，也没有 style 元素。
  对话应用可以在 `script-src 'self'; style-src 'self'` 下运行。
  只有不支持构造样式表的浏览器才需要 style 元素，`nonce` 选项就是为这种情况准备的。
- **它不依赖指针设备。** 每个控件都是按钮、输入框或折叠块，并处在 Tab 顺序中。
  打开窗口时焦点进入消息输入框，Escape 关闭当前打开的最内层内容，
  离开屏幕的控件会把焦点交给取代它的内容。Enter 发送，Shift+Enter 换行，
  而用于确认输入法候选的 Enter 两者都不触发。

穿过 shadow 边界的内容：

| 种类             | 名称                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 设计 token       | 颜色：`--pi-color-bg`、`-surface`、`-hover`、`-text`、`-muted`、`-border`、`-accent`、`-on-accent`、`-accent-soft`、`-user`、`-on-user`、`-assistant`、`-code`、`-danger`、`-danger-soft`、`-token-string`、`-token-number`、`-token-keyword`，每个都有一个以 `-dark` 结尾的深色主题对应项。字体与形状：`--pi-font`、`--pi-font-mono`、`--pi-font-size`、`--pi-line-height`、`--pi-radius`、`--pi-radius-small`、`--pi-radius-large`、`--pi-space`、`--pi-shadow`。`tokens` 选项在代码里设置同样的名称，优先于网页的 CSS。 |
| 位置             | `--pi-z-index`、`--pi-window-width` 和 `--pi-window-height` 用于浮动窗口，`--pi-sidebar-width` 用于会话列表，`--pi-max-height` 用于放在没有高度的元素里的内联对话                                                                                                                                                                                                                                                                                                                                                          |
| 部件（`::part`） | `launcher`、`window`、`header`、`sidebar`、`transcript`、`composer`。运行期间启动按钮还带有 `launcher-busy`，有问题等待用户时还带有 `launcher-waiting`。插槽里的元素带着应用给它们起的部件名。                                                                                                                                                                                                                                                                                                                             |
| 配色方案         | `theme` 为 `light`、`dark` 或 `auto`，后者跟随 `prefers-color-scheme`                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

每个标签都来自文案目录，目录自带英文和简体中文。`locale` 选择语言，`auto` 跟随浏览器。
`labels` 按 key 替换单个标签，传入全部标签的应用就等于添加了一种语言。
当某个组件自己写了标签、某种语言缺了 key，或者某个 key 不再被使用时，测试会失败。

窗口包含的内容：

| 区域     | 现在                                                                                                                        | 以后             |
| -------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 会话     | 列表、新建、切换、重命名、带二次确认的删除、按标题搜索、运行状态                                                            |                  |
| 消息记录 | 流式 Markdown、带高亮和复制的代码块、思考过程、带参数、结果和状态的工具调用、错误、用量、附带的图片、较早消息被摘要处的标记 | 工具结果中的图片 |
| 输入框   | 多行输入、发送和停止、模型选择器、选择或粘贴的图片、运行期间的输入、开关控制的思考级别                                      | 图片以外的文件   |
| 审批     | 输入框上方的提示：Host 对调用的说明、以文本显示的参数、允许、本次对话中都允许、不允许、等到何时。也可以是应用自己的卡片     |                  |
| 设置     | Provider、Key、连接测试、模型、默认模型                                                                                     |                  |
| 插槽     | 应用在空对话里、每个回答下方和标题栏中的内容，以及发送自己文字的建议按钮                                                    |                  |

Pi Web 的文件浏览器、Git 视图、终端和插件管理依赖服务端和文件系统，在这里没有对应物。

**不可信内容。** 消息记录显示的内容由模型写出，或来自工具读取的网页。它们都不会变成标记：

- Markdown 被解析成一棵树，再用渲染器自己选择的元素绘制。不使用 `innerHTML`。回复中的原始 HTML 按文本原样显示。
- 只有绝对的 `http`、`https` 或 `mailto` 地址才会成为链接，并带着 `noopener noreferrer` 在新标签页打开。
  其他任何链接，包括 `javascript:`、`data:`，以及会相对于应用自身页面解析的相对地址，都只留下文字，不生成链接。
- 远程图片只从 `media.allowedOrigins` 中的来源加载，且不带 referrer。其余的显示为链接，
  因为加载一个图片地址会把地址里的内容告诉它的服务器。内联的 PNG、JPEG、GIF 和 WebP 图片会被绘制。
  内联 SVG 不会，因为它可以携带脚本和远程引用。
- 工具参数和工具结果以预格式化文本显示，从不作为 Markdown 解析。
- 嵌套在固定深度处停止，恶意文本无法耗尽调用栈。

应用提供的渲染器拿到的是同样不可信的值，它也必须把这些值当作文本写入。

**长对话。** 消息记录先绘制最新的 60 条消息，更早的按需加入，并保持读者所在的位置。
浏览器会跳过屏幕外消息的布局（`content-visibility`）。视图跟随新输出，直到读者滚动离开，
这时会出现一个回到最新消息的按钮。

### 12.3 可选：基于 A2UI 的生成式 UI

_默认关闭。在 v0.5 中实现：[路线图](./roadmap.zh-CN.md#v05-基于-a2ui-的生成式-ui)里有实测数据，以及与方案的差异。_

[A2UI](https://a2ui.org) 是一个用于生成式 UI 的开放协议。模型不写标记，也不写代码。
它描述一个 _surface_，由应用允许使用的 _组件目录_ 中的组件构成，再由渲染器用真正的组件把它画出来。
用户在 surface 上的操作以消息的形式回到 Agent。

A2UI 改变了要求模型产出的内容，也增加了一条信任边界。
所以它是一项由接入方在两端分别开启的能力，每一端在没有要求时都是关闭的：

```ts
// 创建 Host 的地方：页面，或者扩展的 Service Worker。
import { createA2uiFormat } from "@pi-web-harness/a2ui/host";

const harness = createWebHarness({
  // ...
  responseFormats: [createA2uiFormat()],
});
```

```tsx
// 绘制对话的地方。
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";

const a2ui = createA2uiRenderer({
  media: { allowedOrigins: ["https://images.example.com"] },
});

<Chat client={harness.client} a2ui={a2ui} />;
```

使用 `mountChat` 或自定义元素的页面，从 `@pi-web-harness/chat/a2ui` 取得渲染器，它基于该包自带的 React 构建。

- **在 Host 端**，这个格式把自己的指令加进系统提示词，并读取回答。没有它，Host 什么都不加，什么都不读。
- **在对话端**，渲染器随每次 `run.start` 说明自己能绘制哪些组件目录。
  没有它，客户端什么都不说，Host 即使配置了这个格式，也不会在那次运行中使用 A2UI。

两端都没有开启的应用不会带上任何 A2UI 代码。构建出的示例会接受这项检查。

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as 带 A2UI 渲染器的对话应用
  participant H as Runtime Host
  participant X as Host 中的 A2UI 格式
  participant M as 模型端点
  R->>H: run.start，附带该客户端能绘制的组件目录
  H->>X: 开始这次运行
  X-->>H: 针对这些目录的指令
  H->>M: 请求
  M-->>H: 带有界面块的文本，流式返回
  H->>X: 到达的文本
  X-->>H: 文本片段，以及每个完整块校验后的消息
  H-)R: 携带 a2ui 片段的消息事件
  R->>R: 在块所在的位置绘制 surface
  U->>R: 点击 surface 上的按钮
  R->>H: run.start，输入是这条 A2UI 动作
  H->>M: 下一回合，把动作描述为用户的这一回合
```

**Host 的接缝。** `runtime-host` 了解的是响应格式，而不是 A2UI：

```ts
interface ResponseFormat {
  id: string; // "a2ui"
  info?: { version: string; catalogIds: string[] }; // `hello` 报告的内容
  // 每次运行调用一次，传入客户端能绘制的内容。返回空表示纯文本。
  begin(capabilities: unknown): ResponseFormatRun | undefined;
  // 把结构化输入变成文本：给模型的，和给消息记录的。
  describeInput?(
    input: StructuredInput,
  ): { model: string; shown: string } | undefined;
}

interface ResponseFormatRun {
  systemPrompt: string; // 只为这次运行追加
  feed(text: string): Part[]; // 输入一个文本块新增的部分，输出已完整的片段
  close(): Part[]; // 这个文本块结束了
  rejected?(): string | undefined; // 一条消息结束后要告诉模型的内容
}
```

Host 把回答中每个文本块新增的部分交给格式，并用返回的片段取代这段文本存储下来。
模型自己的历史保留它写下的原文。每条助手消息结束后，Host 会调用 `rejected()`。
如果格式拒绝了什么，原因会作为下一回合发给模型，一次运行最多两次。
这一回合存在于模型的历史中，不出现在消息记录里。

**块是怎样被读取的。** 模型把界面写在一对标签之间，用 A2UI Agent SDK 的紧凑写法，或者直接用 A2UI JSON。
格式让普通文本直接通过，把可能是标签开头的文本暂时留住，并在收到结束标签后编译整个块。
每个块都针对一份属于它自己的状态来编译，所以要么整体被接受，要么完全不被接受。
被接受的块成为一个 `a2ui` 片段。被拒绝的块不会在回答中留下任何东西。

- **是片段，不是旁路。** 校验后的消息按顺序作为助手消息的片段存进会话。
  刷新或重连之后，同样的 surface 会像文本一样从这些片段中画出来。
- **每个块独立存在。** 渲染器为每个片段维护一个 A2UI 消息处理器。
  之后的回答绘制新的 surface，不能改动之前的。用户在 surface 中输入但没有提交的内容，只存在于那个客户端里。
- **一次动作就是一次运行。** 点击按钮会启动一次运行，输入就是这条 A2UI 动作。
  Host 按规范的 schema 检查它，把被点击的内容作为数据告诉模型，消息记录里显示的是 surface 为这个动作给出的 `userMessage`。
  它和任何 `run.start` 一样带有 `requestId`，对话应用一次只发送一个请求，所以双击也只产生一次运行。
  运行进行中时，surface 不会启动新的运行。
- **只有一个包了解 A2UI。** `runtime-host` 和 `ui-react` 各定义了一份小小的约定，由 `a2ui` 同时实现两者。

生成的界面是模型输出，而模型可能读过一个试图操纵它的页面。下面这些规则写在代码里，不依赖模型守规矩：

| 风险                                                 | 规则                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| surface 加载一个会把数据带出去的图片、视频或音频地址 | 渲染器用自己的实现替换了目录中的媒体组件。只有来源在应用的允许列表中时才会加载地址，否则只显示主机名。                         |
| 模型被教会向外访问                                   | 默认情况下，Host 不向模型介绍媒体组件和 `Icon`。块里用到模型没有被给予的组件，就会被拒绝。                                     |
| 按钮打开一个由模型选定的链接                         | `openUrl` 不打开任何东西。它只在用户正在操作时、只针对 `http` 和 `https`，把地址显示在一个链接旁边。由用户点击链接，或者取消。 |
| surface 模仿应用本身，或索要机密                     | surface 绘制在消息记录内部，带有标明“生成的界面”的边框                                                                         |
| surface 非常庞大                                     | Host 限制每个 surface 的组件数量、每个块的大小，以及每条回答中的 A2UI 消息数量                                                 |
| 动作触发了实际操作                                   | 动作只会成为一次运行的输入，并经过校验和大小限制。那次运行中的工具调用与其他调用适用同样的策略。                               |
| 渲染器在某个 surface 上出错                          | 错误被限制在该 surface 的边框内，边框中会说明它无法显示                                                                        |

尚未实现：可以被之后的回合更新的 surface、在块到达过程中绘制 surface、A2UI 1.0 的函数调用消息，
以及 MCP 工具结果中的 A2UI。

## 13. 安全模型

**信任边界。**

| 边界                  | 规则                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 客户端到 Host         | 命令在分发前经过校验。客户端只能做协议允许的事。                                                                                                                         |
| 客户端到任务          | 客户端只能指定任务名并提供输入。提示词、工具和模型都来自 Host 中的代码，并且在这一切运行之前先校验 `inputSchema`。                                                       |
| 客户端到凭证          | 客户端可以替换或清除密钥，也可以询问密钥是否存在。没有任何命令或事件会把密钥带回来。                                                                                     |
| 网页到扩展 Host       | 除非扩展开启 `contentClients`，只有扩展自身的页面可以作为客户端连接。网页无法访问 Host。内容脚本只有在扩展开启了 `contentTools` 或 `contentClients` 时才能访问。         |
| 模型输出到工具        | 工具参数来自模型，不可信。Schema 由 pi-agent-core 校验，`beforeToolCall` 可以否决，策略可以拒绝一次调用或把它交给用户决定。工具在据此行动之前要自己检查参数。            |
| 工具结果到模型        | 工具返回的页面内容是数据，其中可能包含试图指挥模型的文字。有副作用的工具需要一套不依赖模型守规矩的策略。                                                                 |
| 内容脚本到 Host       | 内容脚本运行在页面能够影响的进程里。它的工具 Port 只接受提供工具，收不到任何会话和设置。它提供的工具默认会询问用户。                                                     |
| 作为客户端的内容脚本  | 默认关闭。开启 `contentClients` 后，它在自己的 Port 上作为客户端，会被拒绝 `refuse` 列出的命令，默认是对提供方、密钥和默认模型的修改。攻破了渲染进程的网页能做其余的事。 |
| 工具描述到模型        | 被提供的工具和 MCP 工具的描述写在 Host 之外，并由模型读取。只添加你愿意让它们对模型说话的内容脚本和服务器。                                                              |
| MCP 服务器到 Host     | 服务器能看到用户允许的那些调用的参数，看不到对话的其他内容。它的令牌在代码中设置，留在 Host 里，没有任何命令会返回它。不跟随重定向，所以令牌不会被带到另一台主机。       |
| 用户到工具调用        | 审批提示把 Host 对调用的说明和参数都作为文本显示。无论由谁绘制，一次已经在路上的点击或按键都无法回答它。时间上限只能带来拒绝。                                           |
| 摘要到模型            | 长会话的摘要由模型根据会话里的一切内容写成，包括工具返回的文本。模型被要求不执行其中的任何指令，这是一个请求，不是保证。UI 把摘要作为文本显示。                          |
| 附带的图片到页面      | 输入只接受 PNG、JPEG、GIF 和 WebP，到达时检查一次，读回时再检查一次。对话界面用 `<img>` 绘制，它不会执行脚本。数量和大小由 Host 限制。                                   |
| 被中断的工具调用      | 结果未知的调用，Harness 绝不会再次发起。继续之前每一个都需要用户的决定，模型重新发起的调用和其他调用一样要经过策略。                                                     |
| 标签页到 SharedWorker | 该源的每个页面都是 Worker 中 Host 的完整客户端，和页面内 Host 的情况一样。页面只能撤回它自己提供的工具。                                                                 |

协议会把工具调用的参数和结果带给客户端，面板把两者都当作纯文本显示。
它们分别是模型输出和页面内容，所以客户端不得把它们当作标记或指令来解释。
UI 层会再增加一条边界：从模型输出到渲染出的 UI。[12.2 节](#122-对话应用)说明了对话应用对它采用的规则，
12.3 节说明了为生成式 UI 规划的规则。

**凭证。** 固定绑定的凭证由应用提供，Harness 从不接触。
使用 Provider 注册表时，Harness 会存储用户的密钥，并遵守以下规则：

- 密钥通过 `credential.set` 写入，任何命令和事件都不会返回它。Host 和注册表两处都有测试断言这一点。
- 密钥在静态存储时是加密的。这让它不会出现在存储检查工具中，也不会出现在任何导出或复制数据库的结果里。
  它**无法**防范运行在同一个源中的脚本，这类脚本可以让 Harness 自己的代码去使用或解密密钥。
  它也无法防范能够读取浏览器配置文件的人，因为包装密钥同样存放在那里。
  口令模式能解决第二个问题，解决不了第一个。
- 密钥只会随发往它自己 Provider 端点的请求离开设备，或者交给应用用来替代 `fetch` 的那个函数。
- 配置中的 `headers` 不是机密。注册表拒绝在其中出现 `Authorization`、`X-Api-Key` 和 `Api-Key`，
  也拒绝内嵌了凭证的 base URL。
- 供应商在错误信息中回显的密钥，会在信息被存储或显示之前替换掉。

因此在网页目标上，保护密钥的仍然是页面自身的完整性，也就是它的内容安全策略（CSP）和它的依赖。
扩展把密钥放在扩展自己的源中，网页够不到那里。直连适用于密钥属于应用使用者本人的情况。

**静态数据。** 会话、记忆和 Provider 配置以未加密的形式存储在页面或扩展所在源的 IndexedDB 中。
其中包括工具参数和工具结果（后者可能引用了工具读取过的页面内容）、用户附带的图片，以及长会话的摘要。
能访问浏览器配置文件，就能访问这些数据。密钥的加密方式如上所述。
用户“在本次对话中允许”过什么，完全不会被存储。
`session.delete` 会从数据库中删除会话的记录，但管不到浏览器可能保存在别处的副本，例如配置文件的备份。

**网络。** 对外请求只发往应用或用户配置的端点：模型请求、模型列表查询、连接测试，以及应用列出的 MCP 服务器。
连接测试得不到响应时，会向同一个 URL 再发一次不带密钥的请求，用来区分“被 CORS 拒绝”和“服务器不存在”。
Harness 没有任何遥测。[6.11 节](#611-追踪)的追踪钩子调用的是应用自己的代码，并且不携带内容。

这一切保护什么、防范谁、留下哪些缺口，都写在[威胁模型](./threat-model.zh-CN.md)里，
其中也包括持有密钥的页面应使用的内容安全策略。

## 14. 测试

| 层次       | 工具                                      | 覆盖内容                                                                                                                                                                                                                           |
| ---------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单元与契约 | Node 中的 Vitest、`fake-indexeddb`        | 准入、跨 Host 去重、取消、恢复、记忆、历史恢复、长回答的写入次数、丢失事件的客户端、会话分页、重命名与删除、任务及其进度、Port 准入、重连、每一步数据迁移、凭证保险库、Provider 注册表、连接测试的每一种原因、没有任何命令返回密钥 |
| 浏览器冒烟 | `playwright-core` 驱动本机安装的 Chromium | 端到端验证已构建的示例：工具往返、刷新后的持久化、对话应用中的工具调用、结果和用量、会话搜索、重命名与删除、针对 SSE 夹具的 pi-ai 流式解析、带 Service Worker 的 MV3 面板、两种目标上的模型直连，以及下面列出的对话应用自身的保证  |
| 构建产物   | `scripts/check-bundle.mjs`                | `@pi-web-harness/chat` 的三个按需加载的代码块、React 示例中只有一份 React、没有要求 A2UI 的构建中不含 A2UI 代码、没有要求 MCP 的页面中不含 MCP 代码，以及内容脚本保持小巧且不带会话或设置的客户端                                  |

生成式界面在三个层面上测试。Host 的测试使用一个小到可以一眼读完的响应格式，这样测的是接缝本身，而不是 A2UI。
A2UI 格式的测试用真实的 SDK 处理在每个位置被切开的文本。
浏览器测试用脚本化的模型驱动构建好的示例：网页端覆盖表单、动作、不合法的块、刷新、链接、媒体和没有渲染器时的请求，
扩展端覆盖 Service Worker 和重新连接的面板。

工具同样在三个层面上测试。Host 的测试覆盖每一种策略、询问及两种回答、询问期间的取消、结果的上限、
失败或迟到的工具来源，以及客户端撤回或始终不回答的被提供工具。
适配器的测试通过内容脚本 Port 发送每一类命令，检查调用被发往哪里，并用 `chrome` 的替身驱动内容脚本一侧。
MCP 客户端对着一个藏在 `fetch` 后面的服务器测试。
浏览器测试在工具页面上询问、拒绝和允许，运行一个由页面提供的工具和一个 MCP 测试替身的工具，
并在扩展中，在面板询问之后通过内容脚本读取页面。
在示例的工具站上，它使用该页面提供的工具：读取不经询问直接运行；替换输入时，确认框写明是哪个输入框以及改动的大小；
拒绝之后输入保持原样；允许之后页面提供撤销；打开另一个工具，以及用其他选项运行工具；刷新后这些都还在；
然后在两种主题下用 axe 检查整个页面，并在没有任何例外的策略下再运行一次。

作为客户端的内容脚本同样在两端测试。适配器的测试检查：`contentClients` 关闭时它被拒绝，在页面 Port 上
永远被拒绝；它可以发送哪些命令，默认和按配置会被拒绝哪些；它收到哪些事件；以及它会等隐藏的网页
重新显示，并在扩展不在后停止。在浏览器里，示例的网页聊天运行在一个没有任何例外的策略之下：它在审批之后
发起一次读取网页的运行，重新加载后找回自己的会话，没有报告任何违规，侧边栏也列出了同一个会话。
网页自己的脚本记录下：捕获阶段的监听器看得到按键，冒泡阶段的看不到。

v0.7 的生命周期工作也用同样的方式测试。Host 的测试覆盖两种模式下运行期间的输入、带决定和不带决定的恢复、
在运行开始时和运行中途超出窗口的会话、失败的摘要，以及图片从请求到存储再读回。
SharedWorker 适配器在真实的 `MessageChannel` 上测试，配合一个能让页面“消失”的 Web Locks 替身。
扩展适配器的保活用假定时器测试。在浏览器中：一个标签页发起的运行在该标签页关闭后完成；
被中断的运行通过对话界面继续；图片被选择、发送，并在严格的内容安全策略下绘制出来；
对话被摘要，标记出现在界面上。`e2e/lifetime.mjs` 是一次测量而不是测试：
它自己启动一个浏览器，不挂任何调试连接，报告运行能否在侧边栏关闭后存活。

Node 22 没有 `navigator.locks`，所以网页适配器的测试会装入一个遵循相同 `ifAvailable` 约定的替身。
Node 24 运行的是真实实现。CI 工作流被配置为两者都跑。

需要模型说出特定内容的测试使用一个脚本化模型（`packages/runtime-host/test/scripted-model.ts`）：
它按顺序给出事先交给它的回复，并记录每一次请求。测试就是靠它读出取消一次运行之后下一次请求带了什么。

有两个夹具充当模型端点，都不需要网络：

- 单元测试中，`test/fixtures/openai-endpoint.ts` 是一个以 `fetch` 函数形式存在的 OpenAI 兼容端点。
  真实的 pi-ai 客户端与它通信，它还可以切换成浏览器会遇到的各种失败。
- 浏览器冒烟测试中，`e2e/model-endpoint.mjs` 在自己的端口上提供同样的 API，
  所以页面看到的是另一个源，CORS 真实生效。它按路径决定行为：带 CORS 响应头、不带、始终返回 429，
  或者返回一个网页而不是 API。

冒烟测试会通过设置界面添加一个 Provider，测试它，选择它的模型，并完成一次用到工具的运行，
网页示例和扩展各做一遍。它读取页面的数据库，确认密钥没有以明文存储。
它还在浏览器自己的网络栈上逐一验证连接测试可能给出的每种原因，包括一个以严格内容安全策略提供的页面。

有一步无法自动化：Chrome 的权限提示。冒烟测试记录对 `chrome.permissions.request` 的调用，
并检查它只指定了所填写的那个主机。授权本身来自测试用的清单副本。

网关夹具在浏览器中拦截请求并重放 OpenAI 风格的 SSE，网关这条路径也以同样的方式得到覆盖。

对话应用在两个层面测试。在 Node 中，把它的组成部分渲染成标记：Markdown 渲染器如何处理恶意输入、
消息记录如何把工具调用与结果配对并对长会话分窗，以及文案目录的规则。
在浏览器中，冒烟测试检查只有浏览器才能呈现的东西：

- 不使用框架的页面用一次调用挂载对话应用，完成一次使用工具的运行，为该工具绘制自己的卡片，
  并通过句柄驱动对话应用。另一个页面用自定义元素做同样的事。
- 双向的样式隔离。在一个样式表攻击所有元素的页面上，对话应用每个元素的计算样式保持不变；
  带有对话应用类名的页面元素，在挂载与不挂载对话应用时外观相同。
- 两种嵌入方式都运行在没有任何例外的内容安全策略之下，且没有违规报告。
- 只用键盘完成整个流程，包括焦点的去向。
- 用 axe-core 对每个视图、两种主题做无障碍检查。检查会断言它确实进入了 shadow root。
- 消息记录跟随输出，直到读者滚动离开。

发布出去的东西按发布时的样子测试。`scripts/check-packages.mjs` 打包每个包，把压缩包安装到工作区之外的项目里，
在那里对每个入口做类型检查（不跳过库自身的类型），并在 Node 中加载每个入口。
`scripts/api-report.mjs` 把每个包的公开 API 写入 [docs/api](./api)，构建产物与这些文件不一致时 CI 会失败，
所以 API 的变化就是评审者能看到的变化。包体积检查会报告每个包 gzip 后的体积，哪个改动让包变大，一眼就能看到。

[versioning.zh-CN.md](./versioning.zh-CN.md) 对较新 Host 所做的承诺，在做出判断的地方测试：
守卫函数接受带有未知类型片段的消息，丢弃未知类型的事件，消息记录绘制它认识的部分。

评审在生命周期代码中发现的每个缺陷都有一个在原代码上会失败的测试：随 Host 一起丢失的输入、
同一条输入被准入两次、写到一半失败的写入、停止之后的输入、同时到达的两条输入或两次继续、
因后一次失败而丢失的摘要，以及只是被询问过的调用被算作可能已执行。

浏览器测试的严格页面还要求 Trusted Types：聊天应用不允许任何策略，带生成式界面的页面允许一个，即 `lit-html`。

`e2e/firefox-smoke.mjs` 在 Firefox 中运行同样的 Web 检查，以及示例扩展的 Firefox 构建
（Manifest V2 和 V3，各自作为临时附加组件安装）。Playwright 通过 WebDriver BiDi 驱动原版
Firefox，而 BiDi 打不开扩展自身的页面，所以扩展通过网页里的聊天来检查，外加一次没有客户端
观看的一分钟运行。测试驱动在 Firefox 中表现不同的地方，由 `e2e/firefox-driver.mjs` 弥补，
并说明原因。

`e2e/bench-sessions.mjs` 和 `e2e/lifetime.mjs` 一样是测量：它往一个会话里填入最多 50,000 条消息，
并报告页面加载、切换会话和一次运行各需要多久。数据见[路线图](./roadmap.zh-CN.md#v10-加固与发布)。

## 15. 已知限制

这些是当前设计的固有特性，不是需要逐个修补的缺陷。每一条都对应
[roadmap.zh-CN.md](./roadmap.zh-CN.md) 中的一个里程碑。

| 限制                                                           | 影响                                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 协议只能存储 API 密钥                                          | 提供 OAuth 的 Provider 还无法登录                                                                                      |
| 口令模式没有协议和 UI                                          | 口令要由应用自己询问，而且 Service Worker 每次重启后都需要再次提供                                                     |
| `ProviderSettings` 不提供内置 Provider                         | 需要通过 `client.providers.put` 启用                                                                                   |
| 客户端库添加的请求头无法关闭                                   | CORS 策略拒绝这些请求头的端点，网页目标无法访问                                                                        |
| 未知的模型上限采用固定的默认值                                 | 小模型上的长对话会在供应商一侧失败；在用户说明上限之前，长回复会停在 4,096 个 token                                    |
| 带模型的连接测试是一次真实请求                                 | 会消耗少量 token                                                                                                       |
| 丢失的事件要等下一个事件到达才会被发现                         | 如果丢的是运行的最后一个事件，客户端会一直显示运行中，直到重新加载会话                                                 |
| 不持有运行的标签页从存储重新同步                               | 丢失事件后它最多会落后一秒，直到所有者下一次写入                                                                       |
| 另一个 Host 正在运行某个会话时，本 Host 无法重命名或删除它     | 在另一个标签页中该命令以 `SESSION_BUSY` 失败                                                                           |
| `session.get` 返回全部消息                                     | 很长的会话在打开时会被整个加载和发送。实测：50,000 条消息、40 MB，打开约三分之一秒                                     |
| 会话的记录从不压缩                                             | 存储会一直增长，直到用户删除会话。`storage.usage` 可以看到用量                                                         |
| 不能附带图片以外的文件                                         | 输入接受 PNG、JPEG、GIF 和 WebP。含图片的工具结果显示为 `[image]`。                                                    |
| 图片会随每次请求再次发送                                       | 直到它被摘要掉为止。不管供应商怎么计费，Host 的估算都按 1 200 个 token 算                                              |
| 每个标签页一个 Host 时，运行无法比它的标签页活得更久           | 浏览器支持时使用 SharedWorker Host。被中断的运行可以继续                                                               |
| 每个标签页一个 Host 时，运行期间的输入只在持有运行的标签页有效 | 另一个标签页得到 `SESSION_BUSY`                                                                                        |
| 请求的大小是估算出来的，不是数出来的                           | 如果某家供应商的 token 比估算假设的更小，请求仍可能被拒绝。可以调大预留量                                              |
| 对模型来说，摘要取代了它覆盖的内容                             | 摘要漏掉的细节还在屏幕上和存储里，但已不在模型面前                                                                     |
| Service Worker 的保活是用演示模型测量的                        | 一次 107 秒的运行，一个 Chrome 版本。真实的流和更长的运行没有测过                                                      |
| 对用户的询问不会比它的 Host 活得更久                           | 刷新运行 Agent 的页面会中断运行。该调用被记为未执行，“本次对话中允许”的内容也会重新询问                                |
| 扩展一次只有一个页面的工具                                     | 即运行开始时位于前台的标签页。运行不会跟着用户切到另一个标签页。                                                       |
| 网页里的聊天是那个网页的一部分                                 | 网页的捕获阶段监听器能看到键入的内容，被攻破的渲染进程能使用这个客户端。框架隔离得更好。                               |
| MCP 服务器在代码中设置，使用固定的令牌                         | 没有 OAuth 登录，没有用户添加的服务器，没有资源和提示词                                                                |
| 任务既不记录也不去重                                           | Worker 中途停止时调用方只能再调用一次，也就是第二次模型调用                                                            |
| 文案目录自带两种语言                                           | 英文和简体中文。应用传入全部文案即可添加另一种语言                                                                     |
| 会话搜索只在浏览器中匹配标题                                   | 它会先加载列表的其余部分，并且不搜索消息内容                                                                           |
| 消息记录是分窗加载，不是虚拟化                                 | 先绘制最新的 60 条消息。一次显示上千条时，速度与条数成正比                                                             |
| Markdown 只支持一个子集                                        | 没有脚注、任务列表、数学公式和 HTML。代码高亮只识别注释、字符串、数字和关键字，不区分各语言                            |
| 浮动窗口相对视口定位                                           | 带 transform 或 filter 的祖先元素会截住它。请把浮动对话挂载在 body 末尾附近                                            |
| 对话应用无法在服务端绘制                                       | 它需要 shadow root。在浏览器中运行之前，`Chat` 渲染的是一个空元素                                                      |
| 生成的 surface 不能被之后的回答改动                            | 每条回答都绘制一个新的 surface                                                                                         |
| surface 在它的块完整之后才出现                                 | 块到达的过程中什么都不绘制                                                                                             |
| 生成式界面只用脚本化的模型测试过                               | 某个具体模型写出合法块的可靠程度尚不清楚                                                                               |
| 运行没有轮数或 token 上限                                      | 由用户停止。应用可以在 `beforeToolCall` 和 `onTrace` 中计数并拒绝                                                      |
| 只测试过 Chrome 和 Firefox                                     | Safari 在 [compatibility.zh-CN.md](./compatibility.zh-CN.md#浏览器) 中做了书面评估。Firefox 的侧栏和选项页没有被驱动过 |
| 尚未发布过任何版本                                             | 发布流程和 [versioning.zh-CN.md](./versioning.zh-CN.md) 的升级规则还没有经历过真实的发布                               |
