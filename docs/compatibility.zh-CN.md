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

2026-12-14 在 Firefox 159 中由 `pnpm test:firefox` 验证，网页应用一列结果相同。
扩展一列没有在 Firefox 中验证：提供方设置是扩展页面，Firefox 测试打不开它。

2026-12-16 由 `pnpm test:live` 用真实密钥跑过一个 OpenAI 兼容端点：开发者本机上的一个网关，
背后是托管模型。这个端点允许测试的场景全部通过：连接测试、流式运行、审批、客户端提供的工具、
两种输出模式的 Task、取消、运行期间的输入、摘要、图片、run 和 Task 上的推理级别（以 `reasoning_effort`
发出；模型配置没写支持推理时不发），以及从网页发起的一次运行（网关允许 CORS）。
这个网关只是偶尔返回模型的推理过程，所以推理片段只计数，不作要求。
这个网关不理会输出 token 上限，也接受任意密钥，所以这两项在它上面测不了。
还没有用真实密钥直接调用过托管 API，也没有跑过 Anthropic 兼容端点：这仍是 v0.2 里程碑的未完成项。
2026-12-17，同一个网关对一个只由它的模型列表描述、没有手动勾选任何项的模型，也接受了图片和推理级别
（见[模型列表写了什么](#模型列表写了什么)）。

2026-12-18，同一个网关以 `openai-responses` 端点的身份又跑了一遍（它也提供这个接口）。
同样的场景全部通过，同样的三项测不了。推理级别以 `reasoning: { effort, summary: "auto" }` 发出，
没有级别时不发推理字段。`azure-openai` 类型还没有对真实的 Azure 资源跑过，
它的单元测试检查了它拼出的地址、`api-key` 请求头和它使用的部署名称。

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

2026-12-18 用 `pnpm test:live` 跑过 Ollama（在 Node 里，不是从网页），模型是 `qwen2.5:0.5b-instruct`：
5 亿参数，正是小模型模式面向的规模。harness 负责的部分都通过了：带模型和不带模型的连接测试、模型列表、
流式运行、两种输出模式的 Task、错误的模型 id、上下文压缩和 trace 事件。Ollama 不校验 Key。
失败的都是模型本身的部分：让它调用工具时没有调用，没有跟随运行期间的输入，也没有按要求给出三个标签，
即使调用方或 Host 的重试告诉了它哪里不对。对不支持推理的模型发送推理级别时，Ollama 返回 HTTP 400，
所以只有模型确实支持推理时才把它标记为支持推理。Ollama 的模型列表不说明推理和图片能力，没有手动标记的模型不会收到推理级别和图片。

LM Studio 和 llama.cpp 尚未验证。以下来自各自的文档：

| 服务      | 网页目标需要的条件                                                         |
| --------- | -------------------------------------------------------------------------- |
| Ollama    | 把应用的源加入 `OLLAMA_ORIGINS`。Base URL 为 `http://localhost:11434/v1`。 |
| LM Studio | 在服务器设置中开启 CORS。Base URL 为 `http://localhost:1234/v1`。          |
| llama.cpp | 服务器默认允许所有源。Base URL 为 `http://localhost:8080/v1`。             |

通过 HTTPS 提供的页面可以调用 `http://localhost`，但不能调用网络上其他地方的纯 HTTP 地址。
浏览器会把后者当作混合内容拦截。

## 模型列表写了什么

验证时间 2026-12-17。两种 API 对模型列表的条目都只规定了 id，多给的信息放在各自的字段里。
列出模型时（不带模型的连接测试，或带 `refresh` 的 `client.models.list`），注册表读取这些字段，
结果和列表一起保存。Provider 配置给某个模型设置的字段逐项优先，用户在设置里勾选的也一样。
什么都没写的，取默认值：上下文窗口 128,000 个 token，输出上限 4,096，只读文字，不推理。

| 模型列表                                    | 依据                 | 上下文窗口                           | 输出上限                             | 能读图片                                                                | 能推理                                                                  |
| ------------------------------------------- | -------------------- | ------------------------------------ | ------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| OpenAI、Ollama、LiteLLM 代理的 `/v1/models` | 文档                 | 没写                                 | 没写                                 | 没写                                                                    | 没写                                                                    |
| OpenRouter，`/api/v1/models`                | 实际的列表，不带密钥 | `context_length`                     | `top_provider.max_completion_tokens` | `architecture.input_modalities` 含 `image`                              | `supported_parameters` 含 `reasoning` 或 `reasoning_effort`             |
| Anthropic，`/v1/models`                     | API 参考文档         | `max_input_tokens`                   | `max_tokens`                         | `capabilities.image_input.supported`                                    | `capabilities.thinking.supported`                                       |
| Groq                                        | API 参考文档         | `context_window`                     | `max_completion_tokens`              | 没写                                                                    | 没写                                                                    |
| Mistral                                     | 官方客户端库的源码   | `max_context_length`                 | 没写                                 | `capabilities.vision`                                                   | `capabilities.reasoning`                                                |
| vLLM                                        | 服务端源码           | `max_model_len`                      | 没写                                 | 没写                                                                    | 没写                                                                    |
| 沿用 LiteLLM 字段名的网关，背后是托管模型   | 实际的列表，带密钥   | `context_length`、`max_input_tokens` | `max_output_tokens`                  | `input_modalities` 含 `image`、`supports_vision`、`capabilities.vision` | `supports_reasoning`、`capabilities.reasoning`、`capabilities.thinking` |

一个条目里同时有多个字段时，按以下顺序，第一个出现的说了算：

- 窗口：`context_length`、`context_window`、`max_context_length`、`max_model_len`、`max_input_tokens`。
- 输出上限：`top_provider.max_completion_tokens`、`max_completion_tokens`、`max_output_tokens`，
  最后是 `max_tokens`，只在 Anthropic 兼容的列表里读。LiteLLM 的模型数据里，`max_tokens` 是遗留字段，可能存的是输入上限。
- 图片：先看输入类型列表（`architecture.input_modalities`、`input_modalities`），
  再看 `supports_vision`、`capabilities.vision`、`capabilities.image_input`。
- 推理：`supported_parameters`、`supports_reasoning`、`capabilities.reasoning`、`capabilities.thinking`。

上限不是正整数、标志不是 `true` 或 `false` 的，按没写处理。单元测试为每种格式各读一份夹具
（`test/fixtures/model-listings.ts`）。

仍然未知的：

- LiteLLM 代理把模型数据放在 `/model/info`，Ollama 放在 `/api/show`，LM Studio 放在 `/api/v0/models`。
  注册表只读模型列表，所以这些模型在用户勾选之前都取默认值。
- 这个网关的条目有时自相矛盾：2026-12-17，873 个条目里有 60 个在输入类型里列了 `image`，
  `capabilities.vision` 却是 `false`。先读的是输入类型列表。哪个是对的，没有逐个模型验证。
- 旧版本保存的列表只有窗口和输出上限。重新列出一次模型，就会读到其余的字段。
- pi-ai 在每个请求里都把 Anthropic 兼容模型的输出上限作为 `max_tokens` 发出，上下文窗口剩余空间不够时会更小。
  所以列表给出的上限（例如 128,000）就是这类请求所要的上限。OpenAI 兼容的请求除非 Task 指定，否则不带上限。

## 浏览器

运行过 Chrome 和 Firefox。没有运行 Safari 和 Chrome 以外的 Chromium 构建。

| 浏览器                         | Web 应用                                    | 扩展                                                                              |
| ------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------- |
| macOS 上的 Chrome 155          | 完整的浏览器测试，2026-12-13                | 完整的浏览器测试，2026-12-13                                                      |
| CI 中 Linux 上的 Chrome 稳定版 | 每次变更都运行浏览器测试的 Web 部分         | 未运行。CI 的浏览器无法加载未打包的扩展。                                         |
| macOS 上的 Firefox 159         | 浏览器测试 Web 部分的每一项检查，2026-12-14 | Manifest V2 和 V3：网页里的聊天，以及无客户端时一分钟的运行，2026-12-14。见下文。 |
| CI 中 Linux 上的 Firefox       | Firefox 任务，已编写，尚未运行              | 同一个任务                                                                        |
| Edge 及其他 Chromium 构建      | 未运行                                      | 未运行                                                                            |
| Safari                         | 未运行                                      | 未运行                                                                            |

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

### Firefox

2026-12-14 在 macOS 上的 Firefox 159.0.1 中运行，由 `pnpm test:firefox`
（`e2e/firefox-smoke.mjs`）完成。Playwright 1.65 通过 WebDriver BiDi 驱动原版
Firefox，测试通过 Firefox 的远程调试协议把扩展安装为临时附加组件。

**Web 应用。** Chrome 浏览器测试 Web 部分的每一项检查都通过了，用的是同样的
夹具：工具运行以及重新加载后的对话记录、网关、添加并测试提供方、连接测试给出
的原因（401、404、CORS、无法连接、429、API 不对、CSP）、没有框架的页面、自定义
元素、样式隔离、最严格的内容安全策略、生成式界面、审批、页面提供的工具和 MCP
服务器的工具、被打断的运行、图片、压缩、SharedWorker 宿主、键盘、跟随输出，以及
无障碍审计。因此，以前只在 Chrome 中见过的、区分被拒绝请求的两种方式，在
Firefox 中同样有效。

测试中有四处与 Chrome 的运行不同。它们关乎测试驱动和无头浏览器，与 harness
无关：

- Playwright 的 `fill`，以及 `keyboard.type` 输入键盘上没有的字符时，会在 React
  的值跟踪器已经看到新值之后再由脚本设置字段的值，于是 React 永远不知道。测试
  绕过跟踪器再设一次值，并再次发送 `input`。真实的键盘输入不受影响。
- 在 BiDi 下，路由处理函数拿不到请求体。测试把页面同源 POST 的请求体复制到一个
  请求头里，处理函数从那里读取。
- 在页面最后一个控件（示例页面中它位于聊天的 shadow root 里）上再按 Tab，焦点会
  离开页面。无头模式下页面再也拿不回焦点：按键仍会到达，但没有按钮响应。所以键盘
  检查运行在同一个页面上，只是聊天之后多了一个按钮。
- 无头 Firefox 跟随系统的深色外观，所以测试要求浅色外观，检查比较的是浅色主题
  的颜色。

**扩展。** 示例的两个 Firefox 构建，`dist-firefox-mv2`（事件页，
`persistent: false`）和 `dist-firefox-mv3`（后台脚本），各自运行在单独的
Firefox 中：

- 网页里的聊天，作为事件页的内容脚本客户端，运行在最严格策略下的页面上：一次
  运行在审批之后，通过 `scripting.executeScript` 注入标签页的工具读取了页面；
  重新加载后会话仍在；按键不会到达页面冒泡阶段的监听器；没有策略违规。
- 一次一分钟的运行（演示模型数到 1,200），期间聊天关闭、没有任何客户端连接。它
  完成了：宿主的保活让事件页撑过了 30 秒的空闲时间。同一次运行在关闭保活后（测试
  之外的一次性对照）在数到 621 时被打断，大约 31 秒。

BiDi 打不开 `moz-extension:` 页面，所以侧栏、选项页和提供方设置没有在 Firefox 中
运行。它们与 Chrome 中是同样的页面，但从这些页面调用 `permissions.request`，以及
打开侧栏的工具栏按钮，都没有在 Firefox 中见到生效。

**事件页能活多久。** 2026-12-14 在 Firefox 159 中用一个单独的探测扩展测量：
一个 Manifest V2 事件页，由内容脚本的一条消息唤醒，然后不再理会。

| 后台在做什么                                         | 结果                        |
| ---------------------------------------------------- | --------------------------- |
| 什么也不做                                           | 50 秒内被挂起               |
| 每 20 秒调用一次 `browser.runtime.getPlatformInfo()` | 75 秒后仍是同一个页面       |
| 什么也不做，但内容脚本的端口一直开着                 | 50 秒内被挂起               |
| 读取一个每 5 秒发送一块数据的响应                    | 50 秒内被挂起，数据流被切断 |

所以在 Firefox 中和 Chrome 一样，让运行持续的是保活，而不是别的什么。
Playwright 的 BiDi 连接没有让页面保持存活：第一行就是对照。

**Firefox 比 Chrome 多需要什么。** 适配器和 `@pi-web-harness/extension-tools` 在有
`browser` 时调用它：在 Manifest V2 中，Firefox 的 `chrome` 接受回调，不返回
promise。其余都在扩展自己的代码和清单里，
[扩展指南](./guides/extension.zh-CN.md#8-firefox)列出了这些：事件页、用侧栏代替
侧边栏面板、Manifest V2 的键，以及最低版本。`AbortSignal.any` 从 Firefox 124
起提供，`optional_host_permissions` 从 128 起提供；示例要求 128。只运行过 159。

### Safari：是评估，不是结果

下面的内容都没有运行过。它来自上表和 MDN 的扩展文档，写在这里是为了让这个
缺口为人所知，而不是声称支持。

**Web 应用。** 这些包没有用到上表之外的东西，所以按日期看，当前的 Safari 具备
宿主和聊天应用所需的一切。最可能出现差异的地方：

- 被拒绝的请求在页面看来是什么样。连接测试通过第二次不带 CORS 的请求来区分
  `blocked_by_cors` 和 `unreachable`，通过浏览器的策略违规事件来判断
  `blocked_by_csp`。两者都是标准行为，在 Chrome 和 Firefox 中见到过它们生效。
- 根据 WebKit 公布的防跟踪策略，Safari 会删除用户七天未使用的站点的脚本可写
  存储。会话和封存的密钥就属于这类存储。
- 移动浏览器中的 `SharedWorker`，这也是示例提供回退的原因。

**扩展。** 根据 MDN，Safari 支持 `background.service_worker` 和
`scripting.executeScript`。Safari 的扩展要打包在一个应用里，本仓库不构建这种
应用。

示例的清单要求 Chrome 116 或更高。它是在 155 上运行的。

## 自行验证某个端点

在示例中添加这个 Provider，然后点测试按钮。失败时结果会指出原因，`provider.test` 也会把同样的内容返回给你的代码。
要给本页增加一行，请记录端点、目标、浏览器及其版本、日期，以及你拿到的是三种证据中的哪一种。
