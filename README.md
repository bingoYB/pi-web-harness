# Pi Web Harness

基于 `pi-agent-core` 和 `pi-ai` 的浏览器 Agent SDK。网页和 Chrome / Edge MV3 扩展共用 TypeScript Client 和 React 会话组件。两个示例默认使用本地演示模型，调用宿主提供的文档工具。

## 本地运行

需要 Node.js 22.19+ 和 pnpm 11.25.0。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm --filter @pi-web/web-demo dev
```

打开 Vite 输出的地址，编辑当前文档并发送消息。网页运行需要支持 Web Locks 的安全上下文，可使用 HTTPS 或 localhost。

扩展通过 `pnpm --filter @pi-web/extension-demo build` 构建。使用 Chrome 或 Edge 的扩展管理页加载 `apps/extension-demo/dist`。在普通网页点击扩展图标授权访问当前标签页，再从侧栏发送消息。文档工具优先读取用户选中的文字。

## SDK 接入

```ts
import { createWebHarness } from "@pi-web/adapter-web";
import { createDemoModel } from "@pi-web/model-pi-ai";

const harness = await createWebHarness({
  ...createDemoModel(),
  databaseName: "my-app-agent",
});
const { client } = harness;
const { id: sessionId } = await client.sessions.create();
const unsubscribe = client.sessions.subscribe(sessionId, ({ snapshot }) => {
  console.log(snapshot.messages, snapshot.run);
});
const { id: runId } = await client.runs.start({
  sessionId,
  input: "你好",
});

// 停止生成时调用 client.runs.cancel(runId)。
// 组件卸载时调用 unsubscribe()。
// 销毁整个网页宿主时调用 await harness.dispose()。
```

扩展在 Service Worker 顶层调用 `startExtensionHost(options)`，从 `@pi-web/adapter-webextension/background` 导入。扩展页面从 `@pi-web/adapter-webextension/client` 导入 `connectExtensionClient()`，使用相同的 `sessions`、`runs` 和 `memory` 接口。工具通过 Host 的 `tools` 注册。宿主可通过 `beforeToolCall` 检查权限，并在工具实现中响应取消信号。

网页和扩展各自使用 IndexedDB。客户端订阅接收带序号的会话快照，扩展断线重连时重新加载快照。后台被回收后，失去所有者的运行会标记为 `interrupted`。仍在执行的工具会标记为 `unknown`，由使用者确认其结果后决定是否重新发起。调用方可为同一次提交保留 `requestId`，以便在请求结果不确定时安全重试。

长期记忆通过 `client.memory.put / search / delete` 显式管理。调用方传入 `scope`，检索支持关键词和标签。应用可在发送请求前检索并选择要使用的记忆。

## 模型接入

Runtime Host 接收 `model` 和 `streamFn`。使用 `pi-ai` 注册 provider 后，可以通过 `createPiModel(models, providerId, modelId)` 生成这两个参数。网页示例的 `?model=<id>` 演示同源业务网关接入，宿主需要提供以下接口：

- `POST /api/agent/token` 返回当前用户的短期访问凭证 `{ "token": "..." }`。
- `POST /api/agent/v1/chat/completions` 接受 OpenAI-compatible 请求并返回 SSE。

网关模式下，对话和模型读取的工具结果会发送到网关。供应商长期密钥由网关保管。新增 provider 时需单独验证其入口能在目标浏览器及扩展 CSP 下运行。

## Workspace

| 包 | 职责 |
| --- | --- |
| `protocol`、`client` | 消息协议、运行时校验和无框架 SDK |
| `runtime-host`、`model-pi-ai` | Agent 循环、工具和模型绑定 |
| `persistence` | IndexedDB、内存存储和 Memory |
| `adapter-web`、`adapter-webextension` | 网页和扩展宿主装配 |
| `ui-react` | React hooks 和可复用的会话面板 |

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm test:browser --web-only
```

`pnpm test:browser` 还会运行 MV3 集成用例，要求浏览器允许通过 CDP 加载未打包扩展。通过 `CHROMIUM_PATH` 选择 Chromium 可执行文件，默认使用 `/usr/bin/chromium`。模型网关测试使用 SSE fixture，覆盖实际 `pi-ai` 流式解析和工具结果回传。
