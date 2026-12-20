import { connectContentClient } from "@pi-web-harness/adapter-webextension/content";
import { Chat } from "@pi-web-harness/ui-react";
import { createRoot } from "react-dom/client";

// The chat inside the web page, as a content script. The background puts this
// file into the tab when the user picks "在网页中打开助手" from the context
// menu or presses the shortcut. Putting it in again closes it.
//
// It is a full client of the host in the background, which allows that
// because `contentClients` is on. The page tools come from `content.js`, as
// they do for the side panel: the tab in front is this one.

const scope = globalThis as { piWebPageChat?: () => void };

/**
 * Events that carry what the user types. Stopped at the host, so that the
 * site's own shortcuts do not fire while the user writes in the chat. A
 * listener the page adds in the capture phase still receives them, before
 * they arrive here: the threat model says what that means.
 */
const TYPED = [
  "keydown",
  "keyup",
  "keypress",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "paste",
];

function open() {
  // An element name no page stylesheet is written for.
  const host = document.createElement("pi-web-page-chat");
  // A closed root: the page's scripts get no `shadowRoot` to read the
  // conversation from. The browser test's copy of the extension says so in
  // its manifest, and gets an open one it can drive.
  const mode =
    chrome.runtime.getManifest().version_name === "test-open-root"
      ? "open"
      : "closed";
  const shadow = host.attachShadow({ mode });
  for (const type of TYPED)
    host.addEventListener(type, (event) => event.stopPropagation());
  const container = document.createElement("div");
  shadow.append(container);
  document.documentElement.append(host);

  const client = connectContentClient();
  const root = createRoot(container);
  const close = () => {
    delete scope.piWebPageChat;
    root.unmount();
    // Nothing of the chat stays connected: the background can sleep.
    client.disconnect();
    host.remove();
  };
  scope.piWebPageChat = close;
  root.render(
    <Chat
      client={client}
      layout="floating"
      defaultOpen
      locale="zh-CN"
      // Providers and keys are changed on the options page. The background
      // refuses those commands from a content script anyway.
      features={{ settings: false }}
      // Closing the window removes the chat from the page.
      onOpenChange={(next) => {
        if (!next) setTimeout(close);
      }}
      labels={{
        "chat.title": "网页助手",
        "chat.empty":
          "就这个网页提问。助手读取网页前会先征得你的同意。模型在扩展的选项页中设置。",
        "composer.placeholder": "例如：这个网页讲了什么？",
      }}
    />,
  );
}

if (scope.piWebPageChat) scope.piWebPageChat();
else open();
