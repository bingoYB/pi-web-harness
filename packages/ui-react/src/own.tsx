import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { adoptOwnStyles } from "./shadow.js";

/**
 * Style sheets for the application's own content in the chat: CSS text, or
 * constructed sheets of the document the chat is in.
 */
export type ChatStyles = readonly (string | CSSStyleSheet)[];

export const StylesContext = createContext<ChatStyles | undefined>(undefined);

/**
 * Content of the application's own: what a slot or a renderer draws. Given
 * `styles`, it is drawn in a shadow root of its own that holds them and none
 * of the chat's, so that neither reaches the other.
 */
export function Own({ children }: { children: ReactNode }) {
  const styles = useContext(StylesContext);
  if (!styles?.length) return children;
  return <Styled styles={styles}>{children}</Styled>;
}

function Styled({
  styles,
  children,
}: {
  styles: ChatStyles;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    // Without constructed sheets, the chat's own style element carries the page's nonce.
    const nonce =
      (element.getRootNode() as ParentNode).querySelector<HTMLStyleElement>(
        "style[data-pi-web-chat]",
      )?.nonce || undefined;
    adoptOwnStyles(shadow, styles, nonce);
    setRoot(shadow);
  }, [styles]);
  return (
    <div ref={host} className="pi-own" data-own="">
      {root && createPortal(children, root)}
    </div>
  );
}
