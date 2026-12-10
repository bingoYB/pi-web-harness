import {
  hasEndpointPermission,
  startExtensionHost,
} from "@pi-web/adapter-webextension/background";
import { createDemoModel, createProviderRegistry } from "@pi-web/model-pi-ai";
import { openAICompatible } from "@pi-web/model-pi-ai/openai-compatible";
import { createIndexedDBStore } from "@pi-web/persistence";
import { demoReply, responseFormats } from "./a2ui-host";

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
  // The page is read by a content script, which is put into the tab in front
  // when a run starts. The user is asked before each of its tools runs.
  contentTools: { inject: "content.js" },
  responseFormats,
});
chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
