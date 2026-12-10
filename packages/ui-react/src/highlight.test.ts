import { describe, expect, it } from "vitest";
import { highlight } from "./highlight.js";

const kinds = (code: string, lang: string) =>
  highlight(code, lang)
    .filter((token) => token.kind)
    .map((token) => `${token.kind}:${token.text}`);

describe("code highlighting", () => {
  it("marks comments, strings, numbers and keywords", () => {
    expect(kinds('const a = "x // y"; // note\nreturn 42;', "ts")).toEqual([
      "keyword:const",
      'string:"x // y"',
      "comment:// note",
      "keyword:return",
      "number:42",
    ]);
    expect(kinds("x = 1  # why\ndef f(): pass", "python")).toEqual([
      "number:1",
      "comment:# why",
      "keyword:def",
      "keyword:pass",
    ]);
    expect(kinds("SELECT 1 -- one", "sql")).toEqual([
      "number:1",
      "comment:-- one",
    ]);
  });

  it("returns exactly the text it was given", () => {
    const code = "if (a) {\n  /* open\n  b = `t`;\n";
    for (const lang of ["js", "python", "text", "unknown"])
      expect(
        highlight(code, lang)
          .map((token) => token.text)
          .join(""),
      ).toBe(code);
  });

  it("leaves plain text and very long blocks alone", () => {
    expect(highlight("const a = 1", "text")).toEqual([{ text: "const a = 1" }]);
    const long = "const a = 1;\n".repeat(4000);
    expect(highlight(long, "js")).toEqual([{ text: long }]);
  });
});
