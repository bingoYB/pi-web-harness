import { getCurrentTools } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { createClient } from "@pi-web-harness/client";
import {
  type Command,
  type HarnessEvent,
  PROTOCOL_VERSION,
  type Session,
  type ToolSpec,
} from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createScriptedModel } from "../test/scripted-model.js";
import {
  createRuntimeHost,
  defineTask,
  type HostConnection,
  type RuntimeOptions,
} from "./index.js";

const v = PROTOCOL_VERSION;
const selection: ToolSpec = {
  name: "read_selection",
  description: "Read the selected text",
  parameters: { type: "object", properties: {} },
};
const provide = (tools: ToolSpec[]): Command => ({
  v,
  type: "tools.provide",
  providerId: "page",
  tools,
});
const echo = defineTask<string>({
  name: "echo",
  prepare: (prompt) => ({ prompt }),
});

function setup(
  replies: Parameters<typeof createScriptedModel>[0],
  options: Partial<RuntimeOptions> & { tokensPerSecond?: number } = {},
) {
  const { tokensPerSecond, ...rest } = options;
  const model = createScriptedModel(replies, { tokensPerSecond });
  const host = createRuntimeHost({
    model: model.model,
    streamFn: model.streamFn,
    toolPolicy: () => "auto",
    tasks: [echo],
    ...rest,
  });
  return { host, client: createClient(host), model };
}

/** What a connection hears, from now on. */
function listen(connection: { subscribe: HostConnection["subscribe"] }) {
  const events: HarnessEvent[] = [];
  connection.subscribe((event) => events.push(event));
  return events;
}

async function ended(
  client: ReturnType<typeof createClient>,
  id: string,
): Promise<Session> {
  await expect
    .poll(async () => (await client.sessions.get(id)).run?.status, {
      timeout: 10000,
    })
    .not.toBe("running");
  return client.sessions.get(id);
}

const toolResults = (session: Session) =>
  session.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "tool-result" ? [part] : [],
    ),
  );

