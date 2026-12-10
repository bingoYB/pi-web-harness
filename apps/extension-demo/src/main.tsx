import { createRoot } from "react-dom/client";
import { connectExtensionClient } from "@pi-web/adapter-webextension/client";
import { SessionPanel } from "@pi-web/ui-react";
import "@pi-web/ui-react/styles.css";
import "../../demo.css";

const client = connectExtensionClient();
createRoot(document.getElementById("root")!).render(<>
  <header>
    <h1>网页文档助手</h1>
    <p>在目标网页点击扩展图标授予读取权限。发送消息后，离线演示模型将摘录选中文字或页面正文。</p>
  </header>
  <SessionPanel client={client} />
</>);
