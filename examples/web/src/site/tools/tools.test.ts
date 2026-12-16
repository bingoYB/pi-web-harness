import { describe, expect, it } from "vitest";
import { contrast, formats, parseColor, shades } from "./color";
import { diffLines } from "./diff";
import { encode } from "./encode";
import { defaultOptions, TOOL_IDS, TOOLS } from "./index";
import { findJsonError, formatJson } from "./json";
import { testRegex } from "./regex";
import { convertTimestamp } from "./timestamp";

describe("findJsonError", () => {
  it("accepts what JSON.parse accepts", () => {
    for (const text of [
      "0",
      "-1.5e+3",
      '"\\u00e9\\n"',
      "[]",
      '{"a":[1,{"b":null}],"c":true}',
      " \n{ } ",
    ]) {
      expect(findJsonError(text)).toBeUndefined();
      expect(() => JSON.parse(text)).not.toThrow();
    }
  });

  it("names the problem and where it is, by line and column", () => {
    expect(findJsonError('{"a": 1,\n  "b": [1,]\n}')).toMatchObject({
      problem: "trailing-comma",
      line: 2,
      column: 10,
    });
    expect(findJsonError("{'a': 1}")).toMatchObject({
      problem: "single-quote",
      line: 1,
      column: 2,
    });
    expect(findJsonError('{"a" 1}')).toMatchObject({ problem: "colon" });
    expect(findJsonError('{"a": 1 "b": 2}')).toMatchObject({
      problem: "comma",
    });
    expect(findJsonError("[1, 2")).toMatchObject({ problem: "end" });
    expect(findJsonError("01")).toMatchObject({ problem: "number" });
    expect(findJsonError('"a\\x"')).toMatchObject({ problem: "escape" });
    expect(findJsonError("{} {}")).toMatchObject({ problem: "after" });
    expect(findJsonError("  ")).toMatchObject({ problem: "empty" });
  });

  it("stops at a depth instead of overflowing the stack", () => {
    expect(findJsonError("[".repeat(100_000))).toMatchObject({
      problem: "depth",
    });
  });
});

describe("formatJson", () => {
  it("indents, minifies and sorts keys", () => {
    const options = { mode: "format", indent: "2", sortKeys: true } as const;
    const result = formatJson('{"b":1,"a":{"d":2,"c":3}}', options);
    expect(result).toMatchObject({
      ok: true,
      text: '{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}',
      stats: { root: "object", keys: 4, depth: 2 },
    });
    expect(
      formatJson('{ "a": [1, 2] }', { ...options, mode: "minify" }),
    ).toMatchObject({ ok: true, text: '{"a":[1,2]}' });
  });
});

describe("encode", () => {
  it("round-trips UTF-8 through Base64, Base64URL and URL encoding", () => {
    const text = "Pi 工具箱：在浏览器里运行。?&=/+";
    for (const encoding of ["base64", "base64url", "url"] as const) {
      const encoded = encode(text, encoding, "encode");
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) continue;
      expect(encode(encoded.text, encoding, "decode")).toMatchObject({
        ok: true,
        text,
      });
    }
    expect(encode("aGk=", "base64", "decode")).toMatchObject({ text: "hi" });
  });

  it("says why a decode failed", () => {
    expect(encode("a$b", "base64", "decode")).toEqual({
      ok: false,
      problem: "base64",
    });
    // 0xff is never a byte of UTF-8.
    expect(encode("/w==", "base64", "decode")).toEqual({
      ok: false,
      problem: "utf8",
    });
    expect(encode("%E4%B8", "url", "decode")).toEqual({
      ok: false,
      problem: "percent",
    });
  });
});

describe("testRegex", () => {
  it("lists matches with numbered and named groups", () => {
    const result = testRegex(
      "(?<user>\\w+)@(\\w+)\\.com",
      "g",
      "ada@example.com, grace@example.com",
    );
    expect(result.ok && result.matches.map((match) => match.text)).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(result.ok && result.matches[0].groups).toEqual([
      { name: "1", text: "ada" },
      { name: "2", text: "example" },
      { name: "user", text: "ada" },
    ]);
  });

  it("moves past an empty match, and reports a bad pattern or flag", () => {
    const empty = testRegex("x*", "g", "ab");
    expect(empty.ok && empty.matches.length).toBe(3);
    expect(testRegex("(", "", "a").ok).toBe(false);
    expect(testRegex("a", "gg", "a").ok).toBe(false);
  });
});

describe("diffLines", () => {
  it("marks added and removed lines, removals first", () => {
    const result = diffLines("a\nb\nc", "a\nB\nc\nd", {
      ignoreWhitespace: false,
      ignoreCase: false,
    });
    expect(result).toMatchObject({ ok: true, added: 2, removed: 1 });
    expect(
      result.ok && result.lines.map((line) => `${line.kind} ${line.text}`),
    ).toEqual(["same a", "removed b", "added B", "same c", "added d"]);
  });

  it("can ignore case and whitespace", () => {
    expect(
      diffLines(" A  b", "a b", { ignoreWhitespace: true, ignoreCase: true }),
    ).toMatchObject({ added: 0, removed: 0 });
  });
});

describe("convertTimestamp", () => {
  it("reads seconds, milliseconds and dates", () => {
    expect(convertTimestamp("1700000000", "UTC", "en")).toMatchObject({
      ok: true,
      read: "seconds",
      iso: "2023-11-14T22:13:20.000Z",
    });
    expect(convertTimestamp("1700000000000", "UTC", "en")).toMatchObject({
      read: "milliseconds",
      seconds: "1700000000",
    });
    expect(
      convertTimestamp("2023-11-14T22:13:20Z", "Asia/Tokyo", "en"),
    ).toMatchObject({ read: "date", ms: 1_700_000_000_000 });
    expect(convertTimestamp("tomorrow-ish", "UTC", "en")).toEqual({
      ok: false,
      problem: "invalid",
    });
  });
});

describe("colors", () => {
  it("parses the usual notations into the same colour", () => {
    const expected = { r: 19, g: 101, b: 75, a: 1 };
    for (const text of ["#13654b", "#13654BFF", "rgb(19, 101, 75)"])
      expect(parseColor(text)).toEqual(expected);
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("not a colour")).toBeUndefined();
    expect(formats(expected)).toEqual({
      hex: "#13654b",
      rgb: "rgb(19 101 75)",
      hsl: "hsl(161 68% 24%)",
    });
  });

  it("measures contrast as WCAG does, and labels shades readably", () => {
    const white = { r: 255, g: 255, b: 255, a: 1 };
    const black = { r: 0, g: 0, b: 0, a: 1 };
    expect(contrast(white, black)).toBe(21);
    for (const shade of shades({ r: 19, g: 101, b: 75, a: 1 })) {
      const background = parseColor(shade.hex);
      const text = parseColor(shade.text);
      if (!background || !text) throw new Error(shade.hex);
      expect(contrast(background, text)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("every tool", () => {
  it("works on its starting input and on its sample, in both languages", () => {
    for (const id of TOOL_IDS) {
      const tool = TOOLS[id];
      for (const lang of ["zh-CN", "en"] as const) {
        const options = defaultOptions(tool);
        const initial = { fields: tool.initial, options };
        expect(tool.run(initial, lang).ok, `${id} initial`).toBe(true);
        const sample = { fields: tool.sample, options };
        expect(tool.run(sample, lang).ok, `${id} sample`).toBe(true);
      }
    }
  });
});
