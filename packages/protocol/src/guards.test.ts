import { describe, expect, it } from "vitest";
import {
  isHarnessEvent,
  isMessage,
  isProbeResult,
  isSession,
  PROTOCOL_VERSION,
} from "./index.js";

const message = (parts: unknown[]) => ({
  id: "m1",
  role: "assistant",
  parts,
  createdAt: 1,
});

// What docs/versioning.md promises: within a major version the protocol only
// grows, and a client older than its host keeps working.
describe("what a client makes of a newer host", () => {
  it("accepts a message with a kind of part it does not know, and still checks the kinds it knows", () => {
    const later = { type: "citation", url: "https://example.org", note: 7 };
    expect(isMessage(message([{ type: "text", text: "Hi" }, later]))).toBe(
      true,
    );
    expect(
      isSession({
        id: "s1",
        title: "",
        createdAt: 1,
        updatedAt: 1,
        sequence: 0,
        run: null,
        messages: [message([later])],
      }),
    ).toBe(true);
    // A part it knows has to be well formed.
    expect(isMessage(message([{ type: "text" }]))).toBe(false);
    expect(isMessage(message([{ type: "image", attachmentId: "a" }]))).toBe(
      false,
    );
    // Something that names no kind is not a part.
    expect(isMessage(message([{ text: "Hi" }]))).toBe(false);
    expect(isMessage(message([{ type: "" }]))).toBe(false);
    expect(isMessage(message(["text"]))).toBe(false);
  });

  it("drops an event of a kind it does not know, which shows as a gap in the sequence", () => {
    expect(
      isHarnessEvent({ kind: "message.pinned", sessionId: "s1", sequence: 4 }),
    ).toBe(false);
    expect(
      isHarnessEvent({
        kind: "session.updated",
        sessionId: "s1",
        sequence: 5,
        title: "A",
        updatedAt: 1,
      }),
    ).toBe(true);
  });

  it("accepts a failed connection test whose reason it does not know", () => {
    expect(
      isProbeResult({
        ok: false,
        reason: "quota_exhausted",
        detail: "No credit",
      }),
    ).toBe(true);
    expect(isProbeResult({ ok: false, reason: 4, detail: "" })).toBe(false);
    expect(isProbeResult({ ok: false, reason: "unreachable" })).toBe(false);
  });

  it("speaks one protocol version", () => {
    expect(PROTOCOL_VERSION).toBe(2);
  });
});
