import type { Message, Part, Session } from "@pi-web/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTranslator, TextContext } from "./i18n.js";
import type { PartRenderers } from "./renderers.js";
import { Transcript } from "./transcript.js";

const usage = {
  input: 10,
  output: 4,
  cacheRead: 5,
  cacheWrite: 0,
  totalTokens: 19,
};
let next = 0;
const message = (role: Message["role"], ...parts: Part[]): Message => ({
  id: `m${next++}`,
  role,
  parts,
  createdAt: next,
});
const text = (value: string): Part => ({ type: "text", text: value });
const session = (messages: Message[], run: Session["run"] = null): Session => ({
  id: "s",
  title: "t",
  createdAt: 1,
  updatedAt: 1,
  sequence: 1,
  run,
  messages,
});
const html = (
  value: Session | null,
  renderers?: PartRenderers,
  error?: string,
) =>
  renderToStaticMarkup(
    <TextContext.Provider value={createTranslator("en")}>
      <Transcript session={value} renderers={renderers} error={error} />
    </TextContext.Provider>,
  );
const count = (out: string, needle: string) => out.split(needle).length - 1;

const toolRun = () => [
  message("user", text("read it")),
  {
    ...message("assistant", {
      type: "tool-call",
      id: "c1",
      name: "read_document",
      args: { path: "<b>a</b>" },
      status: "completed",
    }),
    usage,
  },
  message("tool", {
    type: "tool-result",
    toolCallId: "c1",
    name: "read_document",
    text: "<img src=x onerror=alert(1)> body",
    isError: false,
  }),
  { ...message("assistant", text("Done.")), usage },
];

describe("the transcript", () => {
  it("draws a tool call together with its result, once", () => {
    const out = html(session(toolRun()));
    expect(count(out, 'data-part="tool-call"')).toBe(1);
    expect(count(out, 'data-part="tool-result"')).toBe(1);
    // The result sits inside the call's card, and the tool message adds nothing of its own.
    expect(out).toMatch(
      /data-part="tool-call"[^>]*data-status="completed".*data-part="tool-result".*<\/details>/s,
    );
    expect(count(out, 'data-role="tool"')).toBe(0);
    expect(count(out, 'data-testid="usage"')).toBe(2);
    expect(out).toContain("15 in, 5 cached · 4 out tokens");
  });

  it("shows arguments and results as text, whatever they contain", () => {
    const out = html(session(toolRun()));
    expect(out).not.toMatch(/<img|<b>/);
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt; body");
    expect(out).toContain("&lt;b&gt;a&lt;/b&gt;");
  });

  it("draws a result whose call is not on screen by itself", () => {
    const [, , result] = toolRun();
    const out = html(session([result]));
    expect(count(out, 'data-role="tool"')).toBe(1);
    expect(count(out, 'data-part="tool-result"')).toBe(1);
  });

  it("uses the application's renderer for a tool, and for a kind of part", () => {
    const out = html(session(toolRun()), {
      tools: {
        read_document: ({ call, result }) => (
          <i>
            {call.name}:{result?.text.length}
          </i>
        ),
      },
      text: ({ part }) => <u>{part.text.toUpperCase()}</u>,
    });
    expect(out).toContain("<i>read_document:33</i>");
    expect(out).toContain("<u>DONE.</u>");
    // What the user wrote is never handed to a renderer for replies.
    expect(out).toContain('<p class="pi-text">read it</p>');
  });

  it("draws the latest messages of a long session and offers the earlier ones", () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      message(i % 2 ? "assistant" : "user", text(`message ${i}`)),
    );
    const out = html(session(many));
    expect(count(out, "<article")).toBe(60);
    expect(out).toContain("message 149");
    expect(out).not.toContain("message 89<");
    expect(out).toContain("Show 60 earlier messages");
    expect(html(session(many.slice(0, 60)))).not.toContain("earlier messages");
  });

  it("says why a run did not finish", () => {
    const failed = html(
      session(toolRun(), {
        id: "r",
        status: "failed",
        startedAt: 1,
        endedAt: 2,
        error: { code: "PROVIDER_ERROR", message: "401 <b>bad key</b>" },
        usage,
      }),
    );
    expect(failed).toContain("The model provider reported an error.");
    expect(failed).toContain("401 &lt;b&gt;bad key&lt;/b&gt;");
    expect(failed).toContain("This run: 15 in, 5 cached · 4 out tokens");
    const interrupted = html(
      session(toolRun(), { id: "r", status: "interrupted", startedAt: 1 }),
    );
    expect(interrupted).toContain("This run was interrupted.");
    expect(html(null, undefined, "Host is gone")).toContain("Host is gone");
  });

  it("invites a first message when there is nothing yet", () => {
    expect(html(null)).toContain("Send a message to start.");
    expect(html(session([]))).toContain("Send a message to start.");
  });
});
