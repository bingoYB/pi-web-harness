import {
  connectExtensionClient,
  requestEndpointPermission,
} from "@pi-web/adapter-webextension/client";
import { ProviderSettings } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";
import "@pi-web/ui-react/provider-settings.css";
import "../../shared/demo.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
createRoot(container).render(
  <>
    <header>
      <h1>模型设置</h1>
      <p>
        添加你自己的模型服务。保存时浏览器会询问是否允许扩展访问该地址，对话请求由扩展直接发往该服务。
      </p>
    </header>
    <ProviderSettings
      client={connectExtensionClient()}
      // The service worker bundles this kind only.
      kinds={["openai-compatible"]}
      // Asks for host access to the endpoint that was entered, and nothing wider.
      requestAccess={requestEndpointPermission}
    />
  </>,
);
