import { createWebHarness } from "@pi-web/adapter-web";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { anthropicCompatible } from "@pi-web/model-pi-ai/anthropic-compatible";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import type { HostTool } from "@pi-web/runtime-host";
import { ProviderSettings, SessionPanel } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";
import "@pi-web/ui-react/styles.css";
import "../../shared/demo.css";

let documentText =
  "评审记录\n网页与扩展共用一个会话界面。文档由各自的宿主读取，会话保存在本地浏览器中。";
const readDocument: HostTool = {
  name: "read_document",
  label: "读取编辑器文档",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    return { content: [{ type: "text", text: documentText }], details: null };
  },
};

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
const root = createRoot(container);
async function start() {
  // `?model=` switches to gateway mode: one fixed model behind the application's own backend.
  const gatewayModel = new URLSearchParams(location.search).get("model");
  const store = createIndexedDBStore(
    gatewayModel ? "pi-web-gateway-demo" : "pi-web-document-demo",
  );
  const { client } = await createWebHarness({
    ...(gatewayModel
      ? (await import("./gateway-model")).createGatewayModel(
          gatewayModel,
          location.origin,
        )
      : {
          // Direct mode: the user adds providers in the page, and requests go straight to them.
          models: createProviderRegistry({
            store,
            kinds: [openAICompatible, anthropicCompatible],
            // Runs until the user picks a model, so the example works offline.
            fallback: createDemoModel(),
          }),
        }),
    store,
    tools: [readDocument],
  });
  root.render(
    <>
      <header>
        <h1>文档助手</h1>
        <p>
          {gatewayModel
            ? `已选择模型 ${gatewayModel}。发送后，对话和模型请求读取的文档将交给应用网关。`
            : "编辑文档并发送消息。未配置模型服务时，离线演示模型将调用工具，摘录文档内容。"}
        </p>
      </header>
      <div className="pi-grid">
        <div className="pi-column">
          <section className="pi-document">
            <label>
              当前文档
              <textarea
                data-testid="document"
                rows={10}
                maxLength={12000}
                defaultValue={documentText}
                onChange={(event) => {
                  documentText = event.target.value;
                }}
              />
            </label>
          </section>
          {!gatewayModel && <ProviderSettings client={client} />}
        </div>
        <SessionPanel client={client} />
      </div>
    </>,
  );
}
start().catch((error) =>
  root.render(<p role="alert">启动失败 · {String(error)}</p>),
);