describe("connections", () => {
  it("sends a tool invocation to the connection that provides the tool, and everything else to all", async () => {
    const { host, client } = setup([
      fauxAssistantMessage(fauxToolCall("read_selection", {}), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("It says hello"),
    ]);
    const page = host.connect();
    const other = host.connect();
    const heard = {
      page: listen(page),
      other: listen(other),
      host: listen(host),
    };
    page.subscribe((event) => {
      if ("kind" in event && event.kind === "tool.invoke")
        void page.request({
          v,
          type: "tools.result",
          invocationId: event.invocationId,
          text: "hello from the page",
          isError: false,
        });
    });
    await page.request(provide([selection]));

    // Another connection starts the run: a connection is a whole transport.
    const remote = createClient(other);
    const { id } = await remote.sessions.create();
    await remote.runs.start({ sessionId: id, input: "What is selected?" });
    const session = await ended(client, id);
    expect(toolResults(session)).toMatchObject([
      { text: "hello from the page", isError: false },
    ]);

    const invoked = (events: HarnessEvent[]) =>
      events.filter((event) => "providerId" in event).length;
    expect(invoked(heard.page)).toBe(1);
    expect(invoked(heard.other)).toBe(0);
    // The host itself, which an in-process client uses, sees everything.
    expect(invoked(heard.host)).toBe(1);
    // The run's own events reach every connection.
    const updates = (events: HarnessEvent[]) =>
      events.filter((event) => "sessionId" in event).length;
    expect(updates(heard.page)).toBeGreaterThan(0);
    expect(updates(heard.page)).toBe(updates(heard.other));
    await host.dispose();
  });

  it("refuses the tools of a provider that another connection provides, until it withdraws them", async () => {
    const { host } = setup([]);
    const first = host.connect();
    const second = host.connect();
    const forbidden = { code: "FORBIDDEN" };

    // Ownership begins once the host accepted the tools.
    await expect(
      first.request(provide([{ ...selection, name: "" }])),
    ).rejects.toMatchObject({ code: "INVALID_COMMAND" });
    await second.request(provide([selection]));
    await expect(first.request(provide([selection]))).rejects.toMatchObject(
      forbidden,
    );
    // The owner may replace its tools, and the in-process client is not a connection.
    await second.request(provide([selection, { ...selection, name: "b" }]));
    await host.request(provide([selection]));
    await expect(first.request(provide([]))).rejects.toMatchObject(forbidden);

    // An empty list ends ownership.
    await second.request(provide([]));
    await first.request(provide([selection]));
    await expect(second.request(provide([selection]))).rejects.toMatchObject(
      forbidden,
    );
    await host.dispose();
  });

  it("sends a task's progress only to the connection that waits for it", async () => {
    const { host } = setup([
      fauxAssistantMessage("A harness is a set of straps and more."),
    ]);
    const caller = host.connect();
    const other = host.connect();
    const heard = {
      caller: listen(caller),
      other: listen(other),
      host: listen(host),
    };
    await caller.request({
      v,
      type: "task.run",
      id: "t1",
      name: "echo",
      input: "harness",
      progress: true,
    });
    const progress = (events: HarnessEvent[]) =>
      events.filter((event) => "taskId" in event).length;
    expect(progress(heard.caller)).toBeGreaterThan(0);
    expect(progress(heard.other)).toBe(0);
    expect(progress(heard.host)).toBe(progress(heard.caller));
    await host.dispose();
  });

  it("withdraws its tools on close, and leaves its runs going", async () => {
    const { host, client } = setup([
      fauxAssistantMessage(fauxToolCall("read_selection", {}), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Could not read"),
    ]);
    const page = host.connect();
    const other = host.connect();
    let invoked = () => {};
    const asked = new Promise<void>((resolve) => {
      invoked = resolve;
    });
    // The page never answers: it is about to go.
    page.subscribe((event) => {
      if ("kind" in event && event.kind === "tool.invoke") invoked();
    });
    const heard = listen(page);
    await page.request(provide([selection]));
    const remote = createClient(page);
    const { id } = await remote.sessions.create();
    await remote.runs.start({ sessionId: id, input: "Read" });
    await asked;

    page.close();
    const count = heard.length;
    const session = await ended(client, id);
    expect(session.run?.status).toBe("completed");
    expect(toolResults(session)).toMatchObject([
      { isError: true, text: expect.stringContaining("no longer connected") },
    ]);
    // Its events stopped, and it sends nothing more.
    expect(heard.length).toBe(count);
    await expect(
      page.request({ v, type: "session.list" }),
    ).rejects.toMatchObject({ code: "DISCONNECTED" });
    // The provider is free again, and a second close changes nothing.
    page.close();
    await other.request(provide([selection]));
    await host.dispose();
  });

  it("cancels the tasks it waits for on close", async () => {
    const { host, client } = setup(
      [fauxAssistantMessage("word ".repeat(2000))],
      { tokensPerSecond: 50 },
    );
    const caller = host.connect();
    const pending = caller.request({
      v,
      type: "task.run",
      id: "slow",
      name: "echo",
      input: "go",
    });
    // Let the host begin the task before the caller goes.
    await new Promise((resolve) => setTimeout(resolve, 20));
    caller.close();
    await expect(pending).rejects.toMatchObject({ code: "TASK_CANCELLED" });
    // The host goes on serving others.
    expect(await client.tasks.list()).toMatchObject([{ name: "echo" }]);
    await host.dispose();
  });

  it("withdraws tools that the host accepted after the connection closed", async () => {
    const { host, client, model } = setup([fauxAssistantMessage("Nothing")]);
    const late = host.connect();
    const accepted = late.request(provide([selection]));
    late.close();
    await accepted;
    // Nothing would answer an invocation, so the model is not offered the tool.
    const { id } = await client.sessions.create();
    await client.runs.start({ sessionId: id, input: "Read" });
    await ended(client, id);
    const offered = getCurrentTools(model.requests[0].messages).map(
      (tool) => tool.name,
    );
    expect(offered).not.toContain("read_selection");
    await host.dispose();
  });
});
