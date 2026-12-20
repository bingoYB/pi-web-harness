import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Part } from "@pi-web-harness/protocol";
import { describe, expect, it } from "vitest";
import {
  A2UI_VERSION,
  basicCatalogDocument,
  createA2uiFormat,
} from "./host.js";

const BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
const CAPABILITIES = { supportedCatalogIds: [BASIC] };
const FORM = `<a2ui>
surface("main")
$/form/name = ""
root = Column([nameField, go])
nameField = TextField("Name", $/form/name)
go = Button(Text("Send"), action=Event("submit", {name: $/form/name}, userMessage="Sent the form"))
</a2ui>`;

/** Feed a reply in pieces of `size` characters, as a stream would. */
function read(
  run: NonNullable<ReturnType<ReturnType<typeof createA2uiFormat>["begin"]>>,
  reply: string,
  size = 7,
) {
  const parts: Part[] = [];
  for (let at = 0; at < reply.length; at += size)
    parts.push(...run.feed(reply.slice(at, at + size)));
  parts.push(...run.close());
  // Text that arrived in pieces is one part to a reader.
  return parts.reduce<Part[]>((all, part) => {
    const last = all.at(-1);
    if (part.type === "text" && last?.type === "text")
      all[all.length - 1] = { type: "text", text: last.text + part.text };
    else all.push(part);
    return all;
  }, []);
}
const begin = (options?: Parameters<typeof createA2uiFormat>[0]) => {
  const run = createA2uiFormat(options).begin(CAPABILITIES);
  if (!run) throw new Error("The format did not begin");
  return run;
};
const kinds = (part: Part | undefined) =>
  part?.type === "a2ui"
    ? part.messages.map((message) =>
        Object.keys(message as object).filter((key) => key !== "version"),
      )
    : undefined;

describe("the catalog", () => {
  it("is the one the installed renderer draws", () => {
    const require = createRequire(import.meta.url);
    const installed = join(
      dirname(require.resolve("@a2ui/web_core")),
      "v1_0/schemas/catalogs/basic/catalog.json",
    );
    // A new @a2ui/web_core needs `node scripts/sync-a2ui-catalog.mjs`.
    expect(basicCatalogDocument).toEqual(
      JSON.parse(readFileSync(installed, "utf8")),
    );
    expect(basicCatalogDocument.catalogId).toBe(BASIC);
  });
});

