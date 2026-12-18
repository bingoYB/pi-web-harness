import { describe, expect, it } from "vitest";
import { followsAfterScroll } from "./use-stick-to-bottom.js";

/** A transcript 400 pixels high. */
const at = (scrollTop: number, scrollHeight: number) => ({
  scrollTop,
  scrollHeight,
  clientHeight: 400,
});

describe("followsAfterScroll", () => {
  it("follows at the end, even after the reader had left", () => {
    expect(followsAfterScroll(false, 0, at(600, 1000))).toBe(true);
    expect(followsAfterScroll(false, 0, at(570, 1000))).toBe(true);
  });

  it("stops when the reader moves up", () => {
    expect(followsAfterScroll(true, 600, at(300, 1000))).toBe(false);
  });

  it("goes on when content grew before the move to the end was reported", () => {
    // Moved to the end of 1000, then an answer added 300 pixels: the event
    // reads 300 pixels from the end, without the reader doing anything.
    expect(followsAfterScroll(true, 200, at(600, 1300))).toBe(true);
    expect(followsAfterScroll(true, 600, at(600, 1300))).toBe(true);
  });

  it("does not start following on a move down that stops short of the end", () => {
    expect(followsAfterScroll(false, 100, at(300, 1000))).toBe(false);
  });

  it("does not count a fraction of a pixel as a move up", () => {
    expect(followsAfterScroll(true, 600.5, at(600, 1300))).toBe(true);
  });
});
