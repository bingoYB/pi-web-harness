# 端点兼容性

[English](./compatibility.md) · **简体中文**

浏览器里的 Agent 能不能直接调用某个模型端点，取决于端点、取决于目标，也取决于哪一天。
本页记录验证过什么、怎么验证的，以及验证的时间。请留意日期。

结果背后的规则见[架构文档 8.4 节](./architecture.zh-CN.md#84-访问端点)。

## 如何阅读

有两种目标，它们并不相同：

- **网页应用。** 由页面调用端点，所以端点必须针对页面所在的源、针对客户端库发送的每一个请求头通过 CORS。
  做不到的端点，除非应用自带中转，否则无法访问。
- **扩展。** 由 Service Worker 调用端点。有了主机权限，请求不受 CORS 约束，
  所以拒绝网页的端点在这里照样可用。

这里的每个结果属于三种证据之一，由强到弱：

| 证据 | 含义                                                                                 |
| ---- | ------------------------------------------------------------------------------------ |
| 补全 | 针对该端点完成了一次用到工具的运行                                                   |
| 探测 | `provider.test` 通过，带模型或通过列出模型                                           |
| 预检 | 端点对 CORS 预检请求的应答允许浏览器发出这个请求。没有使用密钥，也没有生成任何内容。 |

预检通过，说明浏览器会被允许发出请求，并不能证明补全可用。
预检失败的结论更强：网页目标无法直连这个端点。

## 已通过补全验证

验证时间 2026-12-10，Chrome 155，由浏览器冒烟测试（`pnpm test:browser`）完成。

| 端点                                   | 网页应用                         | 扩展               |
| -------------------------------------- | -------------------------------- | ------------------ |
| 本地 OpenAI 兼容夹具，带 CORS 响应头   | 补全                             | 补全               |
| 本地 OpenAI 兼容夹具，不带 CORS 响应头 | 被拒绝，报告为 `blocked_by_cors` | 补全，需要主机权限 |

还没有任何托管端点用真实密钥验证过。这一轮实测是 v0.2 里程碑的未完成项。

## 托管端点：仅 CORS 预检

验证时间 2026-12-10，从单一网络位置发出，不带密钥。
对每个端点发送的，是浏览器为客户端库的那个请求所发的预检：`POST`，带 `authorization` 或 `x-api-key`、
`content-type`，以及客户端库自带的 `x-stainless-*` 请求头。扩展目标不依赖其中任何一项。

| 端点                       | Base URL                                                  | 类型           | 网页应用，预检                                  |
| -------------------------- | --------------------------------------------------------- | -------------- | ----------------------------------------------- |
| OpenAI                     | `https://api.openai.com/v1`                               | OpenAI 兼容    | 通过                                            |
| Anthropic                  | `https://api.anthropic.com`                               | Anthropic 兼容 | 通过                                            |
| OpenRouter                 | `https://openrouter.ai/api/v1`                            | OpenAI 兼容    | 通过                                            |
| DeepSeek                   | `https://api.deepseek.com`                                | OpenAI 兼容    | 通过                                            |
| Groq                       | `https://api.groq.com/openai/v1`                          | OpenAI 兼容    | 通过                                            |
| Together                   | `https://api.together.xyz/v1`                             | OpenAI 兼容    | 通过                                            |
| 阿里云 DashScope           | `https://dashscope.aliyuncs.com/compatible-mode/v1`       | OpenAI 兼容    | 通过                                            |
| 火山引擎 Ark               | `https://ark.cn-beijing.volces.com/api/v3`                | OpenAI 兼容    | 通过                                            |
| xAI                        | `https://api.x.ai/v1`                                     | OpenAI 兼容    | 按 Chrome 对 `*` 的处理可通过，见下方说明       |
| SiliconFlow                | `https://api.siliconflow.cn/v1`                           | OpenAI 兼容    | 按 Chrome 对 `*` 的处理可通过，见下方说明       |
| Mistral                    | `https://api.mistral.ai/v1`                               | OpenAI 兼容    | 失败。不允许客户端库的 `x-stainless-*` 请求头。 |
| Google Gemini，OpenAI 兼容 | `https://generativelanguage.googleapis.com/v1beta/openai` | OpenAI 兼容    | 失败。预检请求得到 403。                        |
| Fireworks                  | `https://api.fireworks.ai/inference/v1`                   | OpenAI 兼容    | 失败。没有 `Access-Control-Allow-Origin`。      |
| Moonshot                   | `https://api.moonshot.cn/v1`                              | OpenAI 兼容    | 失败。没有 `Access-Control-Allow-Origin`。      |
| 智谱                       | `https://open.bigmodel.cn/api/paas/v4`                    | OpenAI 兼容    | 失败。没有 `Access-Control-Allow-Origin`。      |

**关于 xAI 和 SiliconFlow。** 两者都返回 `Access-Control-Allow-Headers: *`。
按 Fetch 标准，`*` 不包含 `Authorization`。Chrome 155 仍然接受它。
这一点是用一台应答方式相同的本地服务器验证的，并没有针对这两个主机验证。
严格执行该规则的浏览器会拒绝它们。

**关于 Mistral。** 该端点只允许一个固定的请求头列表。pi-ai 使用的 OpenAI 客户端库会加上它自己的请求头，
而 Harness 目前还没有去掉它们的开关。这个开关已列入路线图。

## 本地服务

尚未验证。以下来自各自的文档：

| 服务      | 网页目标需要的条件                                                         |
| --------- | -------------------------------------------------------------------------- |
| Ollama    | 把应用的源加入 `OLLAMA_ORIGINS`。Base URL 为 `http://localhost:11434/v1`。 |
| LM Studio | 在服务器设置中开启 CORS。Base URL 为 `http://localhost:1234/v1`。          |
| llama.cpp | 服务器默认允许所有源。Base URL 为 `http://localhost:8080/v1`。             |

通过 HTTPS 提供的页面可以调用 `http://localhost`，但不能调用网络上其他地方的纯 HTTP 地址。
浏览器会把后者当作混合内容拦截。

## 浏览器

本仓库中的一切都只在 Chrome 中运行过，没有在其他浏览器中运行过。

| 浏览器                         | Web 应用                            | 扩展                                      |
| ------------------------------ | ----------------------------------- | ----------------------------------------- |
| macOS 上的 Chrome 155          | 完整的浏览器测试，2026-12-13        | 完整的浏览器测试，2026-12-13              |
| CI 中 Linux 上的 Chrome 稳定版 | 每次变更都运行浏览器测试的 Web 部分 | 未运行。CI 的浏览器无法加载未打包的扩展。 |
| Edge 及其他 Chromium 构建      | 未运行                              | 未运行                                    |
| Firefox                        | 未运行                              | 未运行。需要改动，见下文。                |
| Safari                         | 未运行                              | 未运行                                    |

### 代码对浏览器的要求

日期是 MDN 的 Baseline 日期，读取于 2026-12-13：即 MDN 认为某项特性在它跟踪的
所有浏览器中都已具备的月份。

| 特性                    | 用途                                                | 缺失时                                                           | 所有被跟踪的浏览器均已具备的时间       |
| ----------------------- | --------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------- |
| `AbortSignal.any`       | 模型、MCP 和工具请求的时限                          | 必需。这是宿主离不开的特性中最新的一个。                         | 2024 年 3 月                           |
| IndexedDB 和 Web Crypto | 会话、设置和封存的密钥                              | 默认存储必需。可以传入另一个 `Store`。                           | 远早于其他各项                         |
| `BroadcastChannel`      | 共享同一数据库的标签页互相看到对方的事件            | `createWebHarness` 必需                                          | 2022 年 3 月                           |
| Web Locks               | 跨标签页每个会话只有一个运行。worker 察觉页面关闭。 | 只覆盖当前这一个标签页。已在隐藏该特性的情况下测试。             | 2022 年 3 月                           |
| 可构造样式表            | 聊天应用的样式，无需在内容安全策略中开例外          | 改用 `style` 元素，严格的策略只有在带上页面的 `nonce` 时才放行它 | 2023 年 3 月                           |
| Shadow DOM              | 聊天应用                                            | 聊天应用必需。hooks 不需要它。                                   | 远早于其他各项                         |
| `SharedWorker`          | 比发起运行的标签页活得更久的宿主                    | 可选。像示例在没有这种 worker 时那样，把宿主放在页面里运行。     | 2026 年 5 月，MDN 注明部分支持情况不一 |

### Firefox 与 Safari：是评估，不是结果

下面的内容都没有运行过。它来自上表和 MDN 的扩展文档，写在这里是为了让这个
缺口为人所知，而不是声称支持。

**Web 应用。** 这些包没有用到上表之外的东西，所以按日期看，当前的 Firefox 或
Safari 具备宿主和聊天应用所需的一切。最可能出现差异的地方：

- 被拒绝的请求在页面看来是什么样。连接测试通过第二次不带 CORS 的请求来区分
  `blocked_by_cors` 和 `unreachable`，通过浏览器的策略违规事件来判断
  `blocked_by_csp`。两者都是标准行为，但都只在 Chrome 中见到过它们生效。
- 根据 WebKit 公布的防跟踪策略，Safari 会删除用户七天未使用的站点的脚本可写
  存储。会话和封存的密钥就属于这类存储。
- 移动浏览器中的 `SharedWorker`，这也是示例提供回退的原因。

**扩展。** 这个目标目前只支持 Chrome。

- 根据 MDN，Firefox 不支持 `background.service_worker`：那里的 Manifest V3
  扩展的后台脚本运行在事件页面中。`startExtensionHost` 并不关心自己处于哪种
  上下文，但从未在那种上下文中启动过。
- 示例在 Chrome 的侧边栏中打开（`side_panel`、`chrome.sidePanel`）。Firefox
  的侧边栏用的是另一个键 `sidebar_action`。
- 根据 MDN，Safari 支持 `background.service_worker`。Safari 的扩展要打包在
  一个应用里，本仓库不构建这种应用。
- 用来把内容脚本注入标签页的 `scripting.executeScript`，文档写明 Firefox 101
  及以后和 Safari 支持。

示例的清单要求 Chrome 116 或更高。它是在 155 上运行的。

## 自行验证某个端点

在示例中添加这个 Provider，然后点测试按钮。失败时结果会指出原因，`provider.test` 也会把同样的内容返回给你的代码。
要给本页增加一行，请记录端点、目标、浏览器及其版本、日期，以及你拿到的是三种证据中的哪一种。
