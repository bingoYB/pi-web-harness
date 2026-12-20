import type { Message, Part, Session } from "@pi-web-harness/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatView } from "./chat.js";
import { createTranslator, TextContext } from "./i18n.js";
import { type AnswerSlotProps, answersOf, type SlotProps } from "./slots.js";
import { Transcript, type TranscriptProps } from "./transcript.js";

let next = 0;
const message = (
  role: Message["role"],
  runId: string | undefined,
  ...parts: Part[]
): Message => ({
  id: `m${next++}`,
  role,
  parts,
  createdAt: next,
  ...(runId ? { runId } : {}),
});
const text = (value: string): Part => ({ type: "text", text: value });
const call = (id: string): Part => ({
  type: "tool-call",
  id,
  name: "search_bookmarks",
  args: { query: "<b>q</b>" },
  status: "completed",
});
const result = (id: string, value: string): Part => ({
  type: "tool-result",
  toolCallId: id,
  name: "search_bookmarks",
  text: value,
  isError: false,
});
const session = (messages: Message[], run: Session["run"] = null): Session => ({
  id: "s",
  title: "t",
  createdAt: 1,
  updatedAt: 1,
  sequence: 1,
  run,
  messages,
});

/** Two runs: one that searched and answered, and one that answered at once. */
function twoRuns() {
  const first = [
    message("user", "r1", text("find it")),
    message("assistant", "r1", call("c1")),
    message("tool", "r1", result("c1", '[{"url":"https://a.example"}]')),
    message("assistant", "r1", text("Here it is.")),
  ];
  const second = [
    message("user", "r2", text("thanks")),
    message("assistant", "r2", text("You are welcome.")),
  ];
  return { first, second, all: [...first, ...second] };
}

describe("the answers of a session", () => {
  it("are the last assistant message of each run, with the messages since the answer before", () => {
    const { first, second, all } = twoRuns();
    const answers = answersOf(all, undefined);
    expect([...answers.keys()]).toEqual([first[3].id, second[1].id]);
    expect(answers.get(first[3].id)).toEqual({
      message: first[3],
      turn: first,
      latest: false,
    });
    expect(answers.get(second[1].id)).toEqual({
      message: second[1],
      turn: second,
      latest: true,
    });
  });

  it("keep their identity while nothing in them changed", () => {
    const { first, second, all } = twoRuns();
    const before = answersOf(all, undefined);
    // Drawn again with the same messages in a new list: the same answers.
    const again = answersOf([...all], undefined, before);
    expect(again.get(first[3].id)).toBe(before.get(first[3].id));
    expect(again.get(second[1].id)).toBe(before.get(second[1].id));
    // A third run that ended: the second answer is no longer the latest.
    const third = [
      message("user", "r3", text("and now?")),
      message("assistant", "r3", text("Now this.")),
    ];
    const after = answersOf([...all, ...third], undefined, again);
    expect(after.get(first[3].id)).toBe(before.get(first[3].id));
    expect(after.get(second[1].id)).not.toBe(before.get(second[1].id));
    expect(after.get(second[1].id)?.latest).toBe(false);
  });

  it("leave out the run that is still going", () => {
    const { first, all } = twoRuns();
    expect([...answersOf(all, "r2").keys()]).toEqual([first[3].id]);
    // Its own input does not end the run before it.
    expect([...answersOf(first.slice(0, 2), "r1").keys()]).toEqual([]);
  });

  it("stay one per run when the user added input while it went on", () => {
    const run = [
      message("user", "r", text("find it")),
      message("assistant", "r", call("c1")),
      message("user", "r", text("only this week")),
      message("tool", "r", result("c1", "[]")),
      message("assistant", "r", text("Nothing this week.")),
    ];
    const answers = answersOf(run, undefined);
    expect([...answers.keys()]).toEqual([run[4].id]);
    expect(answers.get(run[4].id)?.turn).toEqual(run);
  });

  it("follow the user's messages from a host that names no run", () => {
    const messages = [
      message("user", undefined, text("a")),
      message("assistant", undefined, text("A")),
      message("user", undefined, text("b")),
      message("assistant", undefined, call("c")),
      message("assistant", undefined, text("B")),
    ];
    expect([...answersOf(messages, undefined).keys()]).toEqual([
      messages[1].id,
      messages[4].id,
    ]);
    // While a run goes, the message being written is not an answer yet.
    expect([...answersOf(messages, "r").keys()]).toEqual([messages[1].id]);
  });
});

const transcript = (props: TranscriptProps) =>
  renderToStaticMarkup(
    <TextContext.Provider value={createTranslator("en")}>
      <Transcript {...props} />
    </TextContext.Provider>,
  );

