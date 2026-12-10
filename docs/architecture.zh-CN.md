# 架构

[English](./architecture.md) · **简体中文**

本文描述 Pi Web Harness 当前的实际状态，即 v0.1 加上 v0.2 里程碑新增的模型直连：
有哪些部分、它们如何通信、靠哪些规则保持一致。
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
    UI["UI：@pi-web/ui-react 或自行实现"]
    HostTools["Host 工具"]
  end
  UI --> Client["@pi-web/client"]
  Client -->|ClientTransport| Adapter["@pi-web/adapter-web 或 @pi-web/adapter-webextension"]
  Adapter --> Host["@pi-web/runtime-host"]
  HostTools --> Host
  Host --> Agent["pi-agent-core Agent"]
  Host --> Store[("@pi-web/persistence")]
  Host -->|"用哪个模型"| Binding["@pi-web/model-pi-ai"]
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
  subscribe(listener: (event: SessionEvent) => void): () => void;
}
```

Runtime Host 直接实现这个接口。适配器要么把 Host 原样交给客户端，要么在中间放一条通道，并在另一端实现这个接口。

## 3. 包

| 包                     | 依赖                                                    | 职责                                                                            |
| ---------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `protocol`             | 无                                                      | 领域类型、命令、事件、`HarnessError`、运行时类型守卫                            |
| `client`               | `protocol`                                              | 基于 `ClientTransport` 的公开 SDK 接口                                          |
| `persistence`          | `protocol`、`idb`                                       | `Store` 接口及其 IndexedDB 和内存实现、数据迁移、凭证保险库                     |
| `runtime-host`         | `protocol`、`persistence`、`pi-agent-core`、`pi-schema` | 命令分发、运行准入与所有权、事件发布、任务、模型解析器接缝                      |
| `model-pi-ai`          | `protocol`、`persistence`、`pi-ai`                      | Provider 注册表及其连接测试、端点类型、固定 pi-ai 模型的绑定、演示模型          |
| `adapter-web`          | `client`、`persistence`、`protocol`、`runtime-host`     | 页面内 Host，以及跨标签页的事件中继和取消路由                                   |
| `adapter-webextension` | `client`、`persistence`、`protocol`、`runtime-host`     | Service Worker Host、Port 线上格式、自动重连的页面客户端、主机权限辅助函数      |
| `ui-react`             | `client`、`protocol`、React（peer）                     | `useSession`、`useProviders`、`useModels`、`SessionPanel` 和 `ProviderSettings` |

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
  model["model-pi-ai"] --> protocol
  model --> persistence
```

依赖规则是有意为之的，应当一直保持：

- `protocol` 不依赖任何东西。它是两半唯一共享的包。
- `client` 和 `ui-react` 从不导入 Host 或存储。因此扩展页面的 UI 包中不含 Agent 运行时。
- 只有 `runtime-host` 导入 `pi-agent-core`，只有 `model-pi-ai` 导入 `pi-ai`。上游 API 的变化只会落在这两个包里。
  `runtime-host` 还导入了 `pi-schema`，也就是 pi-agent-core 用来校验工具参数的校验器，用于检查任务的输入和输出。
- `runtime-host` 不依赖 `model-pi-ai`。Host 接收一个模型绑定，或者一个按每次运行给出绑定的解析器，
  并不知道它们是怎么来的。`model-pi-ai` 中的注册表在结构上符合 Host 的接口，但不导入这些接口。
- 适配器只做装配，不包含 Agent 逻辑。

每个包从 `src/index.ts` 暴露 API，该文件只做重新导出。在工作区内，`exports` 指向 TypeScript 源码，
开发期间无需构建。发布时由 `publishConfig.exports` 指向 `dist`。

UI 层还规划了两个包：`chat` 和 `a2ui`，见第 12 节。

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

`createWebHarness` 在页面内构建一个 Host。每个打开相同 `databaseName` 的标签页，
都会在同一个 IndexedDB 数据库上得到自己的 Host，因此各标签页是对等的。

- **事件。** Host 把快照发布给自己的监听者，同时发布到
  `BroadcastChannel("pi-web/v1/<databaseName>")`。每个适配器把从通道收到的内容转发给本地监听者，
  所以一个标签页能看到另一个标签页持有的运行。
- **所有权。** 接纳某次运行的 Host 持有它的 Web Lock。只要那个标签页还在，其他 Host 就拿不到这把锁。
- **取消。** `run.cancel` 先发给本地 Host。如果 Host 返回 `NOT_OWNER`，适配器会在通道上发出取消请求，
  并等待所有者确认。5 秒内没有确认，调用以 `OWNER_UNAVAILABLE` 失败。

适配器需要 `navigator.locks`，而它只在安全上下文中可用。没有它时适配器拒绝启动（`WEB_LOCKS_REQUIRED`）。

运行与持有它的标签页共存亡。关闭该标签页会中断运行，其他标签页看到的状态是 `interrupted`。

### 4.2 浏览器扩展

