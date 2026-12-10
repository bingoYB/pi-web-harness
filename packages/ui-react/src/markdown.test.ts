import { describe, expect, it } from "vitest";
import {
  type Block,
  type Inline,
  imageSource,
  inline,
  parseMarkdown,
  safeLink,
} from "./markdown.js";

const text = (value: string): Inline => ({ type: "text", text: value });
const paragraph = (...children: Inline[]): Block => ({
  type: "paragraph",
  children,
});

describe("blocks", () => {
  it("reads paragraphs, headings, rules and quotes", () => {
    expect(
      parseMarkdown("# Title\n\nFirst\nsecond\n\n---\n\n> quoted\n> more"),
    ).toEqual([
      { type: "heading", level: 1, children: [text("Title")] },
      paragraph(text("First"), { type: "break" }, text("second")),
      { type: "rule" },
      {
        type: "quote",
        children: [paragraph(text("quoted"), { type: "break" }, text("more"))],
      },
    ]);
  });

  it("keeps a code block as it is, and ends an open one at the end", () => {
    expect(
      parseMarkdown("```ts\nconst a = `<b>`;\n\n# no heading\n```\nafter"),
    ).toEqual([
      { type: "code", lang: "ts", text: "const a = `<b>`;\n\n# no heading" },
      paragraph(text("after")),
    ]);
    // A reply that is still streaming has not closed its fence yet.
    expect(parseMarkdown("```\nhalf")).toEqual([
      { type: "code", lang: "", text: "half" },
    ]);
    expect(parseMarkdown("~~~\n```\n~~~")).toEqual([
      { type: "code", lang: "", text: "```" },
    ]);
  });

  it("reads lists, nested lists and where they start", () => {
    expect(parseMarkdown("- one\n- two\n  - inner\n- three")).toEqual([
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [
          [paragraph(text("one"))],
          [
            paragraph(text("two")),
            {
              type: "list",
              ordered: false,
              start: 1,
              items: [[paragraph(text("inner"))]],
            },
          ],
          [paragraph(text("three"))],
        ],
      },
    ]);
    const [list] = parseMarkdown("3. a\n4. b\n\ntext");
    expect(list).toMatchObject({ type: "list", ordered: true, start: 3 });
    expect(list.type === "list" && list.items.length).toBe(2);
  });

  it("gives every table row as many cells as the header", () => {
    expect(parseMarkdown("| a | b |\n|---|:-:|\n| 1 |\n| 2 | 3 | 4 |")).toEqual(
      [
        {
          type: "table",
          head: [[text("a")], [text("b")]],
          rows: [
            [[text("1")], []],
            [[text("2")], [text("3")]],
          ],
        },
      ],
    );
  });

  it("stops nesting at a fixed depth", () => {
    const deep = `${">".repeat(500)} bottom`;
    expect(() => parseMarkdown(deep)).not.toThrow();
    expect(JSON.stringify(parseMarkdown(deep))).toContain("bottom");
  });
});

describe("inline text", () => {
  it("reads emphasis, code and strike-through", () => {
    expect(inline("a **b** *c* `d*e*` ~~f~~")).toEqual([
      text("a "),
      { type: "strong", children: [text("b")] },
      text(" "),
      { type: "em", children: [text("c")] },
      text(" "),
      { type: "code", text: "d*e*" },
      text(" "),
      { type: "del", children: [text("f")] },
    ]);
  });

  it("leaves marks that are not emphasis alone", () => {
    expect(inline("snake_case_name and 2 * 3 * 4")).toEqual([
      text("snake_case_name and 2 * 3 * 4"),
    ]);
    expect(inline("\\*literal\\*")).toEqual([text("*literal*")]);
    expect(inline("an open `tick")).toEqual([text("an open `tick")]);
  });

  it("reads links, bare addresses and images", () => {
    expect(
      inline("[a **b**](https://x.test/p?q=(1)) ![alt](https://i.test/p.png)"),
    ).toEqual([
      {
        type: "link",
        href: "https://x.test/p?q=(1)",
        children: [text("a "), { type: "strong", children: [text("b")] }],
      },
      text(" "),
      { type: "image", src: "https://i.test/p.png", alt: "alt" },
    ]);
    expect(inline("see https://x.test/a.")).toEqual([
      text("see "),
      {
        type: "link",
        href: "https://x.test/a",
        children: [text("https://x.test/a")],
      },
      text("."),
    ]);
  });

  it("keeps raw HTML as text", () => {
    expect(inline("<img src=x onerror=alert(1)><script>x</script>")).toEqual([
      text("<img src=x onerror=alert(1)><script>x</script>"),
    ]);
  });
});

describe("what a reply may point to", () => {
  it("follows only absolute web and mail addresses", () => {
    expect(safeLink("https://x.test/a b")).toBe("https://x.test/a%20b");
    expect(safeLink("mailto:a@x.test")).toBe("mailto:a@x.test");
    for (const href of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "data:text/html,<script>1</script>",
      "vbscript:x",
      "file:///etc/passwd",
      "/settings/delete",
      "//x.test",
      "",
    ])
      expect(safeLink(href), href).toBeUndefined();
  });

  it("loads images only from allowed origins", () => {
    const allowed = ["https://cdn.x.test"];
    expect(imageSource("https://cdn.x.test/a.png?u=1", allowed)).toEqual({
      src: "https://cdn.x.test/a.png?u=1",
    });
    // Another origin could learn from the address what the conversation said.
    expect(imageSource("https://evil.test/p.png?secret=1", allowed)).toEqual({
      blocked: "evil.test",
      href: "https://evil.test/p.png?secret=1",
    });
    expect(imageSource("https://cdn.x.test.evil.test/a.png", allowed)).toEqual(
      expect.objectContaining({ blocked: "cdn.x.test.evil.test" }),
    );
    expect(imageSource("data:image/png;base64,iVBORw0KGgo=", [])).toEqual({
      src: "data:image/png;base64,iVBORw0KGgo=",
    });
    // SVG can carry script and remote references.
    expect(
      imageSource("data:image/svg+xml;base64,PHN2Zz4=", allowed),
    ).toHaveProperty("blocked");
    expect(imageSource("javascript:alert(1)", allowed)).toHaveProperty(
      "blocked",
    );
    expect(imageSource("/local.png", allowed)).toHaveProperty("blocked");
  });
});
