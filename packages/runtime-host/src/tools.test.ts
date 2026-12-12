import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient, type HarnessClient } from "@pi-web/client";
import { createMemoryStore } from "@pi-web/persistence";
import type { HarnessEvent, Session } from "@pi-web/protocol";
import { describe, expect, it } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  type HostTool,
  type RuntimeOptions,
} from "./index.js";

const call = (name: string, args: Record<string, string> = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> & { policy?: HostTool["policy"] } = {},
) {
  const { policy, ...rest } = options;
  const model = createScriptedModel(replies);
  let executed = 0;
  const tool: HostTool = {
    name: "send_mail",
    label: "Send",
    description: "Send a mail",
    parameters: { type: "object", properties: { to: { type: "string" } } },
    policy,
    async execute() {
      executed++;
      return { content: [{ type: "text", text: "Sent." }], details: null };
    },
  };
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    store: createMemoryStore(),
    tools: [tool],
    ...rest,
  });
  const events: HarnessEvent[] = [];
  host.subscribe((event) => events.push(event));
  return {
    model,
    host,
    client: createClient(host),
    events,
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
/** The approval a run waits for. */
async function asked(client: HarnessClient, id: string) {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.approvals?.length)
    .toBe(1);
  const approval = (await client.sessions.get(id)).run?.approvals?.[0];
  if (!approval) throw new Error("No approval");
  return approval;
}
const results = (session: Session) =>
  session.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "tool-result" ? [part] : [],
    ),
  );

