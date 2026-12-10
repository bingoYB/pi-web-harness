import { chatStyles } from "./chat-styles.js";

// One sheet per document, shared by every chat mounted in it.
const sheets = new WeakMap<Document, CSSStyleSheet>();

/**
 * Give a shadow root the chat's styles. A constructed stylesheet is not
 * inline style, so a strict Content Security Policy admits it without an
 * exception. Browsers without one get a style element, which such a policy
 * admits only with the `nonce` the page serves.
 */
export function adoptChatStyles(root: ShadowRoot, nonce?: string) {
  const doc = root.ownerDocument;
  const Sheet = doc.defaultView?.CSSStyleSheet;
  if (
    Sheet &&
    "adoptedStyleSheets" in root &&
    "replaceSync" in Sheet.prototype
  ) {
    let sheet = sheets.get(doc);
    if (!sheet) {
      sheet = new Sheet();
      sheet.replaceSync(chatStyles);
      sheets.set(doc, sheet);
    }
    if (!root.adoptedStyleSheets.includes(sheet))
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    return;
  }
  if (root.querySelector("style[data-pi-web-chat]")) return;
  const style = doc.createElement("style");
  style.setAttribute("data-pi-web-chat", "");
  if (nonce) style.nonce = nonce;
  style.textContent = chatStyles;
  root.prepend(style);
}

/**
 * The shadow root to render the chat into. It is the element's own when the
 * element can have one, so that `::part()` and custom properties apply to the
 * element the application wrote. Otherwise it belongs to a child created here.
 */
export function chatRoot(element: Element, nonce?: string): ShadowRoot {
  let root = element.shadowRoot;
  if (!root) {
    try {
      root = element.attachShadow({ mode: "open" });
    } catch {
      // Elements such as `ul` or `button` cannot host a shadow tree.
      const host = element.ownerDocument.createElement("div");
      host.setAttribute("data-pi-web-chat", "");
      element.append(host);
      root = host.attachShadow({ mode: "open" });
    }
  }
  adoptChatStyles(root, nonce);
  return root;
}
