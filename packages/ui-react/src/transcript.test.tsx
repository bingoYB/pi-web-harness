import type {
  Approval,
  Message,
  Part,
  RunErrorCode,
  Session,
  ToolStatus,
} from "@pi-web-harness/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Approvals } from "./approvals.js";
import { Chat } from "./chat.js";
import { Composer } from "./composer.js";
import { createTranslator, TextContext } from "./i18n.js";
import type { A2uiRenderer, PartRenderers } from "./renderers.js";
import { ResumeRun } from "./resume.js";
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
/** A renderer that writes down what it was given. */
const testRenderer: A2uiRenderer = {
  capabilities: { supportedCatalogIds: ["test"] },
  Part: ({ messages, interactive, labels }) => (
    <output data-interactive={interactive}>
      {JSON.stringify(messages)} {labels.blocked("example.com")}
    </output>
  ),
};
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

  it("names a call by its tool's label, as text, and keeps the name at hand", () => {
    const [ask, called, result, answer] = toolRun();
    const labelled = (label: string): Message => ({
      ...called,
      parts: called.parts.map((part) =>
        part.type === "tool-call" ? { ...part, label } : part,
      ),
    });
    const name = (out: string) =>
      out.match(/<span class="pi-tool-name"[^>]*>([^<]*)</)?.[0];
    expect(name(html(session(toolRun())))).toBe(
      '<span class="pi-tool-name">read_document<',
    );
    expect(
      name(html(session([ask, labelled("Read the document"), result, answer]))),
    ).toBe(
      '<span class="pi-tool-name" title="read_document">Read the document<',
    );
    expect(
      html(session([ask, labelled("<b>Read</b>"), result, answer])),
    ).toContain("&lt;b&gt;Read&lt;/b&gt;");
  });

  it("hands a renderer what the tool handed to clients, untouched", () => {
    const [ask, called, result, answer] = toolRun();
    const found: Message = {
      ...result,
      parts: result.parts.map((part) =>
        part.type === "tool-result"
          ? { ...part, details: { ids: ["b1", "<b>b2</b>"] } }
          : part,
      ),
    };
    const out = html(session([ask, called, found, answer]), {
      tools: {
        read_document: ({ result }) => {
          const ids = (result?.details as { ids?: unknown } | undefined)?.ids;
          return <i>{Array.isArray(ids) ? ids.join(" ") : "none"}</i>;
        },
      },
    });
    expect(out).toContain("<i>b1 &lt;b&gt;b2&lt;/b&gt;</i>");
    // The default card shows what the model read, and nothing of the details.
    expect(html(session([ask, called, found, answer]))).not.toContain("b1");
  });

  it("says that a call waits for the user while it is asked about, and what it is once answered", () => {
    const call = (status: ToolStatus): Message =>
      message("assistant", {
        type: "tool-call",
        id: "c1",
        name: "set_input",
        args: { text: "hi" },
        status,
      });
    const asked: Approval = {
      id: "a1",
      toolCallId: "c1",
      tool: "set_input",
      args: { text: "hi" },
    };
    const run = (approvals?: Approval[]): Session["run"] => ({
      id: "r",
      status: "running",
      startedAt: 1,
      approvals,
    });
    const statusOf = (out: string) =>
      out.match(/class="pi-tool-status">([^<]*)</)?.[1];

    // The host marks the call as started before it asks.
    const waiting = html(session([call("running")], run([asked])));
    expect(statusOf(waiting)).toBe("Waiting for your answer");
    expect(waiting).toContain('data-status="running" data-waiting=""');
    expect(statusOf(html(session([call("pending")], run([asked]))))).toBe(
      "Waiting for your answer",
    );

    // Answered: the part says again what the call is doing.
    const allowed = html(session([call("running")], run([])));
    expect(statusOf(allowed)).toBe("Running");
    expect(allowed).not.toContain("data-waiting");
    expect(statusOf(html(session([call("completed")], run())))).toBe("Done");
    expect(statusOf(html(session([call("failed")], run())))).toBe("Failed");
    // A call that has an outcome is never shown as waiting.
    expect(statusOf(html(session([call("completed")], run([asked]))))).toBe(
      "Done",
    );
    // A question about another call leaves this one alone.
    expect(
      statusOf(
        html(session([call("running")], run([{ ...asked, toolCallId: "c2" }]))),
      ),
    ).toBe("Running");

    // An application's renderer is told too.
    const renderers: PartRenderers = {
      toolCall: ({ call, waiting }) => (
        <i>
          {call.status}:{String(waiting)}
        </i>
      ),
    };
    expect(html(session([call("running")], run([asked])), renderers)).toContain(
      "<i>running:true</i>",
    );
    expect(html(session([call("running")], run([])), renderers)).toContain(
      "<i>running:false</i>",
    );

    expect(
      statusOf(
        renderToStaticMarkup(
          <TextContext.Provider value={createTranslator("zh-CN")}>
            <Transcript session={session([call("running")], run([asked]))} />
          </TextContext.Provider>,
        ),
      ),
    ).toBe("等待你确认");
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
    const limited = html(
      session(toolRun(), {
        id: "r",
        status: "failed",
        startedAt: 1,
        endedAt: 2,
        error: {
          code: "TURN_LIMIT",
          message: "The run stopped after 10 model requests.",
        },
      }),
    );
    expect(limited).toContain("it took as many steps as one run may");
    expect(limited).toContain("The run stopped after 10 model requests.");
    // A code from a newer host that this build has no message for.
    const unknown = html(
      session(toolRun(), {
        id: "r",
        status: "failed",
        startedAt: 1,
        endedAt: 2,
        error: {
          // Not a code of this build: the type only lists the known ones.
          code: "SOMETHING_NEW" as RunErrorCode,
          message: "Details from the host.",
        },
      }),
    );
    expect(unknown).toContain("The run failed.");
    expect(unknown).toContain("Details from the host.");
    expect(unknown).not.toContain("error.SOMETHING_NEW");
  });

  it("draws generated interface with the given renderer, in a frame that says what it is", () => {
    const part: Part = {
      type: "a2ui",
      messages: [{ version: "1.0", createSurface: { surfaceId: "<b>s</b>" } }],
    };
    const messages = [message("assistant", text("Here:"), part, text("Done"))];
    const draw = (interactive: boolean) =>
      renderToStaticMarkup(
        <TextContext.Provider value={createTranslator("en")}>
          <Transcript
            session={session(messages)}
            a2ui={testRenderer}
            interactive={interactive}
          />
        </TextContext.Provider>,
      );
    const out = draw(true);
    expect(out).toContain('data-part="a2ui"');
    expect(out).toContain('aria-label="Generated interface"');
    expect(out).toContain('data-interactive="true"');
    expect(out).toContain("Media from example.com was not loaded.");
    // The messages reach the renderer as data. Nothing of them is markup here.
    expect(out).not.toContain("<b>s</b>");
    expect(out.indexOf("Here:")).toBeLessThan(out.indexOf("data-part"));
    expect(out.indexOf("data-part")).toBeLessThan(out.indexOf("Done"));
    expect(draw(false)).toContain('data-interactive="false"');
  });

  it("says that interface is left out when it has no renderer, and keeps the text", () => {
    const out = html(
      session([
        message("assistant", text("Before"), {
          type: "a2ui",
          messages: [{ version: "1.0", createSurface: { surfaceId: "s" } }],
        }),
      ]),
    );
    expect(out).toContain("Before");
    expect(out).toContain('data-part="a2ui-unavailable"');
    expect(out).not.toContain("createSurface");
  });

  it("invites a first message when there is nothing yet", () => {
    expect(html(null)).toContain("Send a message to start.");
    expect(html(session([]))).toContain("Send a message to start.");
  });

  it("renders an empty element on a server and asks the host nothing there", () => {
    const asked: unknown[] = [];
    const client = new Proxy(
      {},
      {
        get: (_target, name) => {
          asked.push(name);
          return undefined;
        },
      },
    ) as never;
    // The chat itself is drawn in the browser, into a shadow root of this element.
    expect(
      renderToStaticMarkup(<Chat client={client} className="assistant" />),
    ).toBe('<div class="assistant" data-pi-web-chat=""></div>');
    expect(asked).toEqual([]);
  });

  it("draws what it knows of a message from a newer host, and nothing for the rest", () => {
    // A kind of part that a later version added. This build has never heard of it.
    const later = { type: "citation", url: "https://example.org" } as never;
    const out = html(
      session([
        message("user", text("Where is that from?")),
        message("assistant", later, text("From the handbook.")),
        // A message of nothing but what is not known takes no room.
        message("assistant", later),
      ]),
    );
    expect(out).toContain("From the handbook.");
    expect(out).not.toContain("citation");
    expect(out).not.toContain("example.org");
    expect(out.match(/<article/g)).toHaveLength(2);
  });

  it("marks where earlier messages were summarized, with the summary as text", () => {
    const out = html(
      session([
        message("user", text("first")),
        message("assistant", {
          type: "compaction",
          summary: "The user said <b>first</b>.",
          tokens: 900,
        }),
        message("assistant", { type: "compaction", summary: "", tokens: 900 }),
      ]),
    );
    expect(out).toContain("Earlier messages were summarized");
    // The summary is model output. It is shown, not interpreted.
    expect(out).toContain("The user said &lt;b&gt;first&lt;/b&gt;.");
    expect(out).toContain("No summary could be made.");
    // A mark is nobody's message.
    expect(count(out, 'data-role="note"')).toBe(2);
    expect(count(out, "Assistant")).toBe(0);
    // Nothing was removed from what the reader sees.
    expect(out).toContain("first");
  });

  it("draws an attached image from its content, and says so when it cannot be read", () => {
    const image: Part = {
      type: "image",
      attachmentId: "a1",
      mediaType: "image/png",
      name: "chart.png",
    };
    const asked = session([message("user", text("look"), image)]);
    // Nothing can read it here: the reader is told, and no address is made up.
    const missing = html(asked);
    expect(missing).toContain("This image could not be loaded.");
    expect(missing).not.toContain("<img");
    // With a reader it has a place of its own until the content arrives.
    const waiting = renderToStaticMarkup(
      <TextContext.Provider value={createTranslator("en")}>
        <Transcript session={asked} attachment={() => new Promise(() => {})} />
      </TextContext.Provider>,
    );
    expect(waiting).toContain('data-part="image"');
    expect(waiting).toContain('aria-label="chart.png"');
  });
});

