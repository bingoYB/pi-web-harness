import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web/client";
import { createMemoryStore } from "@pi-web/persistence";
import type { Session } from "@pi-web/protocol";
import { describe, expect, it } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import { createRuntimeHost, type HostTool } from "./index.js";

const call = (name: string, id?: string) =>
  fauxAssistantMessage(fauxToolCall(name, {}, id ? { id } : undefined), {
    stopReason: "toolUse",
  });

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  policy: HostTool["policy"] = "ask",
) {
  const model = createScriptedModel(replies);
  const store = createMemoryStore();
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