describe("the A2UI response format", () => {
  it("says what it speaks, and stays out of a run whose client draws none of its catalogs", () => {
    const format = createA2uiFormat();
    expect(format.id).toBe("a2ui");
    expect(format.info).toEqual({ version: A2UI_VERSION, catalogIds: [BASIC] });
    expect(format.begin(undefined)).toBeUndefined();
    expect(format.begin({ supportedCatalogIds: [] })).toBeUndefined();
    expect(
      format.begin({ supportedCatalogIds: ["https://example.com/other.json"] }),
    ).toBeUndefined();
    expect(format.begin("yes")).toBeUndefined();
  });

  it("teaches the model the notation, without media components unless asked", () => {
    const prompt = begin().systemPrompt;
    expect(prompt).toContain("<a2ui>");
    expect(prompt).toContain("TextField(");
    expect(prompt).not.toContain("Video(");
    expect(prompt).not.toContain("• Image(");
    expect(begin({ components: "all" }).systemPrompt).toContain("Video(");
    const few = begin({ components: ["Text", "Button", "Column"] });
    expect(few.systemPrompt).not.toContain("TextField(");
    expect(few.systemPrompt.length).toBeLessThan(prompt.length);
    expect(begin({ notation: "json" }).systemPrompt).toContain("<a2ui-json>");
    expect(begin({ instructions: "Only forms." }).systemPrompt).toMatch(
      /^Only forms\./,
    );
  });

  it("turns a block into checked messages between the text around it, however the stream is cut", () => {
    for (const size of [1, 3, 7, 1000]) {
      const run = begin();
      const parts = read(run, `Fill this in.\n${FORM}\nThanks.`, size);
      expect(parts.map((part) => part.type)).toEqual(["text", "a2ui", "text"]);
      expect(parts[0]).toEqual({ type: "text", text: "Fill this in.\n" });
      expect(parts[2]).toEqual({ type: "text", text: "\nThanks." });
      expect(kinds(parts[1])).toEqual([["createSurface"]]);
      expect(JSON.stringify(parts[1])).toContain(
        '"userMessage":"Sent the form"',
      );
      expect(run.rejected?.()).toBeUndefined();
    }
  });

  it("holds back text that may be the start of a block, and lets it go when it is not", () => {
    const run = begin();
    expect(run.feed("a < b and <a2")).toEqual([
      { type: "text", text: "a < b and " },
    ]);
    expect(run.feed("x")).toEqual([{ type: "text", text: "<a2x" }]);
    expect(run.feed(" <a2u")).toEqual([{ type: "text", text: " " }]);
    expect(run.close()).toEqual([{ type: "text", text: "<a2u" }]);
  });

  it("drops a block that is not valid and says why, without disturbing the rest of the answer", () => {
    const run = begin();
    const parts = read(
      run,
      `One <a2ui>\nroot = Nope("x")\n</a2ui> two ${FORM} three <a2ui>\nroot = Text("open`,
    );
    expect(parts.map((part) => part.type)).toEqual(["text", "a2ui", "text"]);
    expect(parts[0]).toEqual({ type: "text", text: "One  two " });
    expect(parts[2]).toEqual({ type: "text", text: " three " });
    const said = run.rejected?.() ?? "";
    expect(said).toContain("Nope");
    expect(said).toContain("was not closed");
    // Said once.
    expect(run.rejected?.()).toBeUndefined();
  });

  it("reads each block on its own, so two may use the same surface id", () => {
    const run = begin();
    const parts = read(run, `${FORM} and ${FORM}`);
    expect(parts.map((part) => part.type)).toEqual(["a2ui", "text", "a2ui"]);
    expect(run.rejected?.()).toBeUndefined();
  });

  it("reads the JSON notation, and refuses function calls in it", () => {
    const run = begin({ notation: "json" });
    const surface = { surfaceId: "s", catalogId: BASIC };
    const good = [
      { version: "1.0", createSurface: surface },
      {
        version: "1.0",
        updateComponents: {
          surfaceId: "s",
          components: [{ id: "root", component: "Text", text: "Hello" }],
        },
      },
    ];
    const call = [
      { version: "1.0", createSurface: surface },
      {
        version: "1.0",
        callRendererFunction: {
          functionCallId: "1",
          wantResponse: false,
          call: { call: "openUrl", args: { url: "https://example.com" } },
        },
      },
    ];
    const parts = read(
      run,
      `<a2ui-json>${JSON.stringify(good)}</a2ui-json><a2ui-json>${JSON.stringify(call)}</a2ui-json>`,
    );
    expect(parts.map(kinds)).toEqual([
      [["createSurface"], ["updateComponents"]],
    ]);
    expect(run.rejected?.()).toBeTruthy();
  });

  it("limits the components of a surface, the size of a block and the blocks of an answer", () => {
    const many = Array.from({ length: 6 }, (_, i) => `Text("Line ${i}")`);
    const wide = `<a2ui>\nroot = Column([${many.join(", ")}])\n</a2ui>`;
    const small = begin({ limits: { componentsPerSurface: 5 } });
    expect(read(small, wide)).toEqual([]);
    expect(small.rejected?.()).toContain("at most 5 components");

    const tight = begin({ limits: { blockSize: 200 } });
    expect(read(tight, wide)).toEqual([]);
    expect(tight.rejected?.()).toContain("too large");

    // A block far over the limit is refused for its size, before anything
    // looks inside it: what it says is not even valid.
    const huge = begin({ limits: { blockSize: 200 } });
    expect(
      read(huge, `<a2ui>\n${"not interface ".repeat(40)}\n</a2ui>`),
    ).toEqual([]);
    expect(huge.rejected?.()).toContain("too large");

    const few = begin({ limits: { messagesPerTurn: 2 } });
    const parts = read(few, `${FORM}${FORM}${FORM}`);
    expect(parts.map((part) => part.type)).toEqual(["a2ui", "a2ui"]);
    expect(few.rejected?.()).toContain("Too many");
    // The count is per answer: the next one starts again.
    expect(read(few, FORM).map((part) => part.type)).toEqual(["a2ui"]);
  });

  it("describes an action to the model as data and to the reader as the user's words", () => {
    const format = createA2uiFormat();
    const action = {
      name: "submit",
      surfaceId: "main",
      sourceComponentId: "go",
      timestamp: "2026-12-10T10:00:00.000Z",
      context: { name: "Ada" },
    };
    const described = format.describeInput?.({
      kind: "a2ui.action",
      message: {
        version: "1.0",
        action: { ...action, userMessage: "Sent the form" },
      },
    });
    expect(described?.shown).toBe("Sent the form");
    expect(described?.model).toContain('"context":{"name":"Ada"}');
    expect(described?.model).toContain('"Sent the form"');
    expect(
      format.describeInput?.({
        kind: "a2ui.action",
        message: { version: "1.0", action },
      })?.shown,
    ).toBe("submit");
    for (const message of [
      { version: "1.0", action: { name: "submit" } },
      { version: "0.9", action },
      { version: "1.0", error: { code: "X", message: "y" } },
      "submit",
    ])
      expect(() =>
        format.describeInput?.({ kind: "a2ui.action", message }),
      ).toThrow(/Not a valid A2UI action/);
    expect(() =>
      createA2uiFormat({ limits: { blockSize: 50 } }).describeInput?.({
        kind: "a2ui.action",
        message: { version: "1.0", action },
      }),
    ).toThrow(/too much data/);
    // Its size is checked before its shape.
    expect(() =>
      createA2uiFormat({ limits: { blockSize: 50 } }).describeInput?.({
        kind: "a2ui.action",
        message: { nothing: "valid ".repeat(20) },
      }),
    ).toThrow(/too much data/);
    expect(format.describeInput?.({ kind: "other" } as never)).toBeUndefined();
  });

  it("refuses a catalog of another A2UI version", () => {
    expect(() =>
      createA2uiFormat({
        catalogs: [{ ...basicCatalogDocument, protocolVersion: "0.9" }],
      }),
    ).toThrow();
  });
});
