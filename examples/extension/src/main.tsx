import {
  connectExtensionClient,
  requestEndpointPermission,
} from "@pi-web/adapter-webextension/client";
import { Chat } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";
import { a2ui } from "./a2ui-panel";
import "./panel.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
// The side panel is the chat app, talking to the host in the service worker.
createRoot(container).render(
  <Chat
    className="panel"
    client={connectExtensionClient()}
    locale="zh-CN"
    // The service worker bundles this kind only.
    providerKinds={["openai-compatible"]}
    // Asks for host access to the endpoint that was entered, and nothing wider.
    requestAccess={requestEndpointPermission}
    a2ui={a2ui}
    messages={{
      "chat.title": "网页文档助手",
      "chat.empty":
        "在目标网页点击扩展图标授予读取权限，然后发送消息。模型将摘录选中文字或页面正文。未配置模型服务时使用离线演示模型。",
      "composer.placeholder": "例如：请提取当前网页的要点",
    }}
  />,
);
