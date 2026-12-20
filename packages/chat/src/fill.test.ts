import type { SlotProps } from "@pi-web-harness/ui-react";
import { describe, expect, it, vi } from "vitest";

// What a slot's function does with its element, without a browser: React's
// hooks hand the component a stand-in element and keep its effect, which the
// test then runs the way React would after a draw.

type Effect = () => undefined | (() => void);
const effects: Effect[] = [];
const root: { activeElement: unknown } = { activeElement: null };
class Control {
  constructor(readonly name: string) {}
  focus() {
    root.activeElement = this;
  }
}
const element = {
  filled: [] as string[],
  controls: [] as Control[],
  querySelectorAll() {
    return this.controls;
  },
  getRootNode: () => root,
  replaceChildren() {
    this.filled = [];
    this.controls = [];
  },
};
const focus = { current: -1 };
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  // The first ref is the element, the second where the focus was.
  useRef: (initial: unknown) =>
    initial === null ? { current: element } : focus,
  useEffect: (effect: Effect) => {
    effects.push(effect);
  },
}));
const { slotsOf } = await import("./mount.js");

const props = (status: SlotProps["status"]): SlotProps => ({
  sessionId: "s",
  status,
  waiting: false,
  send: async () => true,
});

describe("a slot's function", () => {
  it("fills the element with what it is given, and leaves it empty for the next draw", () => {
    const calls: string[] = [];
    const slots = slotsOf({
      headerActions(target, { status }) {
        (target as unknown as typeof element).filled.push(status);
        calls.push("draw");
        return () => calls.push("cleanup");
      },
    });
    // The memo around the component holds the function that draws.
    const Slot = slots?.headerActions as unknown as {
      type: (props: SlotProps) => unknown;
    };
    Slot.type(props("running"));
    const cleanup = effects.pop()?.();
    expect(element.filled).toEqual(["running"]);
    cleanup?.();
    expect(calls).toEqual(["draw", "cleanup"]);
    expect(element.filled).toEqual([]);
  });

  it("gives the focus back to the control in the same place when it draws again", () => {
    const slots = slotsOf({
      headerActions(target, { status }) {
        (target as unknown as typeof element).controls.push(
          new Control(`summarize ${status}`),
          new Control(`delete ${status}`),
        );
      },
    });
    const Slot = slots?.headerActions as unknown as {
      type: (props: SlotProps) => unknown;
    };
    Slot.type(props("idle"));
    const cleanup = effects.pop()?.();
    element.controls[1].focus();
    // A run starts: the slot is drawn again with the new status.
    cleanup?.();
    Slot.type(props("running"));
    effects.pop()?.();
    expect((root.activeElement as Control).name).toBe("delete running");
    // Without the focus inside, drawing again takes none.
    root.activeElement = null;
    focus.current = -1;
    Slot.type(props("completed"));
    effects.pop()?.();
    expect(root.activeElement).toBeNull();
  });
});
