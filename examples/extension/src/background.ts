import { startExtensionHost } from "@pi-web-harness/adapter-webextension/background";
import {
  createDemoModel,
  createProviderRegistry,
} from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";
import { demoReply, responseFormats } from "./a2ui-host";

/**
 * What the offline demo model answers. "慢慢数到 600" makes it count that far
 * at twenty tokens a second, which is a run long enough to close the panel on.
 */
function reply(input: string) {
  const own = demoReply?.(input);
  if (own !== undefined || !input.includes("慢慢数")) return own;
  const to = Math.min(Number(/\d+/.exec(input)?.[0] ?? 300), 3000);
  return {
    text: `${Array.from({ length: to }, (_, i) => i + 1).join(" ")} 数完了。`,
    tokensPerSecond: 20,
  };
}

/**
 * The extension API. Firefox's `browser` returns promises in Manifest V2 as
 * well; its `chrome` does so only in Manifest V3.
 */
const ext: typeof chrome =
  (globalThis as { browser?: typeof chrome }).browser ?? chrome;

startExtensionHost({
  databaseName: "pi-extension-document-demo",
  // Providers the user adds on the options page. Model requests leave from
  // this background: Chrome's service worker, Firefox's event page. The
  // registry keeps them in the host's database, and its connection test
  // asks the extension's host permissions whether an endpoint is reachable.
  models: createProviderRegistry({
    // The background is one script that loads no code on demand, so every
    // kind listed here is in its bundle.
    kinds: [openAICompatible],
    // Runs until the user picks a model, so the example works offline.
    fallback: createDemoModel({ reply }),
  }),
  // The page is read by a content script, which is put into the tab in front
  // when a run starts. The user is asked before each of its tools runs.
  contentTools: { inject: "content.js" },
  // The chat inside a web page, `page-chat.js`, is a client of its own. It
  // may do what the side panel does, except change providers and keys.
  contentClients: true,
  responseFormats,
  // On by default: while a run is going the worker stays awake, and only then.
  // The measurement in `e2e/lifetime.mjs` turns it off through its copy of
  // the manifest, to show what happens without it.
  keepAlive: ext.runtime.getManifest().version_name !== "no-keep-alive",
});

/**
 * Put the chat into the page of a tab, or take it out again. The context
 * menu and the shortcut both grant `activeTab` for that tab.
 */
function togglePageChat(tabId: number | undefined) {
  if (tabId === undefined) return;
  void ext.scripting
    .executeScript({ target: { tabId }, files: ["page-chat.js"] })
    // A browser page, or a tab the extension may not access.
    .catch(() => undefined);
}

/** Firefox's sidebar, which takes the place of Chrome's side panel there. */
const sidebar = (
  globalThis as { browser?: { sidebarAction?: { toggle(): Promise<void> } } }
).browser?.sidebarAction;
// Chrome opens the side panel from the toolbar button by itself. Firefox
// opens a sidebar only from a user action, and the button's click is one.
if (sidebar)
  // `action` in Manifest V3, `browserAction` in V2.
  (ext.action ?? ext.browserAction)?.onClicked.addListener(
    () => void sidebar.toggle(),
  );

ext.runtime.onInstalled.addListener(() => {
  void ext.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
  ext.contextMenus.create({
    id: "page-chat",
    title: "在网页中打开助手",
    contexts: ["page", "selection"],
  });
});
ext.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "page-chat") togglePageChat(tab?.id);
});
ext.commands.onCommand.addListener((command, tab) => {
  if (command === "page-chat") togglePageChat(tab?.id);
});
