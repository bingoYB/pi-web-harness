import { describe, expect, it } from "vitest";
import {
  isCommand,
  isHarnessEvent,
  isHostInfo,
  isMessage,
  isProbeResult,
  isProviderInfo,
  isSession,
  isThinkingLevel,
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

  it("accepts a run that failed with an error code it does not know", () => {
    const failed = (error: unknown) => ({
      kind: "run.updated",
      sessionId: "s1",
      sequence: 2,
      run: { id: "r1", status: "failed", startedAt: 1, endedAt: 2, error },
    });
    for (const code of ["TURN_LIMIT", "BUDGET_SPENT"])
      expect(isHarnessEvent(failed({ code, message: "Stopped" }))).toBe(true);
    expect(isHarnessEvent(failed({ code: "", message: "Stopped" }))).toBe(
      false,
    );
    expect(isHarnessEvent(failed({ code: "RUN_FAILED" }))).toBe(false);
  });

  it("accepts a provider of a kind it does not know", () => {
    const provider = (kind: unknown) => ({
      id: "lab",
      name: "Lab",
      kind,
      baseUrl: "https://llm.test/v1",
      models: [],
      credential: { configured: false },
    });
    for (const kind of ["openai-responses", "azure-openai", "google-genai"])
      expect(isProviderInfo(provider(kind))).toBe(true);
    for (const kind of ["", "OpenAI", "kind with spaces", 7])
      expect(isProviderInfo(provider(kind))).toBe(false);
  });

  it("reads the kinds of endpoint a host takes, and accepts one it does not know", () => {
    const host = (fields: Record<string, unknown> = {}) => ({
      protocol: [2],
      capabilities: ["providers"],
      ...fields,
    });
    // A host from before the field, or one without a provider registry.
    expect(isHostInfo(host())).toBe(true);
    expect(
      isHostInfo(
        host({
          providerKinds: ["builtin", "openai-compatible", "google-genai"],
        }),
      ),
    ).toBe(true);
    expect(isHostInfo(host({ providerKinds: [] }))).toBe(true);
    for (const providerKinds of ["openai-compatible", [""], ["OpenAI"], [7]])
      expect(isHostInfo(host({ providerKinds }))).toBe(false);
  });

  it("speaks one protocol version", () => {
    expect(PROTOCOL_VERSION).toBe(2);
  });
});

describe("an approval", () => {
  const runUpdated = (approval: Record<string, unknown>) => ({
    kind: "run.updated",
    sessionId: "s1",
    sequence: 3,
    run: {
      id: "r1",
      status: "running",
      startedAt: 1,
      approvals: [approval],
    },
  });
  const bare = {
    id: "a1",
    toolCallId: "c1",
    tool: "delete_bookmark",
    args: {},
  };

  it("needs no more than the tool and its arguments, as from a 1.0 host", () => {
    expect(isHarnessEvent(runUpdated(bare))).toBe(true);
    expect(isHarnessEvent(runUpdated({ ...bare, tool: "" }))).toBe(false);
    const { args: _args, ...noArgs } = bare;
    expect(isHarnessEvent(runUpdated(noArgs))).toBe(false);
  });

  it("carries the host's description of the call, and what the prompt may offer", () => {
    const described = {
      ...bare,
      title: "Delete bookmark",
      target: "React performance notes",
      description: "It moves to the trash, where it can be restored.",
      destructive: true,
      remember: false,
      expiresAt: 1_700_000_120_000,
    };
    expect(isHarnessEvent(runUpdated(described))).toBe(true);
    // A field of the wrong kind makes the event invalid, so it is not drawn.
    for (const wrong of [
      { title: 4 },
      { target: null },
      { description: ["a"] },
      { destructive: "yes" },
      { remember: 0 },
      { expiresAt: -1 },
      { expiresAt: "soon" },
    ])
      expect(isHarnessEvent(runUpdated({ ...described, ...wrong }))).toBe(
        false,
      );
    // What a later host adds is ignored.
    expect(isHarnessEvent(runUpdated({ ...described, severity: 3 }))).toBe(
      true,
    );
  });
});

describe("a reasoning level", () => {
  const start = { v: 2, type: "run.start", sessionId: "s1", requestId: "r1" };
  const commands = [
    { ...start, input: "Hi" },
    { v: 2, type: "run.resume", sessionId: "s1", requestId: "r1" },
  ];
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

  it("is optional on run.start and run.resume, so a client from before it still passes", () => {
    for (const command of commands) expect(isCommand(command)).toBe(true);
  });

  it("is one of pi's levels", () => {
    for (const command of commands)
      for (const thinkingLevel of levels) {
        expect(isThinkingLevel(thinkingLevel)).toBe(true);
        expect(isCommand({ ...command, thinkingLevel })).toBe(true);
      }
    for (const wrong of ["extreme", "HIGH", "", " low", 2, true, null, {}]) {
      expect(isThinkingLevel(wrong)).toBe(false);
      for (const command of commands)
        expect(isCommand({ ...command, thinkingLevel: wrong })).toBe(false);
    }
    // A name an object has without saying so is not a level.
    expect(isThinkingLevel("toString")).toBe(false);
    expect(isThinkingLevel("constructor")).toBe(false);
  });
});

describe("a tool call and its result", () => {
  const call = {
    type: "tool-call",
    id: "c1",
    name: "search_bookmarks",
    args: {},
    status: "completed",
  };
  const result = {
    type: "tool-result",
    toolCallId: "c1",
    name: "search_bookmarks",
    text: "3 found",
    isError: false,
  };

  it("may name the tool by its label, which is text", () => {
    expect(isMessage(message([call]))).toBe(true);
    expect(isMessage(message([{ ...call, label: "Search bookmarks" }]))).toBe(
      true,
    );
    for (const label of [4, null, { text: "x" }])
      expect(isMessage(message([{ ...call, label }]))).toBe(false);
  });

  it("may carry details for clients, of any shape", () => {
    for (const details of [{ ids: ["b1"] }, ["b1"], "b1", 3, null])
      expect(isMessage(message([{ ...result, details }]))).toBe(true);
  });
});
