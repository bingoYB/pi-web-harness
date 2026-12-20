import {
  type AnswerSlotProps,
  type ApprovalProps,
  type ChatOptions,
  type ChatSlots,
  ChatView,
  chatRoot,
  type PartProps,
  type PartRenderers,
  type SlotProps,
  type TextPart,
  type ThinkingPart,
  type ToolProps,
  type ChatHandle as ViewHandle,
} from "@pi-web-harness/ui-react";
import {
  type ComponentType,
  createElement,
  createRef,
  memo,
  useEffect,
  useRef,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

/**
 * Draws one part, or one slot, into an element. It is called again whenever
 * what it is given changes, for example with each piece of a streaming reply,
 * after the function it returned last time has run. The element is emptied in
 * between. Write text with `textContent`: a part is model output and must not
 * be parsed as HTML.
 */
export type DomRenderer<P> = (
  element: HTMLElement,
  props: P,
  // biome-ignore lint/suspicious/noConfusingVoidType: a renderer may return nothing
) => void | (() => void);

/** The same choices as the React components have, for code without React. */
export interface DomRenderers {
  text?: DomRenderer<PartProps<TextPart>>;
  thinking?: DomRenderer<PartProps<ThinkingPart>>;
  /**
   * Every tool call that has no renderer of its own in `tools`. It gets the
   * call with its `label`, and the result with the `details` the tool handed
   * to clients, if any. Check the shape of `details`, and write what it holds
   * with `textContent`, as for any other part.
   */
  toolCall?: DomRenderer<ToolProps>;
  /** By tool name. */
  tools?: Record<string, DomRenderer<ToolProps>>;
  /**
   * Every question before a tool call, in place of the default prompt. It is
   * called again when the prompt can be answered. Do not move the focus into
   * it, and disable its buttons while `armed` is false.
   */
  approval?: DomRenderer<ApprovalProps>;
}

/**
 * Places in the chat for the page's own content, as functions that fill an
 * element. The element is in the chat's shadow root: style what you put there
 * with a `part` name and `::part()` from the page, or give the chat the page's
 * own CSS in `styles`.
 */
export interface DomSlots {
  /** An empty conversation, in place of the note that invites a first message. */
  emptyState?: DomRenderer<SlotProps>;
  /**
   * Below each answer once its run has ended. `turn` holds the tool results,
   * which are tool output: write what you take from them as text.
   */
  afterAnswer?: DomRenderer<AnswerSlotProps>;
  /** The header, before the chat's own buttons. */
  headerActions?: DomRenderer<SlotProps>;
}

export interface MountOptions extends Omit<ChatOptions, "renderers" | "slots"> {
  renderers?: DomRenderers;
  slots?: DomSlots;
  /**
   * The nonce of the page's Content Security Policy. Needed only in a browser
   * without constructable stylesheets.
   */
  nonce?: string;
}

/** A chat that `mountChat` put on the page. */
export interface ChatHandle extends ViewHandle {
  /** Change options. Anything left out keeps its value. */
  update(options: Partial<MountOptions>): void;
  /** Remove the chat from the page. The handle is of no use afterwards. */
  unmount(): void;
}

// One component per function, so that React keeps the element between draws.
const wrapped = new WeakMap<DomRenderer<never>, ComponentType<never>>();
const FOCUSABLE = "a[href],button,input,select,textarea,[tabindex]";
const controls = (element: HTMLElement) => [
  ...element.querySelectorAll<HTMLElement>(FOCUSABLE),
];

function component<P extends object>(render: DomRenderer<P>): ComponentType<P> {
  const known = wrapped.get(render as DomRenderer<never>);
  if (known) return known as unknown as ComponentType<P>;
  // Drawn again only when what it is given changed.
  const DomPart = memo(function DomPart(props: P) {
    const ref = useRef<HTMLDivElement>(null);
    // The control that had the focus when the element was emptied, by
    // position, so that drawing again does not take the focus away.
    const focused = useRef(-1);
    useEffect(() => {
      const element = ref.current;
      if (!element) return;
      const cleanup = render(element, props);
      controls(element)[focused.current]?.focus();
      return () => {
        const active = (element.getRootNode() as Document | ShadowRoot)
          .activeElement as HTMLElement | null;
        focused.current = active ? controls(element).indexOf(active) : -1;
        cleanup?.();
        element.replaceChildren();
      };
    });
    return createElement("div", { ref, "data-custom-part": "" });
  });
  wrapped.set(
    render as DomRenderer<never>,
    DomPart as unknown as ComponentType<never>,
  );
  return DomPart as unknown as ComponentType<P>;
}

/** The slots as components. Exported for the tests, not from the package. */
export function slotsOf(dom: DomSlots | undefined): ChatSlots | undefined {
  if (!dom) return undefined;
  return Object.fromEntries(
    Object.entries(dom).flatMap(([name, render]) =>
      render ? [[name, component(render as DomRenderer<never>)]] : [],
    ),
  );
}

function renderersOf(dom: DomRenderers | undefined): PartRenderers | undefined {
  if (!dom) return undefined;
  return {
    ...(dom.text && { text: component(dom.text) }),
    ...(dom.thinking && { thinking: component(dom.thinking) }),
    ...(dom.toolCall && { toolCall: component(dom.toolCall) }),
    ...(dom.approval && { approval: component(dom.approval) }),
    ...(dom.tools && {
      tools: Object.fromEntries(
        Object.entries(dom.tools).map(([name, render]) => [
          name,
          component(render),
        ]),
      ),
    }),
  };
}

/**
 * Put the chat app into an element of the page. The page needs no framework:
 * the chat brings what it draws with. It lives in a shadow root on the
 * element, so its styles and the page's stay apart.
 *
 * ```ts
 * const chat = mountChat(document.querySelector("#assistant"), {
 *   client,
 *   layout: "floating",
 * });
 * chat.send("Summarize this page.");
 * ```
 */
export function mountChat(element: Element, options: MountOptions): ChatHandle {
  const shadow = chatRoot(element, options.nonce);
  const container = element.ownerDocument.createElement("div");
  container.setAttribute("data-pi-web-chat-root", "");
  // The window fills this box, so the box takes the height of the element.
  container.style.height = "100%";
  shadow.append(container);
  const root = createRoot(container);
  const view = createRef<ViewHandle>();
  let current = options;
  let mounted = true;
  // The renderers are converted once per set, so that an update of another option keeps them.
  let dom = current.renderers;
  let renderers = renderersOf(dom);
  let domSlots = current.slots;
  let slots = slotsOf(domSlots);
  const draw = () => {
    if (current.renderers !== dom) {
      dom = current.renderers;
      renderers = renderersOf(dom);
    }
    if (current.slots !== domSlots) {
      domSlots = current.slots;
      slots = slotsOf(domSlots);
    }
    const { renderers: _dom, slots: _slots, nonce: _nonce, ...rest } = current;
    return createElement(ChatView, { ...rest, renderers, slots, ref: view });
  };
  // Drawn at once, so that the handle works as soon as it is returned.
  flushSync(() => root.render(draw()));
  const api = (): ViewHandle => {
    if (!mounted || !view.current) throw new Error("This chat was unmounted.");
    return view.current;
  };
  return {
    open: () => api().open(),
    close: () => api().close(),
    send: (text) => api().send(text),
    newSession: () => api().newSession(),
    select: (sessionId) => api().select(sessionId),
    update(next) {
      if (!mounted) return;
      current = { ...current, ...next };
      root.render(draw());
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      root.unmount();
      container.remove();
    },
  };
}