describe("tool policy", () => {
  it("runs a tool at once unless it asks, and then waits for the user's yes", async () => {
    const auto = setup([call("send_mail"), fauxAssistantMessage("Done")]);
    const one = await auto.client.sessions.create();
    await auto.client.runs.start({ sessionId: one.id, input: "Send it" });
    expect((await ended(auto.client, one.id)).run?.status).toBe("completed");
    expect(auto.executed()).toBe(1);
    await auto.host.dispose();

    const { host, client, executed, events } = setup(
      [
        call("send_mail", { to: "ada@example.com" }),
        fauxAssistantMessage("Done"),
      ],
      { policy: "ask" },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Send it" });
    const approval = await asked(client, id);
    expect(approval).toMatchObject({
      tool: "send_mail",
      args: { to: "ada@example.com" },
    });
    // Nothing happens while the question is open.
    expect(executed()).toBe(0);
    expect((await client.sessions.get(id)).run?.status).toBe("running");
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(session.run?.approvals).toBeUndefined();
    expect(executed()).toBe(1);
    expect(results(session)).toMatchObject([{ text: "Sent.", isError: false }]);
    // Clients learn of the question and of its end through the run.
    const seen = events.flatMap((event) =>
      "kind" in event && event.kind === "run.updated"
        ? [event.run.approvals?.length ?? 0]
        : [],
    );
    expect(seen).toContain(1);
    expect(seen.at(-1)).toBe(0);
    // An answer to a question nobody asked is an error.
    await expect(
      client.approvals.resolve(approval.id, "allow"),
    ).rejects.toMatchObject({ code: "APPROVAL_NOT_FOUND" });
    await host.dispose();
  });

  it("turns a no into a tool error the model reads, and the run goes on", async () => {
    const { model, host, client, executed } = setup(
      [call("send_mail"), fauxAssistantMessage("I will not send it then.")],
      { policy: "ask" },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Send it" });
    await client.approvals.resolve((await asked(client, id)).id, "deny");
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(executed()).toBe(0);
    expect(results(session)).toMatchObject([
      { isError: true, text: expect.stringContaining("did not allow") },
    ]);
    expect(JSON.stringify(model.requests[1].messages)).toContain(
      "did not allow",
    );
    expect(session.messages.at(-1)?.parts).toEqual([
      { type: "text", text: "I will not send it then." },
    ]);
    await host.dispose();
  });

  it("asks once when the user allows a tool for the session", async () => {
    const { host, client, executed } = setup(
      [
        call("send_mail"),
        call("send_mail"),
        fauxAssistantMessage("Twice"),
        call("send_mail"),
        fauxAssistantMessage("Again"),
      ],
      { policy: "ask" },
    );
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Send two" });
    await client.approvals.resolve((await asked(client, id)).id, "allow", {
      remember: "session",
    });
    expect((await ended(client, id)).run?.status).toBe("completed");
    await client.runs.start({ sessionId: id, input: "And one more" });
    expect((await ended(client, id)).run?.status).toBe("completed");
    expect(executed()).toBe(3);
    // Another session asks again.
    await host.dispose();
  });

  it("answers no when the run is cancelled while it waits", async () => {
    const { host, client, executed } = setup(
      [call("send_mail"), fauxAssistantMessage("Never asked for")],
      { policy: "ask" },
    );
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    await asked(client, id);
    await client.runs.cancel(run.id);
    const session = await ended(client, id);
    expect(session.run?.status).toBe("cancelled");
    expect(session.run?.approvals).toBeUndefined();
    expect(executed()).toBe(0);
    // The answer the model would have given never arrives.
    expect(JSON.stringify(session.messages)).not.toContain("Never asked for");
    await host.dispose();
  });

  it("lets the application decide each call, before the tool's own policy", async () => {
    const calls: unknown[] = [];
    const { host, client, executed } = setup(
      [call("send_mail", { to: "x" }), fauxAssistantMessage("Refused")],
      {
        policy: "auto",
        toolPolicy: (info) => {
          calls.push(info);
          return "deny";
        },
      },
    );
    const { id } = await client.sessions.create();
    const run = await client.runs.start({ sessionId: id, input: "Send it" });
    const session = await ended(client, id);
    expect(executed()).toBe(0);
    expect(results(session)).toMatchObject([
      { isError: true, text: expect.stringContaining("not allowed") },
    ]);
    expect(calls).toEqual([
      {
        sessionId: id,
        runId: run.id,
        tool: "send_mail",
        args: { to: "x" },
        provided: false,
      },
    ]);
    await host.dispose();
  });

  it("cuts a tool result that is too long, and says so", async () => {
    const model = createScriptedModel([
      call("read_all"),
      fauxAssistantMessage("Read"),
    ]);
    const host = createRuntimeHost({
      model: model.model,
      streamFn: model.streamFn,
      store: createMemoryStore(),
      toolResultLimit: 1000,
      tools: [
        {
          name: "read_all",
          label: "Read",
          description: "Read everything",
          parameters: { type: "object", properties: {} },
          async execute() {
            return {
              content: [{ type: "text", text: "x".repeat(100_000) }],
              details: null,
            };
          },
        },
      ],
    });
    const client = createClient(host);
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Read" });
    const [result] = results(await ended(client, id));
    expect(result.text.length).toBeLessThan(1200);
    expect(result.text).toContain("the first 1000 of 100000 characters");
    // The model reads the same cut text.
    expect(JSON.stringify(model.requests[1].messages).length).toBeLessThan(
      5000,
    );
    await host.dispose();
  });
});

describe("tools a client provides", () => {
  const selection = (read: () => Promise<string> | string) => ({
    name: "read_selection",
    description: "Read the selected text",
    parameters: { type: "object", properties: {} },
    execute: read,
  });

  it("runs a provided tool in the client, after asking, and gives the model its text", async () => {
    const { model, host, client } = setup([
      call("read_selection"),
      fauxAssistantMessage("It says hello"),
    ]);
    const stop = client.tools.provide([selection(() => "hello from the page")]);
    await stop.ready;
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "What is selected?" });
    // A provided tool asks unless the application decided otherwise.
    const approval = await asked(client, id);
    expect(approval.tool).toBe("read_selection");
    await client.approvals.resolve(approval.id, "allow");
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(results(session)).toMatchObject([
      { name: "read_selection", text: "hello from the page", isError: false },
    ]);
    expect(JSON.stringify(model.requests[1].messages)).toContain(
      "hello from the page",
    );
    stop();
    await host.dispose();
  });

  it("reports what the tool throws as a tool error", async () => {
    const { host, client } = setup(
      [call("read_selection"), fauxAssistantMessage("Nothing")],
      { toolPolicy: () => "auto" },
    );
    await client.tools.provide([
      selection(() => {
        throw new Error("Nothing is selected");
      }),
    ]).ready;
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "What is selected?" });
    expect(results(await ended(client, id))).toMatchObject([
      { isError: true, text: "Nothing is selected" },
    ]);
    await host.dispose();
  });

  it("fails a call within a bounded time when the client goes away or never answers", async () => {
    const gone = setup(
      [call("read_selection"), fauxAssistantMessage("Could not read")],
      { toolPolicy: () => "auto" },
    );
    let started = () => {};
    const begun = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stop = gone.client.tools.provide([
      selection(() => {
        started();
        return new Promise<string>(() => {});
      }),
    ]);
    await stop.ready;
    const one = await gone.client.sessions.create();
    await gone.client.runs.start({ sessionId: one.id, input: "Read" });
    await begun;
    stop();
    const left = await ended(gone.client, one.id);
    expect(left.run?.status).toBe("completed");
    expect(results(left)).toMatchObject([
      { isError: true, text: expect.stringContaining("no longer connected") },
    ]);
    await gone.host.dispose();

    const silent = setup(
      [call("read_selection"), fauxAssistantMessage("Too slow")],
      { toolPolicy: () => "auto", providedToolTimeoutMs: 50 },
    );
    const aborted: boolean[] = [];
    await silent.client.tools.provide([
      {
        ...selection(() => ""),
        execute: (_args, { signal }) =>
          new Promise<string>(() => {
            signal.addEventListener("abort", () => aborted.push(true));
          }),
      },
    ]).ready;
    const two = await silent.client.sessions.create();
    const before = Date.now();
    await silent.client.runs.start({ sessionId: two.id, input: "Read" });
    const late = await ended(silent.client, two.id);
    expect(Date.now() - before).toBeLessThan(5000);
    expect(results(late)).toMatchObject([
      { isError: true, text: expect.stringContaining("did not answer") },
    ]);
    // The client is told to stop working on it.
    expect(aborted).toEqual([true]);
    await silent.host.dispose();
  });

  it("asks its tool sources when a run starts, and runs without one that fails or is late", async () => {
    const found = (name: string): HostTool => ({
      name,
      label: name,
      description: name,
      parameters: { type: "object", properties: {} },
      async execute() {
        return { content: [{ type: "text", text: name }], details: null };
      },
    });
    const { model, host, client } = setup([fauxAssistantMessage("Hi")], {
      toolSourceTimeoutMs: 50,
      toolSources: [
        { tools: () => [found("lookup"), found("send_mail")] },
        {
          tools: () => {
            throw new Error("Server is down");
          },
        },
        { tools: () => new Promise<HostTool[]>(() => {}) },
      ],
    });
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Hi" });
    expect((await ended(client, id)).run?.status).toBe("completed");
    // The agent announces its tools to the model on a message of the request.
    const offered = model.requests[0].messages.flatMap((message) =>
      "toolsAdded" in message && Array.isArray(message.toolsAdded)
        ? message.toolsAdded.map((tool: { name: string }) => tool.name)
        : [],
    );
    // The host's own tool of the same name is kept, and is not offered twice.
    expect(offered).toEqual(["send_mail", "lookup"]);
    await host.dispose();
  });

  it("never lets a provided tool take the place of one of the host's own", async () => {
    const { host, client } = setup([]);
    await expect(
      client.tools.provide([{ ...selection(() => ""), name: "send_mail" }])
        .ready,
    ).rejects.toMatchObject({ code: "INVALID_TOOL" });
    await host.dispose();
  });

  it("uses the tool of the client that started the run when two provide one of the same name", async () => {
    const { host, client: first } = setup(
      [
        call("read_selection"),
        fauxAssistantMessage("One"),
        call("read_selection"),
        fauxAssistantMessage("Two"),
        call("read_selection"),
        fauxAssistantMessage("Three"),
      ],
      { toolPolicy: () => "auto" },
    );
    // Two tabs of one application: each has a client, and each provides its page's tool.
    const second = createClient(host);
    const stopFirst = first.tools.provide([selection(() => "the first tab")]);
    const stopSecond = second.tools.provide([
      selection(() => "the second tab"),
    ]);
    await Promise.all([stopFirst.ready, stopSecond.ready]);
    const read = async (client: HarnessClient) => {
      const { id } = await client.sessions.create();
      await client.runs.start({ sessionId: id, input: "What is selected?" });
      return results(await ended(client, id)).at(-1)?.text;
    };
    expect(await read(second)).toBe("the second tab");
    expect(await read(first)).toBe("the first tab");
    // A client that provides none gets the tool that has been there longest.
    expect(await read(createClient(host))).toBe("the first tab");
    stopFirst();
    stopSecond();
    await host.dispose();
  });
});