describe("ResumeRun", () => {
  const render = (run: Session["run"]) =>
    renderToStaticMarkup(
      <TextContext.Provider value={createTranslator("en")}>
        <ResumeRun run={run} onResume={() => {}} />
      </TextContext.Provider>,
    );
  const run = { id: "r", startedAt: 1, status: "interrupted" as const };

  it("offers to go on, and waits for a decision on every call whose outcome is unknown", () => {
    // Nothing was in doubt: one press goes on.
    const plain = render(run);
    expect(plain).toContain("Continue where it stopped?");
    expect(plain).not.toContain("disabled");
    const doubt = render({
      ...run,
      tools: [
        { id: "c1", name: "send_mail", status: "unknown" },
        { id: "c2", name: "read_page", status: "completed" },
      ],
    });
    expect(doubt).toContain(
      "send_mail was running when the run was interrupted",
    );
    expect(doubt).not.toContain("read_page");
    // Neither answer is chosen for the user, and nothing goes on without one.
    expect(count(doubt, 'type="radio"')).toBe(2);
    expect(doubt).not.toContain("checked");
    expect(doubt).toMatch(/data-testid="resume-continue"[^>]*disabled/);
  });

  it("shows nothing for a run that was not interrupted", () => {
    expect(render(null)).toBe("");
    expect(render({ ...run, status: "completed" })).toBe("");
    expect(render({ ...run, status: "running" })).toBe("");
  });
});

