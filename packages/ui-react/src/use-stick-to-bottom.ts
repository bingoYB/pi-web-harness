import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/** How close to the end counts as being at the end, in pixels. */
const SLACK = 48;

/**
 * Keep a scrolling element at its end while its content grows, until the user
 * scrolls away. Returns whether it is following, and a way to resume.
 */
export function useStickToBottom(
  ref: RefObject<HTMLElement | null>,
  /** Changes whenever the content does. */
  content: unknown,
) {
  const following = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onScroll = () => {
      const end =
        element.scrollHeight - element.scrollTop - element.clientHeight < SLACK;
      following.current = end;
      setAtEnd(end);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [ref]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `content` is the trigger, not an input
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    // Content also grows after it was drawn: Markdown that loads on demand,
    // an image, an answer's slot. While following, the end stays in view.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight;
    });
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [ref, content]);
  const resume = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    following.current = true;
    setAtEnd(true);
    element.scrollTop = element.scrollHeight;
  }, [ref]);
  return { atEnd, resume };
}
