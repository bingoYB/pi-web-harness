import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createMemoryStore, type Store } from "@pi-web-harness/persistence";
import type { Session } from "@pi-web-harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import { createRuntimeHost, type HostTool } from "./index.js";

const call = (name: string, id?: string) =>
  fauxAssistantMessage(fauxToolCall(name, {}, id ? { id } : undefined), {
    stopReason: "toolUse",
  });

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  policy: HostTool["policy"] = "ask",
  store: Store = createMemoryStore(),
) {
  const model = createScriptedModel(replies);
  let executed = 0;
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store,
    tools: [
      {
        name: "send_mail",
        label: "Send",
        description: "Send a mail",
        parameters: { type: "object", properties: {} },
        policy,
        async execute() {
          executed++;
          return { content: [{ type: "text", text: "Sent." }], details: null };
        },
      },
    ],
  });
  return {
    model,
    store,
    host,
    client: createClient(host),
    executed: () => executed,
  };
}
/**
 * A store over `inner` whose writes can be made to fail: the next `failures`
 * of them, or all of them once `dead`, which is a host that can no longer
 * reach its storage.
 */
function unreliable(inner: Store) {
  const state = { failures: 0, dead: false };
  const store: Store = {
    ...inner,
    write(sessionId, work) {
      if (state.dead || state.failures-- > 0)
        return Promise.reject(new Error("The write failed"));
      return inner.write(sessionId, work);
    },
  };
  return { store, state };
}
/** How often `text` occurs in what was sent, or shown. */
const count = (where: string, text: string) => where.split(text).length - 1;
async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}
/** Wait until the run asks about its tool call, which holds it in place. */
async function waiting(client: HarnessClient, id: string) {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.approvals?.length)
    .toBe(1);
  const approval = (await client.sessions.get(id)).run?.approvals?.[0];
  if (!approval) throw new Error("No approval");
  return approval;
}
const texts = (session: Session, role: string) =>
  session.messages
    .filter((message) => message.role === role)
    .map((message) =>
      message.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join(""),
    );
/** What the model was sent in one request, as text. */
const sent = (request: { messages: unknown[] }) =>
  JSON.stringify(request.messages);