describe("Composer", () => {
  const render = (props: Partial<Parameters<typeof Composer>[0]>) =>
    renderToStaticMarkup(
      <TextContext.Provider value={createTranslator("en")}>
        <Composer
          value="hello"
          onChange={() => {}}
          onSend={() => {}}
          onCancel={() => {}}
          disabled={false}
          running={false}
          models={[]}
          defaultModel={null}
          model=""
          onModel={() => {}}
          inputRef={{ current: null }}
          {...props}
        />
      </TextContext.Provider>,
    );

  it("lets the user add to a run that takes input, next to the button that stops it", () => {
    const idle = render({});
    expect(idle).toContain('data-testid="send"');
    expect(idle).not.toContain('data-testid="cancel"');
    const steering = render({ running: true });
    expect(steering).toContain('data-testid="send"');
    expect(steering).toContain('data-testid="cancel"');
    expect(steering).toContain("Add something while it works");
    // A host that takes no input during a run: only the stop button.
    const waiting = render({ running: true, disabled: true });
    expect(waiting).not.toContain('data-testid="send"');
    expect(waiting).toContain('data-testid="cancel"');
  });

  it("offers images only when it is given somewhere to put them", () => {
    expect(render({})).not.toContain('data-testid="attach"');
    const out = render({
      onImages: () => {},
      images: [
        {
          mediaType: "image/png",
          data: "AAEC",
          name: "chart.png",
          url: "blob:chart",
        },
      ],
    });
    expect(out).toContain('data-testid="attach"');
    expect(out).toContain('accept="image/png,image/jpeg,image/gif,image/webp"');
    expect(out).toContain('alt="chart.png"');
    expect(out).toContain('aria-label="Remove chart.png"');
  });

  it("offers a reasoning level only when it is given somewhere to put it", () => {
    expect(render({})).not.toContain('data-testid="thinking"');
    const out = render({ thinking: "medium", onThinking: () => {} });
    expect(out).toContain('data-testid="thinking"');
    const options = [
      ...out.matchAll(/<option value="([a-z]*)"[^>]*>([^<]*)</g),
    ];
    expect(options.map((option) => [option[1], option[2]])).toEqual([
      ["", "Default thinking"],
      ["off", "No thinking"],
      ["low", "Thinking: low"],
      ["medium", "Thinking: medium"],
      ["high", "Thinking: high"],
    ]);
    expect(out).toMatch(/<option value="medium" selected="">/);
    // Without a level the host's default is what is shown.
    expect(render({ onThinking: () => {} })).toMatch(
      /<option value="" selected="">/,
    );
    // It cannot change in the middle of a run, like the model.
    expect(render({ onThinking: () => {}, running: true })).toMatch(
      /<select data-testid="thinking" disabled="">/,
    );
  });
});

