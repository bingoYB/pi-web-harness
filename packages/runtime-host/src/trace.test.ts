import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web-harness/client";
import { createMemoryStore } from "@pi-web-harness/persistence";
import type { Session } from "@pi-web-harness/protocol";
import { describe, expect, it, vi } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  defineTask,
  type RuntimeOptions,
  type TraceEvent,
} from "./index.js";

const SECRET_INPUT = "the launch code is 7421";
const SECRET_REPLY = "the vault opens at midnight";
const SECRET_ARGUMENT = "ada@example.test";
const SECRET_RESULT = "delivered to the back door";

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> = {},
) {
  const model = createScriptedModel(replies);
  const events: TraceEvent[] = [];
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store: createMemoryStore(),
    onTrace: (event) => events.push(event),
    tools: [
      {
        name: "send_mail",
        label: "Send",
        description: "Send a mail",
        parameters: {
          type: "object",
          properties: { to: { type: "string" } },
        },
        policy: "auto",
        async execute() {
          return {
            content: [{ type: "text", text: SECRET_RESULT }],
            details: null,
          };
        },
      },
    ],
    ...options,
  });
  return { host, client: createClient(host), events };
}
async function ended(client: HarnessClient, id: string): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}
const of = <T extends TraceEvent["type"]>(events: TraceEvent[], type: T) =>
  events.filter(
    (event): event is Extract<TraceEvent, { type: T }> => event.type === type,
  );

describe("the trace hook", () => {
  it("hears of a run, its model requests and its tool call, and nothing of what was said", async () => {
    const { host, client, events } = setup([
      fauxAssistantMessage(
        fauxToolCall("send_mail", { to: SECRET_ARGUMENT }, { id: "call-1" }),
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage(SECRET_REPLY),
    ]);
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: SECRET_INPUT });
    const session = await ended(client, id);
    await expect.poll(() => of(events, "run")).toHaveLength(1);

    const requests = of(events, "model.request");
    expect(requests.map((event) => event.stopReason)).toEqual([
      "toolUse",
      "stop",
    ]);
    for (const event of requests) {
      expect(event).toMatchObject({ sessionId: id, runId: run.id });
      expect(event.endedAt).toBeGreaterThanOrEqual(event.startedAt);
      expect(event.usage?.totalTokens).toBeGreaterThan(0);
    }
    expect(of(events, "tool")).toEqual([
      expect.objectContaining({
        sessionId: id,
        runId: run.id,
        toolCallId: "call-1",
        tool: "send_mail",
        status: "completed",
      }),
    ]);
    const [finished] = of(events, "run");
    expect(finished).toMatchObject({
      sessionId: id,
      runId: run.id,
      status: "completed",
      startedAt: session.run?.startedAt,
      endedAt: session.run?.endedAt,
    });
    expect(finished.usage).toEqual(session.run?.usage);
    // The run is the last thing reported: what it contains has ended before it.
    expect(events.at(-1)).toBe(finished);

    const text = JSON.stringify(events);
    for (const secret of [
      SECRET_INPUT,
      SECRET_REPLY,
      SECRET_ARGUMENT,
      SECRET_RESULT,
    ])
      expect(text).not.toContain(secret);
    await host.dispose();
  });

  it("says how a run ended when it failed, was stopped, or lost its host", async () => {
    const failing = setup([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "The provider is down",
      }),
    ]);
    const first = await failing.client.sessions.create();
    await failing.client.runs.start({ sessionId: first.id, input: "Hello" });
    await ended(failing.client, first.id);
    await expect.poll(() => of(failing.events, "run")).toHaveLength(1);
    expect(of(failing.events, "run")[0]).toMatchObject({
      status: "failed",
      error: "PROVIDER_ERROR",
    });
    expect(JSON.stringify(failing.events)).not.toContain("provider is down");
    await failing.host.dispose();

    // A tool that asks holds the run, so that it can be stopped in place. The
    // script has no reply left, so the model answers the stopped request with
    // an error, as some providers do. The run is cancelled all the same.
    const store = createMemoryStore();
    const asking = setup(
      [
        fauxAssistantMessage(fauxToolCall("send_mail", {}, { id: "call-2" }), {
          stopReason: "toolUse",
        }),
      ],
      { store, toolPolicy: () => "ask" },
    );
    const second = await asking.client.sessions.create();
    const run = await asking.client.runs.start({
      sessionId: second.id,
      input: "Send it",
    });
    await expect
      .poll(
        async () =>
          (await asking.client.sessions.get(second.id)).run?.approvals?.length,
      )
      .toBe(1);
    await asking.client.runs.cancel(run.id);
    await ended(asking.client, second.id);
    await expect.poll(() => of(asking.events, "run")).toHaveLength(1);
    expect(of(asking.events, "run")[0]).toMatchObject({
      runId: run.id,
      status: "cancelled",
    });
    // The call was refused when the run was stopped, which is a failed call.
    expect(of(asking.events, "tool")).toEqual([
      expect.objectContaining({ toolCallId: "call-2", status: "failed" }),
    ]);
    await asking.host.dispose();

    // A run left as running by a host that is gone. The next host finds it.
    const left = createMemoryStore();
    const later = setup([], { store: left });
    const third = await later.client.sessions.create();
    await left.write(third.id, async (tx) => {
      const record = await tx.session();
      const dead = { id: "dead-run", status: "running" as const, startedAt: 5 };
      tx.putRun(dead);
      tx.putSession({ ...record, run: dead });
    });
    expect((await later.client.sessions.get(third.id)).run?.status).toBe(
      "interrupted",
    );
    expect(of(later.events, "run")).toEqual([
      expect.objectContaining({
        sessionId: third.id,
        runId: "dead-run",
        status: "interrupted",
        startedAt: 5,
      }),
    ]);
    await later.host.dispose();
  });

  it("hears of a task, with its usage or with the reason it failed", async () => {
    const summarize = defineTask<string>({
      name: "summarize",
      prepare: (input) => ({ systemPrompt: "Summarize.", prompt: input }),
    });
    const { host, client, events } = setup(
      [
        fauxAssistantMessage("Short."),
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "No more",
        }),
      ],
      { tasks: [summarize] },
    );
    await client.tasks.run("summarize", SECRET_INPUT);
    expect(of(events, "task")).toEqual([
      expect.objectContaining({ task: "summarize", status: "completed" }),
    ]);
    expect(of(events, "task")[0].usage?.totalTokens).toBeGreaterThan(0);
    await expect(client.tasks.run("summarize", "Again")).rejects.toThrow();
    expect(of(events, "task")[1]).toMatchObject({
      task: "summarize",
      status: "failed",
    });
    expect(of(events, "task")[1].error).toBeTypeOf("string");
    expect(JSON.stringify(events)).not.toContain(SECRET_INPUT);
    await host.dispose();
  });

  it("is not disturbed by a hook that throws", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { host, client } = setup([fauxAssistantMessage("Fine.")], {
      onTrace: () => {
        throw new Error("The collector is down");
      },
    });
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Hello" });
    expect((await ended(client, id)).run?.status).toBe("completed");
    expect(quiet).toHaveBeenCalledWith("onTrace failed", expect.any(Error));
    quiet.mockRestore();
    await host.dispose();
  });
});