describe("input during a run", () => {
  it("hands it to the run in progress, and the model reads it before its next request", async () => {
    const { model, host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Sent, and Ada is greeted."),
      fauxAssistantMessage("A run of its own."),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    const approval = await waiting(client, id);

    const more = { sessionId: id, input: "Also greet Ada", requestId: "more" };
    // The input joins the run that is there: no second run, and no SESSION_BUSY.
    expect(await client.runs.start(more)).toEqual(run);
    // Sent twice, it is taken once.
    expect(await client.runs.start(more)).toEqual(run);
    await expect(
      client.runs.start({ ...more, input: "Something else" }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    // The transcript shows it at once, as part of that run.
    const during = await client.sessions.get(id);
    expect(texts(during, "user")).toEqual(["Send it", "Also greet Ada"]);
    expect(during.messages.at(-1)?.runId).toBe(run.id);
    expect(model.requests).toHaveLength(1);

    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run).toMatchObject({ id: run.id, status: "completed" });
    expect(model.requests).toHaveLength(2);
    expect(sent(model.requests[1])).toContain("Also greet Ada");
    expect(texts(session, "assistant").at(-1)).toBe(
      "Sent, and Ada is greeted.",
    );
    // It is part of the model's history, so the next run still has it.
    const next = await client.runs.start({ sessionId: id, input: "Thanks" });
    expect(next.id).not.toBe(run.id);
    await ended(client, id);
    const history = sent(model.requests[2]);
    expect(history.match(/Also greet Ada/g)).toHaveLength(1);
    expect(history.indexOf("Also greet Ada")).toBeLessThan(
      history.indexOf("Thanks"),
    );
    await host.dispose();
  });

  it("keeps a follow-up until the run would end, and can refuse input instead", async () => {
    const { model, host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Sent."),
      fauxAssistantMessage("And here is the summary."),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    const approval = await waiting(client, id);
    await expect(
      client.runs.start({ sessionId: id, input: "No", whenBusy: "reject" }),
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });
    expect(
      await client.runs.start({
        sessionId: id,
        input: "Then summarize",
        whenBusy: "follow-up",
      }),
    ).toEqual(run);
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(model.requests).toHaveLength(3);
    // The model finished what it was doing first.
    expect(sent(model.requests[1])).not.toContain("Then summarize");
    expect(sent(model.requests[2])).toContain("Then summarize");
    expect(texts(session, "assistant").slice(-2)).toEqual([
      "Sent.",
      "And here is the summary.",
    ]);
    await host.dispose();
  });

  it("keeps input the model never got to read when the run is stopped first", async () => {
    const { model, host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Never written"),
      fauxAssistantMessage("Ada is greeted."),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    await waiting(client, id);
    // Kept for the end of the run, which never comes.
    await client.runs.start({
      sessionId: id,
      input: "Also greet Ada",
      whenBusy: "follow-up",
    });
    await client.runs.cancel(run.id);
    const stopped = await ended(client, id);
    expect(stopped.run?.status).toBe("cancelled");
    for (const request of model.requests)
      expect(sent(request)).not.toContain("Also greet Ada");
    // The transcript shows what the user wrote. So the next run has to know it too.
    const before = model.requests.length;
    await client.runs.start({ sessionId: id, input: "Go on" });
    await ended(client, id);
    expect(model.requests).toHaveLength(before + 1);
    const history = sent(model.requests[before]);
    expect(history.match(/Also greet Ada/g)).toHaveLength(1);
    expect(history.indexOf("Also greet Ada")).toBeLessThan(
      history.indexOf("Go on"),
    );
    await host.dispose();
  });

  it("admits the same request once when it is sent twice at the same moment", async () => {
    const { model, host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Sent, and Ada is greeted."),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    const approval = await waiting(client, id);
    const more = { sessionId: id, input: "Also greet Ada", requestId: "more" };
    // A connection that came back sends what it was not sure had arrived.
    expect(
      await Promise.all([client.runs.start(more), client.runs.start(more)]),
    ).toEqual([run, run]);
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(texts(session, "user")).toEqual(["Send it", "Also greet Ada"]);
    expect(model.requests).toHaveLength(2);
    expect(count(sent(model.requests[1]), "Also greet Ada")).toBe(1);
    await host.dispose();
  });

  it("gives the model input whose write failed, and the same run when the request is sent again", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, state } = unreliable(createMemoryStore());
    const { model, host, client } = setup(
      [call("send_mail"), fauxAssistantMessage("Sent, and Ada is greeted.")],
      "ask",
      store,
    );
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    const approval = await waiting(client, id);
    const more = { sessionId: id, input: "Also greet Ada", requestId: "more" };
    state.failures = 1;
    await expect(client.runs.start(more)).rejects.toThrow("The write failed");
    // Asked again, the caller learns which run has the input.
    expect(await client.runs.start(more)).toEqual(run);
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    // What the transcript shows, the model has read, and once.
    expect(texts(session, "user")).toEqual(["Send it", "Also greet Ada"]);
    expect(count(sent(model.requests[1]), "Also greet Ada")).toBe(1);
    quiet.mockRestore();
    await host.dispose();
  });

  it("starts a run of its own for input that comes after the run was told to stop", async () => {
    const { host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Never written"),
      fauxAssistantMessage("Here is the answer."),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    await waiting(client, id);
    // Stop, and ask something else before the run has ended.
    const [, next] = await Promise.all([
      client.runs.cancel(run.id),
      client.runs.start({ sessionId: id, input: "A new question" }),
    ]);
    expect(next.id).not.toBe(run.id);
    const session = await ended(client, id);
    expect(session.run).toMatchObject({ id: next.id, status: "completed" });
    expect(texts(session, "assistant").at(-1)).toBe("Here is the answer.");
    await host.dispose();
  });

  it("takes two inputs that come at the same moment into one run", async () => {
    // The tool asks first, which holds the run until both inputs are in.
    const { model, host, client } = setup([
      call("send_mail"),
      fauxAssistantMessage("Both are answered."),
    ]);
    const { id } = await client.sessions.create();
    const [first, second] = await Promise.all([
      client.runs.start({ sessionId: id, input: "First question" }),
      client.runs.start({ sessionId: id, input: "Second question" }),
    ]);
    // Neither is refused: the run that was admitted first takes the other.
    expect(second).toEqual(first);
    const approval = await waiting(client, id);
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run).toMatchObject({ id: first.id, status: "completed" });
    expect(texts(session, "user").sort()).toEqual([
      "First question",
      "Second question",
    ]);
    const last = sent(model.requests.at(-1) as { messages: unknown[] });
    expect(count(last, "First question")).toBe(1);
    expect(count(last, "Second question")).toBe(1);
    await host.dispose();
  });

  it("keeps input the model had not read when its host is gone, and knows a call that was only asked about was not run", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const inner = createMemoryStore();
    const { store, state } = unreliable(inner);
    const gone = setup([call("send_mail", "call-9")], "ask", store);
    const { id } = await gone.client.sessions.create();
    const dead = await gone.client.runs.start({
      sessionId: id,
      input: "Send it",
    });
    await waiting(gone.client, id);
    await gone.client.runs.start({ sessionId: id, input: "Also greet Ada" });
    // The host loses its storage and goes away. Nothing it does now is kept.
    state.dead = true;
    await gone.host.dispose();
    quiet.mockRestore();

    const next = setup(
      [fauxAssistantMessage("Ada is greeted. Nothing was sent.")],
      "ask",
      inner,
    );
    const found = await next.client.sessions.get(id);
    expect(found.run).toMatchObject({ id: dead.id, status: "interrupted" });
    // The user was still being asked, so the tool did not run. No decision is owed.
    expect(found.run?.tools).toEqual([
      expect.objectContaining({ id: "call-9", status: "failed" }),
    ]);
    expect(gone.executed()).toBe(0);
    expect(texts(found, "user")).toEqual(["Send it", "Also greet Ada"]);
    await next.client.runs.resume({ sessionId: id });
    const session = await ended(next.client, id);
    expect(session.run?.status).toBe("completed");
    const request = sent(next.model.requests[0]);
    expect(count(request, "Also greet Ada")).toBe(1);
    // After the call and its result, which stay together.
    expect(request.indexOf("call-9")).toBeLessThan(
      request.indexOf("Also greet Ada"),
    );
    expect(request).toContain("before this tool call was carried out");
    await next.host.dispose();
  });
});

describe("going on after an interrupted run", () => {
  /** What a host leaves behind when it dies while a tool call is running. */
  async function interrupted(
    { store, client }: ReturnType<typeof setup>,
    runId = "dead-run",
  ) {
    const { id } = await client.sessions.create();
    await store.write(id, async (tx) => {
      const record = await tx.session();
      const run = {
        id: runId,
        status: "running" as const,
        startedAt: 1,
        tools: [
          { id: "call-1", name: "send_mail", status: "running" as const },
        ],
      };
      tx.putMessage(0, {
        id: "m0",
        role: "user",
        parts: [{ type: "text", text: "Send the report" }],
        createdAt: 1,
        runId,
      });
      tx.putMessage(1, {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            id: "call-1",
            name: "send_mail",
            args: {},
            status: "running",
          },
        ],
        createdAt: 2,
        runId,
      });
      tx.putEntry(0, {
        runId,
        message: { role: "user", content: "Send the report", timestamp: 1 },
      });
      tx.putEntry(1, { runId, message: call("send_mail", "call-1") });
      tx.putSession({
        ...record,
        title: "Report",
        sequence: 5,
        reserved: 517,
        run,
        messageCount: 2,
        entryCount: 2,
        runStart: { message: 0, entry: 0 },
      });
      tx.putRun(run);
    });
    // Reading the session finds that its owner is gone.
    expect((await client.sessions.get(id)).run).toMatchObject({
      status: "interrupted",
      tools: [{ id: "call-1", status: "unknown" }],
    });
    return id;
  }

  it("needs a decision for a tool call whose outcome is unknown, and never repeats it by itself", async () => {
    const world = setup(
      [call("send_mail"), fauxAssistantMessage("The report is sent.")],
      "auto",
    );
    const { model, host, client, executed } = world;
    const id = await interrupted(world);
    await expect(client.runs.resume({ sessionId: id })).rejects.toMatchObject({
      code: "DECISION_REQUIRED",
      message: expect.stringContaining("send_mail"),
    });
    expect(model.requests).toHaveLength(0);
    expect(executed()).toBe(0);

    const resume = {
      sessionId: id,
      decisions: { "call-1": "retry" as const },
      requestId: "again",
    };
    const run = await client.runs.resume(resume);
    // Asked twice, it goes on once.
    expect(await client.runs.resume(resume)).toEqual(run);
    const session = await ended(client, id);
    expect(session.run).toMatchObject({
      id: run.id,
      status: "completed",
      resumes: "dead-run",
    });
    // The model was told what happened and what the user decided. It made the call.
    const first = sent(model.requests[0]);
    expect(first).toContain("Send the report");
    expect(first).toContain("Go on where it stopped");
    expect(first).toContain("the user asks you to run it again");
    expect(executed()).toBe(1);
    // The user wrote nothing new, and the transcript shows nothing of the kind.
    expect(texts(session, "user")).toEqual(["Send the report"]);
    expect(texts(session, "assistant").at(-1)).toBe("The report is sent.");
    expect(session.title).toBe("Report");
    // A run that ended normally is not something to go on from.
    await expect(client.runs.resume({ sessionId: id })).rejects.toMatchObject({
      code: "NOT_RESUMABLE",
    });
    await host.dispose();
  });

  it("goes on once when asked twice at the same moment, before the run was found interrupted", async () => {
    const world = setup([fauxAssistantMessage("I did not send it again.")]);
    const { model, host, client, store } = world;
    const { id } = await client.sessions.create();
    // A run that a host left as running. Nobody has looked at it since.
    await store.write(id, async (tx) => {
      const record = await tx.session();
      const run = { id: "dead-run", status: "running" as const, startedAt: 1 };
      tx.putEntry(0, {
        runId: run.id,
        message: { role: "user", content: "Send the report", timestamp: 1 },
      });
      tx.putSession({ ...record, run, entryCount: 1 });
      tx.putRun(run);
    });
    const resume = { sessionId: id, requestId: "once" };
    const [first, second, third] = await Promise.all([
      client.runs.resume(resume),
      client.runs.resume(resume),
      client.runs.resume(resume),
    ]);
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    await ended(client, id);
    expect(model.requests).toHaveLength(1);
    await host.dispose();
  });

  it("tells the model to treat the call as failed when the user says so", async () => {
    const world = setup(
      [fauxAssistantMessage("I did not send it again.")],
      "auto",
    );
    const { model, host, client, executed } = world;
    const id = await interrupted(world);
    await client.runs.resume({
      sessionId: id,
      decisions: { "call-1": "fail" },
    });
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(sent(model.requests[0])).toContain("treat it as failed");
    expect(executed()).toBe(0);
    // The call that was cut off stays as it was recorded: its outcome is not known.
    expect(
      session.messages[1].parts.find((part) => part.type === "tool-call"),
    ).toMatchObject({ status: "unknown" });
    await host.dispose();
  });
});