describe("Approvals", () => {
  const render = (
    approvals: Parameters<typeof Approvals>[0]["approvals"],
    more: Partial<Parameters<typeof Approvals>[0]> = {},
    locale: "en" | "zh-CN" = "en",
  ) =>
    renderToStaticMarkup(
      <TextContext.Provider value={createTranslator(locale)}>
        <Approvals approvals={approvals} onDecide={() => {}} {...more} />
      </TextContext.Provider>,
    );
  const hostile = "<img src=x onerror=alert(1)>";

  it("asks about a waiting tool call, with its arguments as text and buttons that are not armed yet", () => {
    const markup = render([
      {
        id: "a",
        toolCallId: "c",
        tool: "send_mail",
        args: { to: "<img src=x onerror=alert(1)>" },
      },
    ]);
    expect(markup).toContain("Allow the assistant to use send_mail?");
    expect(markup).toContain('data-tool="send_mail"');
    // What the model wrote is shown, not interpreted.
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<img");
    expect(markup).toContain('aria-live="polite"');
    // A click that was on its way when the question appeared answers nothing.
    expect(markup.match(/disabled=""/g)).toHaveLength(3);
    for (const id of ["approval-allow", "approval-always", "approval-deny"])
      expect(markup).toContain(`data-testid="${id}"`);
  });

  it("takes no room when nothing waits, and leaves out empty arguments", () => {
    expect(render([])).toContain("hidden");
    const markup = render([
      { id: "a", toolCallId: "c", tool: "read_selection", args: {} },
    ]);
    expect(markup).not.toContain("approval-arguments");
  });

  it("asks in the host's words, as text, and keeps the arguments one click away", () => {
    const markup = render([
      {
        id: "a",
        toolCallId: "c",
        tool: "delete_bookmark",
        args: { id: hostile },
        title: `Delete ${hostile}`,
        target: hostile,
        description: `Moves ${hostile} to the trash.`,
      },
    ]);
    expect(markup).toContain(
      "Allow “Delete &lt;img src=x onerror=alert(1)&gt;”?",
    );
    // The tool's own name stays on the prompt, so a title cannot hide it.
    expect(markup).toMatch(/data-testid="approval-tool"[^>]*>delete_bookmark</);
    expect(markup).toMatch(
      /data-testid="approval-target"[^>]*>&lt;img src=x onerror=alert\(1\)&gt;</,
    );
    expect(markup).toContain(
      "Moves &lt;img src=x onerror=alert(1)&gt; to the trash.",
    );
    expect(markup).not.toContain("<img");
    // The arguments are behind a disclosure, closed, and still text.
    expect(markup).toMatch(
      /<details class="pi-approval-arguments"><summary>Arguments<\/summary>/,
    );
    expect(markup).toContain('data-testid="approval-arguments"');
    // Without the host's words the arguments are shown at once.
    const titled = render([
      {
        id: "b",
        toolCallId: "c",
        tool: "read_document",
        args: { page: 2 },
        title: "Read the document",
      },
    ]);
    expect(titled).not.toContain("<details");
    expect(titled).toContain('data-testid="approval-arguments"');
  });

  it("marks a destructive call, offers no answer for the chat when the host says so, and tells when it gives up", () => {
    const expiresAt = new Date(2026, 11, 13, 14, 2, 37).getTime();
    const markup = render(
      [
        {
          id: "a",
          toolCallId: "c",
          tool: "delete_bookmark",
          args: {},
          title: "删除书签",
          destructive: true,
          remember: false,
          expiresAt,
        },
      ],
      {},
      "zh-CN",
    );
    expect(markup).toContain("允许“删除书签”吗？");
    expect(markup).toContain("data-destructive");
    expect(markup).toMatch(/data-danger="" data-testid="approval-allow"/);
    expect(markup).not.toContain("approval-always");
    expect(markup.match(/disabled=""/g)).toHaveLength(2);
    expect(markup).toContain('data-testid="approval-expires"');
    expect(markup).toContain(
      new Date(expiresAt).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    );
    // A question from a host that says none of this looks as it did.
    const plain = render([
      { id: "b", toolCallId: "c", tool: "send_mail", args: {} },
    ]);
    for (const absent of [
      "data-destructive",
      "data-danger",
      "approval-expires",
      "approval-tool",
    ])
      expect(plain).not.toContain(absent);
    expect(plain).toContain("approval-always");
  });

  it("lets the application draw the question, and ignores an answer given before the prompt can be answered", () => {
    const answers: unknown[] = [];
    const seen: unknown[] = [];
    const markup = render(
      [
        {
          id: "a",
          toolCallId: "c",
          tool: "delete_bookmark",
          args: { id: "b1" },
          title: "Delete bookmark",
        },
      ],
      {
        onDecide: (...answer) => answers.push(answer),
        renderer: ({ approval, armed, decide }) => {
          seen.push({ title: approval.title, armed });
          // Too early: the prompt has not been on screen yet.
          decide("allow", true);
          return (
            <p data-armed={armed}>
              {approval.title} {approval.args ? hostile : ""}
            </p>
          );
        },
      },
    );
    expect(seen).toEqual([{ title: "Delete bookmark", armed: false }]);
    expect(answers).toEqual([]);
    // The application's drawing sits in the same place, under the same name.
    expect(markup).toContain('data-testid="approval"');
    expect(markup).toContain('data-tool="delete_bookmark"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).not.toContain("approval-allow");
    expect(markup).toContain("&lt;img src=x");
  });
});