```mermaid
flowchart LR
  subgraph Pages["扩展页面"]
    UI["UI"] --> EC["connectExtensionClient()"]
  end
  subgraph SW["Service Worker"]
    BG["startExtensionHost()"] --> H["Runtime Host"]
    H --> T["使用 chrome.* API 的工具"]
  end
  EC <-->|"runtime.Port，名称为 @pi-web/harness/v1"| BG
  H <--> DB[("IndexedDB，扩展源")]
  H -->|fetch| P["模型端点"]
  CS["内容脚本"] -.->|拒绝| BG
```

扩展页面指侧边栏、弹出窗口或选项页。`startExtensionHost` 在 Service Worker 顶层调用。
它必须同步注册 `chrome.runtime.onConnect`，因为 Chrome 正是靠它在页面连接时启动 Worker。

- **准入。** Host 只接受满足以下条件的 Port：带有 Harness 的 Port 名称，发送方是本扩展，
  且发送方 URL 位于扩展自身根路径之下。内容脚本会在挂接任何处理函数之前被断开。
- **线上格式。** 页面发送 `{ type: "request", id, command }`。Host 回复
  `{ type: "result", id, value }` 或 `{ type: "failure", id, code, message }`，
  并推送 `{ type: "event", event }`。
- **重连。** `connectExtensionClient` 会重新打开断开的 Port，退避间隔从 100 毫秒到 5 秒。
  未完成的请求以 `DISCONNECTED` 失败，不会重发，因为请求可能在 Port 断开之前已经提交。
  重连后，客户端会为每个已订阅的会话重新加载快照。
- **在 Worker 内。** `startExtensionHost` 还会返回一个不经过 Port、直接绑定到 Host 的 `client`。
  Worker 中自行发起工作的代码（比如右键菜单的处理函数）使用它。
