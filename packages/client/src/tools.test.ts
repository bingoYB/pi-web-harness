import type { ClientTransport, Command } from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import { createClient } from "./index.js";

function setup() {
  const commands: Command[] = [];
  const transport: ClientTransport = {
    subscribe: () => () => {},
    async request(command) {
      commands.push(command);
      return command.type === "run.start" ? { id: "run-1" } : null;
    },
  };
  /** The latest `run.start` that was sent. */
  const started = () =>
    commands
      .filter(
        (command): command is Extract<Command, { type: "run.start" }> =>
          command.type === "run.start",
      )
      .at(-1);
  return { client: createClient(transport), started };
}
const tool = {
  name: "read_page",
  description: "Read the page",
  parameters: { type: "object", properties: {} },
  execute: () => "The page.",
};

describe("the tools a client provides", () => {
  it("says whether they are still provided, and a run is told of those only", async () => {
    const { client, started } = setup();
    // A component that mounts and unmounts provides and stops, again and again.
    for (let n = 0; n < 20; n++) {
      const stop = client.tools.provide([tool]);
      await stop.ready;
      expect(stop.active).toBe(true);
      stop();
      expect(stop.active).toBe(false);
    }
    await client.runs.start({ sessionId: "s", input: "Hello" });
    expect(started()?.toolProviders).toBeUndefined();

    const kept = client.tools.provide([tool]);
    await kept.ready;
    await client.runs.start({ sessionId: "s", input: "Hello" });
    expect(started()?.toolProviders).toEqual([kept.providerId]);
    kept();
  });

  it("names the newest sixteen when it provides more, which is what a command takes", async () => {
    const { client, started } = setup();
    const all = Array.from({ length: 20 }, () => client.tools.provide([tool]));
    await Promise.all(all.map((one) => one.ready));
    await client.runs.start({ sessionId: "s", input: "Hello" });
    expect(started()?.toolProviders).toEqual(
      all.slice(-16).map((one) => one.providerId),
    );
    for (const stop of all) stop();
  });
});
