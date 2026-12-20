import { Chat } from "@pi-web-harness/ui-react";
import { createRoot } from "react-dom/client";
import "./pages.css";
import { documentTool, startHarness } from "./harness";

// The page's own content: a document the user edits. The assistant floats over it.
let documentText =
  "评审记录\n网页与扩展共用一个对话界面。文档由各自的宿主读取，对话保存在本地浏览器中。";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
const root = createRoot(container);
async function start() {
  const { client, gatewayModel } = await startHarness({
    tools: [documentTool(() => documentText)],
  });
  root.render(
    <>
      <header>
        <h1>文档助手</h1>
        <p>
          {gatewayModel
            ? `已选择模型 ${gatewayModel}。发送后，对话和模型请求读取的文档将交给应用网关。`
            : "编辑文档，然后点击右下角的按钮打开助手。未配置模型服务时，离线演示模型将调用工具，摘录文档内容。"}{" "}
          不使用框架的嵌入方式：<a href="./embed.html">函数调用</a>、
          <a href="./element.html">自定义元素</a>
        </p>
      </header>
      <section className="pi-document">
        <label>
          当前文档
          <textarea
            data-testid="document"
            rows={12}
            maxLength={12000}
            defaultValue={documentText}
            onChange={(event) => {
              documentText = event.target.value;
            }}
          />
        </label>
      </section>
      {/* One component is the whole chat app. It shares this page's React. */}
      <Chat
        client={client}
        layout="floating"
        locale="zh-CN"
        labels={{ "composer.placeholder": "例如：请提取当前文档的要点" }}
      />
    </>,
  );
}
start().catch((error) =>
  root.render(<p role="alert">启动失败 · {String(error)}</p>),
);