- **访问端点。** 模型请求从 Worker 发出，Worker 需要每个端点的主机权限。
  页面如何请求权限见 [8.4 节](#84-访问端点)。

Service Worker 是唯一的 Host。如果 Chrome 在运行期间停止它，锁会随之释放，
下一个 Host 实例会把该运行标记为 `interrupted`。进行中的任务则直接丢失，调用方会看到 `DISCONNECTED`。

## 5. 协议

协议第 1 版有意保持精简。

**命令。** 每条命令的形式都是 `{ v: 1, type, ... }`：

| 类型               | 字段                                              | 结果                 |
| ------------------ | ------------------------------------------------- | -------------------- |
| `session.create`   |                                                   | `Session`            |
| `session.get`      | `sessionId`                                       | `Session`            |
| `session.list`     |                                                   | `Session[]`          |
| `run.start`        | `sessionId`、`requestId`、`input`，可选的 `model` | `{ id }`             |
| `run.cancel`       | `runId`                                           | `null`               |
| `memory.put`       | `entry`                                           | `null`               |
| `memory.search`    | `scope`、`query`、`tags`                          | `MemoryEntry[]`      |
| `memory.delete`    | `scope`、`id`                                     | `null`               |
| `task.list`        |                                                   | `TaskInfo[]`         |
| `task.run`         | `id`、`name`、`input`                             | `TaskResult`         |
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

三条 `task` 命令见[第 11 节](#11-任务)，`provider`、`credential` 和 `model` 命令见[第 8 节](#8-模型)。
没有任何命令会返回已存储的密钥。在只运行一个固定模型的 Host 上，`model.list` 返回空列表，
`model.default` 返回 `null`，管理 Provider 的命令以 `PROVIDERS_UNAVAILABLE` 失败。

**事件。** 只有一种事件，即完整快照：

```ts
interface SessionEvent {
  kind: "snapshot";
  sessionId: string;
  sequence: number;
  snapshot: Session; // { id, sequence, messages, run, model? }
}
```

`sequence` 在会话每次写入时加一。客户端记录见过的最大序号，丢弃更旧的事件，
所以迟到或重复的快照不会造成影响。由于每个事件都是完整状态，错过事件的客户端只需要最新的一个。

**校验。** 两个方向都在边界处检查。Host 拒绝任何格式不正确的 `Command`（`INVALID_COMMAND`）。
客户端拒绝与命令约定不符的响应（`BAD_RESPONSE`）。

**错误。** 失败以带有稳定 `code` 的 `HarnessError` 跨越边界：

| 错误码                  | 抛出方       | 含义                                                        |
| ----------------------- | ------------ | ----------------------------------------------------------- |
| `INVALID_COMMAND`       | Host         | 命令未通过校验                                              |
| `SESSION_NOT_FOUND`     | 存储         | 会话不存在                                                  |
| `SESSION_BUSY`          | Host         | 会话已有正在进行的运行                                      |
| `REQUEST_CONFLICT`      | Host         | 同一个 `requestId` 被用于不同的输入，或任务调用 id 已被占用 |
| `RUN_NOT_FOUND`         | Host         | `run.cancel` 指定的运行不存在                               |
| `NOT_OWNER`             | Host         | 该运行由另一个 Host 持有                                    |
| `LOCK_BUSY`             | Host         | 无法获取新运行的锁                                          |
| `HOST_CLOSED`           | Host         | Host 已被销毁                                               |
| `TASK_NOT_FOUND`        | Host         | 没有这个名字的任务                                          |
| `INVALID_TASK`          | Host         | 任务定义或它生成的请求无法使用                              |
| `INVALID_TASK_INPUT`    | Host         | 输入不符合任务的 `inputSchema`                              |
| `INVALID_TASK_OUTPUT`   | Host         | 模型给出的结果不符合输出 Schema                             |
| `TASK_TURN_LIMIT`       | Host         | 循环模式的任务没有在 `maxTurns` 之内完成                    |
| `TASK_FAILED`           | Host         | `prepare` 抛出了异常，或 Provider 调用失败                  |
| `TASK_CANCELLED`        | Host、客户端 | 这次调用被取消                                              |
| `INVALID_OPTIONS`       | Host         | 没有给 Host 模型来源，或者给了两个                          |
| `MODEL_REQUIRED`        | 注册表       | 没有指定模型，也没有默认模型和后备模型                      |
| `MODEL_NOT_FOUND`       | Host、注册表 | 指定的模型不存在，或者 Host 只运行一个固定模型              |
| `PROVIDER_NOT_FOUND`    | 注册表       | 没有这个 id 的 Provider                                     |
| `INVALID_PROVIDER`      | 注册表       | 这个 Host 用不了的配置，或者会暴露机密的配置                |
| `PROVIDERS_UNAVAILABLE` | Host         | Host 没有 Provider 注册表                                   |
| `MODEL_LIST_FAILED`     | 注册表       | 无法向端点查询它的模型                                      |
| `VAULT_LOCKED`          | 保险库       | 口令缺失或错误                                              |
| `VAULT_UNREADABLE`      | 保险库       | 已存储的凭证无法解密                                        |
| `BAD_RESPONSE`          | 客户端       | Host 返回了不符合预期的结构                                 |
| `WEB_LOCKS_REQUIRED`    | 网页适配器   | 当前上下文没有 Web Locks                                    |
| `OWNER_UNAVAILABLE`     | 网页适配器   | 持有运行的标签页没有确认取消                                |
| `DISPOSED`              | 网页适配器   | Harness 已被销毁                                            |
| `DISCONNECTED`          | 扩展客户端   | 请求进行中时 Port 断开                                      |
| `HOST_ERROR`            | 扩展 Host    | 一个没有错误码的错误到达了 Port                             |

## 6. 运行生命周期

```mermaid
stateDiagram-v2
  [*] --> running: run.start 被接纳
  running --> completed: Agent 正常结束
  running --> failed: 供应商或循环出错
  running --> cancelled: 所有者中止了 Agent
  running --> interrupted: 所有者消失，另一个 Host 拿到了锁
  completed --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

一个会话同一时间最多有一次运行。已结束的运行会作为 `run` 留在会话上，直到被下一次运行取代。

### 6.1 准入

`run.start` 是唯一需要小心处理的命令，因为它启动的工作要花钱，还可能产生副作用。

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
  H->>S: 单个事务内完成去重、忙碌检查、标记为运行中
  H-->>C: 运行 id
  H-)C: 快照
  H->>A: prompt(input)
  loop 每个回合
    A->>M: streamFn(model, context)
    M-->>A: token 与工具调用
    A->>H: 消息事件与工具事件
    H->>S: 写入快照
    H-)C: 快照
  end
  H->>S: 写入最终状态，成功时提交历史
  H-)C: 快照
  H->>H: 释放锁
```

准入事务以原子方式完成三件事：

1. **去重。** 如果 `requestId` 之前已被接纳，返回它当时创建的运行。如果输入不同，以 `REQUEST_CONFLICT` 失败。
2. **串行化。** 如果会话有正在进行的运行，以 `SESSION_BUSY` 失败。
3. **提交。** 记录请求，把运行设为 `running`，追加用户消息，并递增序号。

这使得 `run.start` 可以安全重试。调用方如果丢失了响应（例如遇到扩展重连），用相同的 `requestId` 再发一次，
会得到同一个运行。两个 Host 同时收到相同请求时，会对同一个运行达成一致，竞争失败的一方释放自己的锁。

模型在准入之前解析。因此模型不存在时命令直接被拒绝，什么都不会记录：没有用户消息，也没有运行。
重试的请求不会再解析一次，它的运行保持开始时用的模型，即使那个模型之后已被删除。
提交时还会把 `session.model` 设为这次运行使用的模型；运行使用 Host 自己的模型时则清除它。

### 6.2 所有权

锁以 `ifAvailable` 方式请求，所以获取时从不等待。它从准入之前一直持有到最后一次写入之后。
上下文消失时由浏览器释放它，整个设计正是建立在这一特性之上：不需要心跳，不需要租约过期，也不需要时钟。

在没有 Web Locks 的环境（例如某些测试环境）中，Host 退回到进程内的集合。
这对单个 Host 是正确的，对多个 Host 则不正确。

### 6.3 执行

Agent 运行期间，Host 监听它的事件，并在 `message_end`、`tool_execution_start`、`tool_execution_end`
时重写会话快照，`message_update` 则最多每 35 毫秒写一次。每次写入都会递增序号并发布快照。

每次写入都会先检查会话的当前运行是否仍是这一次。如果不是，写入会以 `NOT_OWNER` 被拒绝，
所以失去所有权的 Host 无法覆盖会话。

工具调用记录在运行上，状态先是 `running`，随后变为 `completed` 或 `failed`。

### 6.4 完成

`prompt` 返回后，Host 写入最终状态：

- 最后一条助手消息被中止时为 `cancelled`，
- Agent 或供应商报告错误时为 `failed`，
- 其他情况为 `completed`。

供应商的错误信息会被存储并显示，所以它先经过绑定上的 `redact`，把供应商可能回显的密钥去掉。

面向模型的历史（`transcript`）只在运行 `completed` 时提交。
失败或取消的运行会把可见消息留在快照中，但不会给模型下次看到的内容增加任何东西。

### 6.5 恢复

Host 的恢复是惰性的。每当读到一个运行状态为 `running` 的会话，它就尝试获取该运行的锁。
如果拿到了锁，说明所有者已经不在：运行变为 `interrupted`，仍处于 `running` 的工具调用变为 `unknown`。

`unknown` 是如实的说法。工具可能已经生效，也可能没有，Harness 无从得知。
它绝不会自行重新执行工具，由应用来决定。

### 6.6 取消

如果当前 Host 持有该运行，`run.cancel` 会中止 Agent。工具会收到中止信号，并应当响应它。
如果运行由另一个 Host 持有，命令以 `NOT_OWNER` 失败，网页适配器会把它转成一次路由取消（见 4.1 节）。

## 7. 持久化

`Store` 是一个很窄的接口：会话用 `create`、`get`、`list`、`update`，记忆用 `put`、`search`、`delete`，
另有三个小的键值存储，分别保存 Provider 配置、加密后的凭证和设置。
`update` 接收一个同步回调，并在同一个事务中完成读和写。第 6 节的每一条不变式都依赖这一点。

IndexedDB 实现目前是数据库版本 2：

| 存储          | 键                               | 值                                         | 起始版本 |
| ------------- | -------------------------------- | ------------------------------------------ | -------- |
| `sessions`    | `snapshot.id`                    | `SessionRecord`                            | 1        |
| `memory`      | `[scope, id]`，按 `scope` 建索引 | `MemoryEntry`                              | 1        |
| `providers`   | Provider id                      | `ProviderProfile`                          | 2        |
| `credentials` | Provider id                      | 一条加密后的凭证                           | 2        |
| `settings`    | 名称                             | 默认模型、端点列出的模型、保险库的密钥材料 | 2        |

`SessionRecord` 保存三样东西，各自面向不同的对象：

| 字段         | 面向   | 内容                                     |
| ------------ | ------ | ---------------------------------------- |
| `snapshot`   | 客户端 | UI 显示的内容：文本消息和运行状态        |
| `transcript` | 模型   | pi-agent-core 消息，在运行完成的边界提交 |
| `requests`   | 准入   | `requestId` 到 `runId` 的映射，用于幂等  |

把显示用的投影和模型历史分开是有意的。UI 得到稳定、经过校验的结构。
模型得到 Agent 产生的原样内容，包括 UI 不会渲染的部分。

**迁移。** 数据库结构是一个步骤列表。第 `n` 步在 IndexedDB 的升级事务中把数据库从版本 `n` 升到 `n + 1`，
任何旧版本的数据库都会执行它还没执行过的步骤。已发布的步骤绝不修改。
v0.1 的数据库打开后，会话和记忆完好无损，有一个测试专门构造这样的数据库来证明这一点。
另一个标签页中更新的构建请求升级时，已打开的连接会自行关闭而不是阻塞升级，那个标签页刷新后即可恢复工作。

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
}
```

调用方没有指定模型时 `ref` 为 undefined，解析器此时返回它的默认模型。

pi-ai 按需加载每种线上 API 的实现，所以在页面中，某种 API 的 SDK 会在首次使用时以独立的代码块到达。

### 8.1 Provider 注册表

`model-pi-ai` 中的 `createProviderRegistry` 是面向本项目核心场景的解析器：
用户添加一个 Provider，填入密钥，然后选择模型。
它同时实现了管理接口，Host 把 `provider.*`、`credential.*` 和 `model.*` 命令映射到这个接口上，
所以设置界面只是普通的客户端代码。

```ts
import { createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";

const store = createIndexedDBStore("my-app");
const harness = await createWebHarness({
  store,
  models: createProviderRegistry({ store, kinds: [openAICompatible] }),
});
```

**Provider 配置**是不含机密的设置，保存在存储中：

| 字段      | 含义                                                                       |
| --------- | -------------------------------------------------------------------------- |
| `id`      | 稳定的标识，创建时确定                                                     |
| `name`    | 用户给它起的名字                                                           |
| `kind`    | `openai-compatible`、`anthropic-compatible` 或 `builtin`                   |
| `baseUrl` | 端点地址，用于兼容类型                                                     |
| `headers` | 额外的请求头。每个客户端都能读到它们，所以注册表拒绝其中携带密钥的请求头。 |
| `models`  | 手动填写的模型，各项上限可选                                               |

Host 支持哪些类型由应用决定，这同时是一个体积上的决定：

- **端点类型**是一个模块：`@pi-web/model-pi-ai/openai-compatible` 或
  `@pi-web/model-pi-ai/anthropic-compatible`。它带来对应线上格式的 pi-ai API 实现，
  并且知道如何向端点查询模型列表。只有传给 `kinds` 的类型会进入打包产物。
  这对扩展的 Service Worker 影响最大，因为它无法按需加载代码，注册的每一种 API 都在它的包里。
- **内置 Provider** 是通过 `builtins` 传入的 pi-ai provider 工厂函数，例如 `openaiProvider`。
  它的配置使用工厂函数的 id，地址和模型目录由 provider 自带。

**模型。** 一个 Provider 的模型列表，是用户填写的与端点列出的两者合并，用户填写的字段优先。
端点列出的结果会保存在存储中，所以重启后不必再请求一次就能知道。
两种 API 都不返回模型的上限。没有人说明上限的模型，上下文窗口取 128,000 个 token，输出上限取 4,096。
窗口宁可偏大：真实的上限会由供应商报告出来，而窗口过小则会悄悄挤占回复的空间。
输出上限宁可偏小，因为请求的输出超过模型能力时，供应商会直接拒绝。

**选择模型。** `run.start` 可以指定 `model`。不指定时，注册表返回**默认模型**，
也就是用户通过 `model.setDefault` 设置的那个。没有指定模型的任务用的也是它。
还没有默认模型时，如果传入了 `fallback` 绑定，注册表就使用它，否则以 `MODEL_REQUIRED` 失败。
会话会把上一次运行的模型记录为 `session.model`，这样客户端可以让一段对话继续用它开始时的模型，
`SessionPanel` 就是这么做的。Host 自己不会这么做：没有指定模型的运行，得到的永远是默认模型。

**跨上下文。** 每个 Host 在共享的存储之上有自己的注册表。注册表每次解析都从存储读取配置，
所以另一个标签页新增或修改的 Provider 无需重启就能看到。
这类变化目前还没有事件。`ui-react` 会在页面重新获得焦点时重新加载列表。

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
Worker 把 `hasEndpointPermission` 作为 `canReach` 传给注册表，
连接测试正是靠它才能回答 `permission_required`。

哪些托管 API 接受来自浏览器的请求，会随时间变化。
[compatibility.zh-CN.md](./compatibility.zh-CN.md) 记录了验证过什么，以及验证的时间。

## 9. 工具

工具是 pi-agent-core 的 `AgentTool`：包含名称、描述、参数的 JSON Schema，以及一个接收中止信号的 `execute` 函数。

工具注册在 Host 上，并在 Host 的上下文中执行。两种目标各自的能力范围正是由此而来：

- 在网页应用中，Host 位于页面内，所以工具可以读取应用状态。
- 在扩展中，Host 位于 Service Worker 内，所以工具可以调用 `chrome.tabs`、`chrome.scripting` 等特权 API。

`beforeToolCall` 会透传给 pi-agent-core。它在参数校验之后运行，可以拦截调用。这是实现权限策略的钩子。

目前还没有办法让工具运行在与 Host 不同的上下文中，也没有请求用户批准调用的协议。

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
| `model`                    | 指向用户某个模型的引用，或一个 pi-ai 模型对象。默认使用 Host 的默认模型。                                |
| `outputSchema`             | 替换定义上的 Schema                                                                                      |

请求中的一切都可以依赖输入和 Host 的状态。例如，任务可以用用户已有的分类来构造它的 Schema。

**调用。** `task.run` 携带客户端选定的调用 id、任务名和输入，只返回一次，结果是 `TaskResult`：
`{ id, name, output, text, requests, truncated, tools, usage }`。任务没有事件。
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

`loop: false` 的任务绝不会为了修正结果再发第二次请求。结果不合法时以 `INVALID_TASK_OUTPUT` 失败，
错误信息会说明哪里不匹配，接下来怎么做由调用方决定。

**上限与取消。** 循环在 `maxTurns` 次请求之后仍然想调用工具时，以 `TASK_TURN_LIMIT` 失败，
下一次请求不会发出。`client.tasks.run` 接受 `AbortSignal`。中止它会发送 `task.cancel`，
Host 中止 Agent，调用以 `TASK_CANCELLED` 拒绝。销毁 Host 会取消它的全部任务。
页面的 Port 关闭时，扩展 Host 也会取消该页面的任务，因为结果已经无处可送。

**任务不做的事。** 它不流式输出中间结果。它没有任何记录，所以无法恢复，也无法去重：
如果 Worker 中途停止，调用方会看到 `DISCONNECTED`，再调用一次就是第二次模型调用。
它也看不到对话。属于某个会话的模型调用应该是一次运行。

## 12. UI

### 12.1 目前已有的部分

`ui-react` 是客户端之上的一个薄层：

- `useSession(client, id)` 订阅一个会话，并返回最新快照。
- `useProviders(client)` 和 `useModels(client)` 加载用户配置的内容，
  并在某个组件报告变化或页面重新获得焦点时重新加载。
- `SessionPanel` 是一个完整的界面：会话选择器、模型选择器、消息记录、输入框、状态和停止按钮。
  Host 有模型可选时，模型选择器才会出现。
- `ProviderSettings` 是用户添加 Provider、保存密钥、测试连接和选择默认模型的地方。
  它的 `requestAccess` 属性是扩展发起权限请求的挂接点。

这些组件在两种目标上的表现完全相同，因为它们只认识客户端。界面文案目前固定为中文。

它们是演示用的，不是面向产品的界面。它们只渲染纯文本，要求宿主应用使用 React，
样式也是普通的全局 CSS。12.2 节的对话应用将建立在这些 Hook 之上。

### 12.2 目标：可嵌入的对话窗口

_规划中。本节内容均未实现，对应[路线图中的 v0.4](./roadmap.zh-CN.md#v04-可嵌入的对话应用)。_

本项目要做的 UI 是一个完整的对话窗口，水准对标 [Pi Web](https://github.com/agegr/pi-web)
（pi 编码 Agent 的浏览器界面）。区别在于交付方式。Pi Web 是一个带有自己服务端的应用。
这里的对话应用是一个由其他应用挂载的部件，它没有自己的页面、路由和服务端。

```mermaid
flowchart TB
  subgraph App["你的应用"]
    Mount["你提供的一个元素"]
  end
  Mount --> Shell["chat：mountChat() 与 pi-web-chat 元素"]
  Shell --> Components["ui-react 组件：Chat 及其组成部分"]
  Components --> Hooks["ui-react Hook"]
  Hooks --> Client["@pi-web/client"]
  Components -.->|"片段渲染器"| A2UI["a2ui，可选"]
```

它分三层构建，应用可以停在任意一层：

| 层       | 包             | 是什么                                                                    | 面向                     |
| -------- | -------------- | ------------------------------------------------------------------------- | ------------------------ |
| Hook     | `ui-react`     | 不含标记的状态：会话、运行、Provider、模型、审批                          | 自己绘制 UI 的应用       |
| 组件     | `ui-react`     | `Chat` 及其组成部分：消息记录、输入框、会话列表、设置、模型选择器         | React 应用               |
| 嵌入外壳 | `chat`（新包） | `mountChat(element, options)` 和 `<pi-web-chat>` 自定义元素。自带 React。 | 任何应用，不论用什么编写 |

设计遵循以下规则：

- **它只是视图。** 对话应用从 Harness 只拿一个 `client`，别无其他。创建 Host、注册工具、
  选择模型绑定仍然由应用完成。第 3 节的依赖规则保持成立：没有任何 UI 包导入 Host 或存储。
  因此同一个对话应用可以运行在网页、扩展侧边栏、弹出窗口，或者以 frame 嵌入站点的扩展页面中。
- **它不外泄。** 对话应用渲染在 shadow root 中。它的样式影响不到应用，应用的样式也影响不到它。
  主题是有意穿过这条边界的，通过 CSS 自定义属性实现。菜单和对话框留在同一个 root 内。
  对话应用不添加全局样式，也不在 `window` 上挂任何东西。
- **它适应给定的空间。** 布局响应的是容器的尺寸，而不是视口的尺寸，因为容器可能是一个
  320 像素宽的侧栏。有两种布局：`inline` 填满应用提供的元素，`floating` 是一个启动按钮
  加一个浮在页面之上的窗口。
- **应用保有控制权。** 会话列表、设置和模型选择器都可以单独关闭，所以固定了模型的应用
  可以把不希望用户改动的部分隐藏起来。应用可以通过一个句柄打开窗口、选择会话或发送消息。
  回调会报告用户做了什么。
- **片段通过注册表绘制。** 每种消息片段都有一个渲染器，应用可以替换其中任何一个，
  例如为自己的某个工具绘制专属卡片。A2UI 也是从这个注册表接入的。
- **它分块加载。** Markdown、语法高亮、设置和 A2UI 是各自独立的代码块，首次使用时才加载。

窗口包含的内容：

| 区域     | 内容                                                                                |
| -------- | ----------------------------------------------------------------------------------- |
| 会话     | 列表、新建、切换、重命名、删除、搜索、运行状态                                      |
| 消息记录 | 流式 Markdown、代码块、思考过程、带参数、结果和状态的工具调用、错误、用量、压缩标记 |
| 输入框   | 多行输入、发送与停止、模型选择器、图片附件、运行进行中的输入                        |
| 审批     | 工具需要事先询问时，在消息记录中出现的提示                                          |
| 设置     | Provider、密钥、连接测试、模型、语言、主题                                          |

每个区域都要等它依赖的协议就绪才会到位，具体时间见路线图。Pi Web 的文件浏览器、Git 视图、
终端和插件管理依赖服务端和文件系统，在这里没有对应物。

消息记录渲染的是模型输出，而模型输出不可信。Markdown 会经过净化，其中的原始 HTML 不会被渲染。
远程图片只有在其来源被允许时才会加载，因为图片 URL 可以把数据带出页面。

### 12.3 可选：基于 A2UI 的生成式 UI

_规划中，且默认关闭。对应[路线图中的 v0.5](./roadmap.zh-CN.md#v05-基于-a2ui-的生成式-ui)。_

[A2UI](https://a2ui.org) 是一个开放的生成式 UI 协议。模型不写标记，也不写代码。
它输出 JSON 消息，描述一个 **surface**（一块界面），这个 surface 由应用允许的**组件目录**（catalog）
中的组件搭成，渲染器再用真实的组件把它画出来。用户在 surface 上的操作会以消息的形式回到 Agent。

A2UI 改变了要求模型产出的内容，并且增加了一条信任边界。所以它是一项由接入方开启的能力，
要在两端分别开启，每一端在没有被要求时都是关闭的：

- **在 Host 端**，接入方传入模型可以使用的组件目录。没有目录，Host 不会往提示词里加任何内容，
  也不解析任何内容。
- **在 UI 端**，接入方把一个 A2UI 渲染器传给对话应用。没有渲染器，客户端就不会声明 A2UI 能力，
  即使 Host 配置了目录，这次运行也不会使用 A2UI。

两端都不开启的应用，不会带上任何 A2UI 代码。

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as 带 A2UI 渲染器的对话应用
  participant H as Runtime Host
  participant X as Host 中的 A2UI 格式
  participant M as 模型端点
  R->>H: run.start，带上该客户端能绘制的目录
  H->>X: 开始这次运行
  X-->>H: 针对这些目录的提示词补充
  H->>M: 请求
  M-->>H: 含 A2UI 块的文本，流式返回
  H->>X: 助手文本
  X-->>H: 文本片段与校验通过的 A2UI 消息
  H-)R: 携带 a2ui 片段的消息事件
  R->>R: 在消息记录中绘制 surface
  U->>R: 点击 surface 上的按钮
  R->>H: run.start，输入是这条 A2UI 动作
  H->>M: 下一回合，动作作为用户输入
```

- **是片段，不是旁路通道。** 校验通过的 A2UI 消息作为助手消息的片段，按顺序存入会话。
  客户端通过重放会话来重建每一个 surface，所以刷新和重连的表现与文本一致。
- **离开 Host 之前先校验。** 模型的输出在 Host 中依据组件目录进行编译和校验。
  只有通过的消息才会到达客户端。被拒绝的块会反馈给模型，让它自行修正。
- **一次动作就是一次运行。** 点击按钮会启动一次运行，输入就是这条 A2UI 动作。
  它和其他 `run.start` 一样带有 `requestId`，所以重复点击不会运行两次。
- **只有一个包了解 A2UI。** 新的 `a2ui` 包有一个 Host 入口和一个 UI 入口，两者互不导入。
  `runtime-host` 增加一个通用的响应格式接缝，本身不导入 A2UI 的库。

生成的 UI 是模型输出，而模型可能读过试图操纵它的页面。以下规则不依赖模型守规矩：

| 风险                                                 | 规则                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| surface 加载图片、视频或音频的 URL，借此把数据带出去 | 远程媒体默认被拦截，除非其来源在接入方的允许列表中                     |
| 按钮打开模型选定的链接                               | 链接只在用户手势下打开，只允许 `http` 和 `https`，并且先展示目标地址   |
| surface 仿冒应用界面或索要机密                       | surface 画在消息记录内带标记的边框中，无法离开对话窗口                 |
| surface 非常庞大                                     | 限制每个 surface 的组件数量和数据大小，在 Host 中执行                  |
| 动作触发了工作                                       | 动作只会成为一次运行的输入。该运行中的工具调用与其他调用适用相同的策略 |

## 13. 安全模型

**信任边界。**

| 边界            | 规则                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| 客户端到 Host   | 命令在分发前经过校验。客户端只能做协议允许的事。                                                                   |
| 客户端到任务    | 客户端只能指定任务名并提供输入。提示词、工具和模型都来自 Host 中的代码，并且在这一切运行之前先校验 `inputSchema`。 |
| 客户端到凭证    | 客户端可以替换或清除密钥，也可以询问密钥是否存在。没有任何命令或事件会把密钥带回来。                               |
| 网页到扩展 Host | 只有扩展自身的页面可以连接。网页和内容脚本无法访问 Host。                                                          |
| 模型输出到工具  | 工具参数来自模型，不可信。Schema 由 pi-agent-core 校验，`beforeToolCall` 可以否决。                                |
| 工具结果到模型  | 工具返回的页面内容是数据，其中可能包含试图指挥模型的文字。有副作用的工具需要一套不依赖模型守规矩的策略。           |

规划中的 UI 层会再增加一条边界：从模型输出到渲染出的 UI，见 12.2 和 12.3 节。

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
能访问浏览器配置文件，就能访问这些数据。密钥的加密方式如上所述。

**网络。** 对外请求只发往应用或用户配置的端点：模型请求、模型列表查询和连接测试。
连接测试得不到响应时，会向同一个 URL 再发一次不带密钥的请求，用来区分“被 CORS 拒绝”和“服务器不存在”。
Harness 没有任何遥测。

## 14. 测试

| 层次       | 工具                                      | 覆盖内容                                                                                                                                                 |
| ---------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单元与契约 | Node 中的 Vitest、`fake-indexeddb`        | 准入、跨 Host 去重、取消、恢复、记忆、历史恢复、任务、Port 准入、重连、数据迁移、凭证保险库、Provider 注册表、连接测试的每一种原因、没有任何命令返回密钥 |
| 浏览器冒烟 | `playwright-core` 驱动本机安装的 Chromium | 端到端验证已构建的示例：工具往返、刷新后的持久化、针对 SSE 夹具的 pi-ai 流式解析、带 Service Worker 的 MV3 面板、两种目标上的模型直连                    |

Node 22 没有 `navigator.locks`，所以网页适配器的测试会装入一个遵循相同 `ifAvailable` 约定的替身。
Node 24 运行的是真实实现。CI 工作流被配置为两者都跑。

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

## 15. 已知限制

这些是当前设计的固有特性，不是需要逐个修补的缺陷。每一条都对应
[roadmap.zh-CN.md](./roadmap.zh-CN.md) 中的一个里程碑。

| 限制                                                                   | 影响                                                                                |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Provider 的变化不会产生事件                                            | 其他标签页或页面要到重新获得焦点时才看到新的 Provider，而不是立刻                   |
| 协议只能存储 API 密钥                                                  | 提供 OAuth 的 Provider 还无法登录                                                   |
| 口令模式没有协议和 UI                                                  | 口令要由应用自己询问，而且 Service Worker 每次重启后都需要再次提供                  |
| `ProviderSettings` 不提供内置 Provider                                 | 需要通过 `client.providers.put` 启用                                                |
| 客户端库添加的请求头无法关闭                                           | CORS 策略拒绝这些请求头的端点，网页目标无法访问                                     |
| 未知的模型上限采用固定的默认值                                         | 小模型上的长对话会在供应商一侧失败；在用户说明上限之前，长回复会停在 4,096 个 token |
| 带模型的连接测试是一次真实请求                                         | 会消耗少量 token                                                                    |
| 消息只有文本                                                           | UI 中没有思考过程、工具参数、图片和 token 用量                                      |
| 每次变化都会重写并广播整个会话                                         | 写入量和消息量随会话长度增长                                                        |
| 历史只在成功时提交                                                     | 运行失败或取消后，UI 上显示的消息模型并不记得                                       |
| 运行无法比它的标签页活得更久，也没有任何机制让 Service Worker 保持存活 | 长时间运行很脆弱                                                                    |
| 被中断的运行无法恢复                                                   | 用户只能从头再来                                                                    |
| 每个回合都发送完整历史                                                 | 上下文填满时没有裁剪和压缩                                                          |
| 工具只能在 Host 上下文中运行                                           | Worker 中的 Host 无法使用 DOM 工具，也没有内容脚本工具                              |
| 没有审批协议                                                           | 有副作用的工具无法事先询问用户                                                      |
| 任务只返回最终结果                                                     | 任务执行期间没有中间输出和进度                                                      |
| 任务既不记录也不去重                                                   | Worker 中途停止时调用方只能再调用一次，也就是第二次模型调用                         |
| 对非本 Host 持有的运行执行 `run.cancel` 会扫描所有会话                 | 开销随会话数量增长                                                                  |
| `requests` 无限增长                                                    | 幂等记录永不过期                                                                    |
| 无法删除或重命名会话，没有配额处理                                     | 存储只增不减                                                                        |
| UI 文案固定为中文                                                      | 无法直接用于其他语言                                                                |
| UI 只是一个带全局样式的简易 React 面板                                 | 没有可嵌入的完整对话窗口，不使用 React 的应用无现成界面可用                         |
| 没有生成式 UI                                                          | 模型只能用文本回答                                                                  |
