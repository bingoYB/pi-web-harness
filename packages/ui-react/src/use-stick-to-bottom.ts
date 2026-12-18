import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/** How close to the end counts as being at the end, in pixels. */
const SLACK = 48;

/** What `followsAfterScroll` reads of the scrolling element. */
export interface ScrollPosition {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Whether to go on following after a scroll event. At the end it follows. Away
 * from the end, only a move up stops it. The event of a move to the end comes
 * a frame later, and content may have grown meanwhile: that is not the reader
 * leaving.
 */
export function followsAfterScroll(
  following: boolean,
  /** The `scrollTop` at the previous event. */
  previous: number,
  position: ScrollPosition,
): boolean {
  const { scrollTop, scrollHeight, clientHeight } = position;
  if (scrollHeight - scrollTop - clientHeight < SLACK) return true;
  // A pixel of slack for positions that are not whole numbers.
  if (scrollTop < previous - 1) return false;
  return following;
}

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
    let previous = element.scrollTop;
    const onScroll = () => {
      following.current = followsAfterScroll(
        following.current,
        previous,
        element,
      );
      previous = element.scrollTop;
      setAtEnd(following.current);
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
