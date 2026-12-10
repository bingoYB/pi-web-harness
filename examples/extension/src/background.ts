import {
  hasEndpointPermission,
  startExtensionHost,
} from "@pi-web/adapter-webextension/background";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import type { HostTool } from "@pi-web/runtime-host";
import { demoReply, responseFormats } from "./a2ui-host";

const readDocument: HostTool = {
  name: "read_document",
  label: "读取当前网页",
  description:
    "Read the selection or visible text in the active, user-authorized tab.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute(_callId, _args, signal) {
    signal?.throwIfAborted();
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    if (tab?.id === undefined) throw new Error("未找到活动标签页。");
    let result: string | undefined;
    try {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () =>
          (
            window.getSelection()?.toString().trim() ||
            // biome-ignore lint/performance/useDomNodeTextContent: only rendered text is wanted, not scripts or hidden nodes
            document.body.innerText
          ).slice(0, 12000),
      });
      result = frame?.result;
    } catch {
      throw new Error("无法读取此标签页。请在普通网页点击扩展图标授权后重试。");
    }
    signal?.throwIfAborted();
    if (!result?.trim()) throw new Error("当前页面没有可读取的文字。");
    return { content: [{ type: "text", text: result }], details: null };
  },
};

const store = createIndexedDBStore("pi-extension-document-demo");
startExtensionHost({
  store,
  // Providers the user adds on the options page. Model requests leave from this worker.
  models: createProviderRegistry({
    store,
    // A service worker cannot load code on demand, so every kind listed here is in its bundle.
    kinds: [openAICompatible],
    // Runs until the user picks a model, so the example works offline.
    fallback: createDemoModel({ reply: demoReply }),
    canReach: hasEndpointPermission,
  }),
  tools: [readDocument],
  responseFormats,
});
chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
