import {
  type AnswerSlotProps,
  ChatView,
  type SlotProps,
} from "@pi-web-harness/ui-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type DomRenderer, type DomSlots, slotsOf } from "./mount.js";

/** A client for a chat drawn on a server: nothing is asked of it there. */
const client = new Proxy({}, { get: () => () => undefined }) as never;

describe("slots that fill an element", () => {
  it("become one component per function, kept for the same function", () => {
    const header: DomRenderer<SlotProps> = () => undefined;
    const answer: DomRenderer<AnswerSlotProps> = () => undefined;
    const first = slotsOf({ headerActions: header, afterAnswer: answer });
    const again = slotsOf({ headerActions: header });
    // An update that passes the same function keeps what it drew.
    expect(again?.headerActions).toBe(first?.headerActions);
    expect(first?.afterAnswer).not.toBe(first?.headerActions);
    expect(Object.keys(again ?? {})).toEqual(["headerActions"]);
    expect(slotsOf({ emptyState: undefined })).toEqual({});
    expect(slotsOf(undefined)).toBeUndefined();
  });

  it("each give the chat an element of their own in their place", () => {
    const empty = () => undefined;
    const slots: DomSlots = { emptyState: empty, headerActions: empty };
    const out = renderToStaticMarkup(
      createElement(ChatView, {
        client,
        locale: "en",
        slots: slotsOf(slots),
        suggestions: [{ label: "List features" }],
      }),
    );
    expect(out).toContain(
      '<div class="pi-header-actions" data-slot="header-actions"><div data-custom-part=""></div></div>',
    );
    expect(out).toContain(
      '<div class="pi-empty" data-slot="empty-state"><div data-custom-part=""></div><ul class="pi-suggestions"',
    );
  });
});