describe("the slot below an answer", () => {
  it("is drawn inside each answer, with the turn's tool results to read", () => {
    const { all } = twoRuns();
    const seen: Omit<AnswerSlotProps, "send">[] = [];
    const out = transcript({
      session: session(all),
      afterAnswer: ({ message, turn, latest }) => {
        seen.push({ message, turn, latest });
        const found = turn
          .flatMap((one) => one.parts)
          .flatMap((part) => (part.type === "tool-result" ? [part.text] : []));
        return <i data-latest={latest}>{found.join(",") || "none"}</i>;
      },
    });
    expect(seen.map((one) => one.message.id)).toEqual([all[3].id, all[5].id]);
    // Inside the answer's article, after its text and before its usage.
    expect(out).toMatch(
      /Here it is\..*<div class="pi-after-answer" data-slot="after-answer"><i data-latest="false">\[\{&quot;url&quot;:&quot;https:\/\/a\.example&quot;\}\]<\/i><\/div><\/article>/s,
    );
    expect(out).toMatch(
      /You are welcome\..*data-slot="after-answer"><i data-latest="true">none<\/i><\/div><\/article>/s,
    );
    expect(out.split('data-slot="after-answer"')).toHaveLength(3);
  });

  it("waits for the run to end", () => {
    const { all } = twoRuns();
    const out = transcript({
      session: session(all, {
        id: "r2",
        status: "running",
        startedAt: 1,
      }),
      afterAnswer: () => <i>sources</i>,
    });
    expect(out.split('data-slot="after-answer"')).toHaveLength(2);
  });
});

describe("the empty conversation", () => {
  it("shows the application's content in place of the note", () => {
    for (const value of [null, session([])]) {
      const out = transcript({
        session: value,
        empty: <b>Ask about your bookmarks</b>,
      });
      expect(out).toContain("<b>Ask about your bookmarks</b>");
      expect(out).not.toContain("Send a message to start.");
    }
  });
});

/** A client for a chat drawn on a server: nothing is asked of it there. */
const client = new Proxy({}, { get: () => () => undefined }) as never;
const chat = (props: Omit<Parameters<typeof ChatView>[0], "client">) =>
  renderToStaticMarkup(<ChatView client={client} locale="en" {...props} />);

describe("the chat's slots", () => {
  it("draw the empty conversation and the header with the chat's state", () => {
    const seen: Omit<SlotProps, "send">[] = [];
    const out = chat({
      slots: {
        emptyState: ({ send, ...state }) => {
          seen.push(state);
          return <p data-testid="welcome">Welcome</p>;
        },
        headerActions: ({ status }) => (
          <button type="button" data-status={status}>
            Delete
          </button>
        ),
      },
    });
    expect(seen).toEqual([{ sessionId: null, status: "idle", waiting: false }]);
    expect(out).toContain(
      '<div class="pi-empty" data-slot="empty-state"><p data-testid="welcome">Welcome</p></div>',
    );
    expect(out).not.toContain("Send a message to start.");
    // In the header, after the status and before the chat's own buttons.
    expect(out).toMatch(
      /data-testid="run-status".*<div class="pi-header-actions" data-slot="header-actions"><button type="button" data-status="idle">Delete<\/button><\/div><button[^>]*data-testid="chat-new"/s,
    );
  });

  it("each get a frame for the application's style sheets, given some", () => {
    const slots = {
      emptyState: () => <p>Welcome</p>,
      headerActions: () => <button type="button">Delete</button>,
    };
    const styled = chat({
      slots,
      styles: ["p { color: red }"],
      suggestions: [{ label: "List features" }],
    });
    // The content goes into the frame's shadow root once it is in a document.
    // The suggestions are the chat's own and stay outside.
    expect(styled).toContain(
      '<div class="pi-empty" data-slot="empty-state"><div class="pi-own" data-own=""></div><ul class="pi-suggestions"',
    );
    expect(styled).toContain(
      '<div class="pi-header-actions" data-slot="header-actions"><div class="pi-own" data-own=""></div></div>',
    );
    // No sheets, no frame.
    for (const styles of [undefined, []])
      expect(chat({ slots, styles })).not.toContain("pi-own");
  });

  it("offer suggestions as buttons, after the note or the application's content", () => {
    const out = chat({
      suggestions: [
        { label: "List features" },
        { label: "Recent", text: "Search recent bookmarks" },
        { label: "Open settings", onSelect: () => undefined },
      ],
    });
    expect(out).toMatch(
      /Send a message to start\.<\/p><ul class="pi-suggestions" aria-label="Suggestions">/,
    );
    expect(out.match(/data-testid="suggestion"/g)).toHaveLength(3);
    expect(out).toContain(">Recent</button>");
    // A new conversation can be sent to at once.
    expect(out).toMatch(/data-testid="suggestion">List features/);
    expect(out).not.toMatch(/data-testid="suggestion"[^>]*disabled/);
    // Without suggestions or a slot, the empty conversation is the note alone.
    expect(chat({})).not.toContain("pi-empty");
  });

  it("let the page style the launcher, or leave it out", () => {
    const floating = chat({ layout: "floating" });
    expect(floating).toMatch(/<button[^>]*part="launcher"/);
    expect(
      chat({ layout: "floating", features: { launcher: false } }),
    ).not.toContain("pi-launcher");
  });
});
