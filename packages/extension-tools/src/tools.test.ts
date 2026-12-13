import { afterEach, expect, it, vi } from "vitest";
import { activateTab, captureVisibleTab, listTabs } from "./background.js";
import { readPageText, readSelection } from "./content.js";

afterEach(() => vi.unstubAllGlobals());
const context = { signal: new AbortController().signal };

function page(text: string, selected = "") {
  vi.stubGlobal("document", { title: "Locks", body: { innerText: text } });
  vi.stubGlobal("location", { href: "https://example.org/locks" });
  vi.stubGlobal("getSelection", () => ({ toString: () => selected }));
}

it("reads the page's title, address and text, up to what was asked for", async () => {
  page("First line   \n\n\n\nSecond line");
  const tool = readPageText({ maxChars: 100 });
  expect(await tool.execute({}, context)).toBe(
    "Title: Locks\nAddress: https://example.org/locks\n\nFirst line\n\nSecond line",
  );
  page("x".repeat(500));
  const cut = String(await tool.execute({ maxChars: 20 }, context));
  expect(cut).toContain(`${"x".repeat(20)}\n`);
  expect(cut).toContain("[The first 20 of 500 characters are shown.]");
  // What the model writes is checked: no number, a huge one, or no arguments at all.
  for (const args of [{ maxChars: "all" }, { maxChars: 1e9 }, null, "text"])
    expect(String(await tool.execute(args, context))).toContain(
      "[The first 100 of 500 characters are shown.]",
    );
  page("");
  expect(await tool.execute({}, context)).toContain(
    "(The page shows no text.)",
  );
});

it("reads the selection, and says so when there is none", async () => {
  page("Text", "  the selected words ");
  expect(await readSelection().execute({}, context)).toBe("the selected words");
  page("Text");
  expect(await readSelection().execute({}, context)).toBe(
    "Nothing is selected on the page.",
  );
});

it("states the permission each background tool needs, and asks before each", () => {
  const tools = [captureVisibleTab(), listTabs(), activateTab()];
  expect(
    tools.map((tool) => [tool.name, tool.permissions, tool.policy]),
  ).toEqual([
    ["capture_visible_tab", ["activeTab"], "ask"],
    ["list_tabs", ["tabs"], "ask"],
    ["activate_tab", [], "ask"],
  ]);
});

it("captures, lists and activates tabs through the browser's own calls", async () => {
  const update = vi.fn(async (id: number) => ({
    id,
    windowId: 4,
    title: "Docs",
  }));
  const focus = vi.fn(async () => ({}));
  vi.stubGlobal("chrome", {
    tabs: {
      captureVisibleTab: vi.fn(async () => "data:image/jpeg;base64,QUJD"),
      query: vi.fn(async () => [
        { id: 1, active: true, title: "Locks", url: "https://example.org/" },
        { id: 2, active: false },
      ]),
      update,
    },
    windows: { update: focus },
  });
  expect((await captureVisibleTab().execute("a", {})).content).toEqual([
    { type: "text", text: "A picture of the visible part of the tab." },
    { type: "image", data: "QUJD", mimeType: "image/jpeg" },
  ]);
  expect((await listTabs().execute("b", {})).content).toEqual([
    {
      type: "text",
      text: "id 1 | in front | Locks | https://example.org/\nid 2 | (no title) | (address not available)",
    },
  ]);
  expect((await activateTab().execute("c", { tabId: 2 })).content).toEqual([
    { type: "text", text: "Tab 2 is in front: Docs" },
  ]);
  expect(update).toHaveBeenCalledWith(2, { active: true });
  expect(focus).toHaveBeenCalledWith(4, { focused: true });
  // The model's arguments are not trusted to be a tab id.
  await expect(activateTab().execute("d", { tabId: "2" })).rejects.toThrow(
    "tabId",
  );
});

it("uses Firefox's promise-returning `browser` where there is one", async () => {
  // In Firefox's Manifest V2, `chrome` takes callbacks and returns nothing.
  vi.stubGlobal("chrome", { tabs: { query: () => undefined } });
  vi.stubGlobal("browser", {
    tabs: { query: vi.fn(async () => [{ id: 3, active: true, title: "Fx" }]) },
  });
  expect((await listTabs().execute("e", {})).content).toEqual([
    { type: "text", text: "id 3 | in front | Fx | (address not available)" },
  ]);
});
