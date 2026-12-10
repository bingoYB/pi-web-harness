import { createRoot } from "react-dom/client";
import { createWebHarness } from "@pi-web/adapter-web";
import { createDemoModel } from "@pi-web/model-pi-ai";
import type { HostTool } from "@pi-web/runtime-host";
import { SessionPanel } from "@pi-web/ui-react";
import "@pi-web/ui-react/styles.css";
import "../../demo.css";

let documentText = "评审记录\n网页与扩展共用一个会话界面。文档由各自的宿主读取，会话保存在本地浏览器中。";
const readDocument: HostTool = {
  name: "read_document",
  label: "读取编辑器文档",
  description: "Read the current editor document.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() {
    return { content: [{ type: "text", text: documentText }], details: null };
  },
};

const root = createRoot(document.getElementById("root")!);
async function start() {
  const modelId = new URLSearchParams(location.search).get("model");
  const modelBinding = modelId
    ? (await import("./gateway-model")).createGatewayModel(modelId, location.origin)
    : createDemoModel();
  const { client } = await createWebHarness({
    ...modelBinding,
    tools: [readDocument],
    databaseName: modelId ? "pi-web-gateway-demo" : "pi-web-document-demo",
  });
  root.render(<>
    <header><h1>文档助手</h1><p>{modelId ? `已选择模型 ${modelId}。发送后，对话和模型请求读取的文档将交给应用网关。` : "编辑文档并发送消息。离线演示模型将调用工具，摘录文档内容。"}</p></header>
    <div className="pi-grid">
      <section className="pi-document">
        <label>当前文档<textarea data-testid="document" rows={10} maxLength={12000}
          defaultValue={documentText} onChange={event => { documentText = event.target.value; }} /></label>
      </section>
      <SessionPanel client={client} />
    </div>
  </>);
}
start().catch(error => root.render(<p role="alert">启动失败 · {String(error)}</p>));
