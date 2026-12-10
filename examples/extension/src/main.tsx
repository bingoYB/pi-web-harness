import { connectExtensionClient } from "@pi-web/adapter-webextension/client";
import { SessionPanel } from "@pi-web/ui-react";
import { createRoot } from "react-dom/client";
import "@pi-web/ui-react/styles.css";
import "../../shared/demo.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
const client = connectExtensionClient();
createRoot(container).render(
  <>
    <header>
      <h1>网页文档助手</h1>
      <p>
        在目标网页点击扩展图标授予读取权限。发送消息后，模型将摘录选中文字或页面正文。未配置模型服务时使用离线演示模型。{" "}
        <button
          type="button"
          className="pi-link"
          data-testid="open-settings"
          onClick={() => void chrome.runtime.openOptionsPage()}
        >
          模型设置
        </button>
      </p>
    </header>
    <SessionPanel client={client} />
  </>,
);
