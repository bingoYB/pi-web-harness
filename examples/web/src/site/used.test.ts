import type { AnswerSlotProps } from "@pi-web-harness/ui-react";
import { describe, expect, it } from "vitest";
import { toolsUsed } from "./used";

type Turn = AnswerSlotProps["turn"];
let next = 0;
const result = (name: string, text: string, isError = false): Turn[number] => ({
  id: `m${next++}`,
  role: "tool",
  createdAt: next,
  parts: [{ type: "tool-result", toolCallId: `c${next}`, name, text, isError }],
});
const read = (id: string) => JSON.stringify({ tool: { id, name: id } });

describe("the tools an answer used", () => {
  it("are the site's tools its turn read or changed, once each, in order", () => {
    const turn: Turn = [
      {
        id: "u",
        role: "user",
        createdAt: 0,
        parts: [{ type: "text", text: "?" }],
      },
      result("read_tool", read("json")),
      result(
        "open_tool",
        JSON.stringify({ opened: "color", ...JSON.parse(read("color")) }),
      ),
      result("set_input", read("json")),
    ];
    expect(toolsUsed(turn)).toEqual(["json", "color"]);
  });

  it("leave out what is not a known tool of the site", () => {
    expect(
      toolsUsed([
        // A result that names no tool, as reading does with no tool open.
        result("read_tool", JSON.stringify({ page: "home", tools: [] })),
        // An id the site does not have: no link is drawn to it.
        result("read_tool", read("javascript:alert(1)")),
        // A failed call, and a tool of somebody else.
        result("run_tool", "There is no tool", true),
        result("fetch_page", read("regex")),
        result("read_tool", "not JSON"),
      ]),
    ).toEqual([]);
  });
});
