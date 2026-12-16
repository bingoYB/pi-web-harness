/**
 * JSON checking and formatting. The browser's own `JSON.parse` says where it
 * stopped in words that differ from one engine to the next, so this checks the
 * grammar itself to report the same line, column and reason everywhere.
 */

export type JsonProblem =
  | "empty"
  | "end"
  | "unexpected"
  | "single-quote"
  | "key"
  | "colon"
  | "comma"
  | "trailing-comma"
  | "string"
  | "escape"
  | "control"
  | "number"
  | "after"
  | "depth";

export interface JsonError {
  problem: JsonProblem;
  /** Offset in UTF-16 code units, and the 1-based line and column it is at. */
  offset: number;
  line: number;
  column: number;
  /** The character found there, if any. */
  found?: string;
}

const MAX_DEPTH = 512;

class Stop {
  constructor(
    readonly problem: JsonProblem,
    readonly offset: number,
  ) {}
}

/** Where `text` stops being JSON, or nothing when it is JSON. */
export function findJsonError(text: string): JsonError | undefined {
  let i = 0;
  const space = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i++;
  };
  const fail = (problem: JsonProblem, at = i): never => {
    throw new Stop(problem, at);
  };
  const string = () => {
    // At the opening quote.
    i++;
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        i++;
        return;
      }
      if (c === "\\") {
        const next = text[i + 1];
        if (next === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6)))
            fail("escape");
          i += 6;
        } else if (next !== undefined && '"\\/bfnrt'.includes(next)) i += 2;
        else fail("escape");
        continue;
      }
      if (c < " ") fail("control");
      i++;
    }
    fail("string");
  };
  const number = () => {
    const match = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!match) fail("number");
    i += (match as RegExpExecArray)[0].length;
    // `01`, `1.`, `1e`: a number that goes on where it may not.
    if (/[\d.eE]/.test(text[i] ?? "")) fail("number");
  };
  const value = (depth: number): void => {
    if (depth > MAX_DEPTH) fail("depth");
    space();
    const c = text[i];
    if (c === undefined) fail("end");
    if (c === "{") object(depth);
    else if (c === "[") array(depth);
    else if (c === '"') string();
    else if (c === "'") fail("single-quote");
    else if (c === "-" || (c >= "0" && c <= "9")) number();
    else literal();
  };
  const literal = () => {
    for (const word of ["true", "false", "null"])
      if (text.startsWith(word, i)) {
        i += word.length;
        return;
      }
    fail("unexpected");
  };
  const object = (depth: number) => {
    i++;
    space();
    if (text[i] === "}") {
      i++;
      return;
    }
    // Where the last comma was: a trailing comma is reported there, not at the bracket.
    let comma = i;
    for (;;) {
      space();
      if (text[i] === undefined) fail("end");
      if (text[i] === "}") fail("trailing-comma", comma);
      if (text[i] === "'") fail("single-quote");
      if (text[i] !== '"') fail("key");
      string();
      space();
      if (text[i] === undefined) fail("end");
      if (text[i] !== ":") fail("colon");
      i++;
      value(depth + 1);
      space();
      if (text[i] === "}") {
        i++;
        return;
      }
      if (text[i] === undefined) fail("end");
      if (text[i] !== ",") fail("comma");
      comma = i;
      i++;
    }
  };
  const array = (depth: number) => {
    i++;
    space();
    if (text[i] === "]") {
      i++;
      return;
    }
    let comma = i;
    for (;;) {
      space();
      if (text[i] === "]") fail("trailing-comma", comma);
      value(depth + 1);
      space();
      if (text[i] === "]") {
        i++;
        return;
      }
      if (text[i] === undefined) fail("end");
      if (text[i] !== ",") fail("comma");
      comma = i;
      i++;
    }
  };
  try {
    space();
    if (i === text.length) fail("empty");
    value(0);
    space();
    if (i < text.length) fail("after");
    return undefined;
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    const before = text.slice(0, error.offset);
    const lines = before.split("\n");
    return {
      problem: error.problem,
      offset: error.offset,
      line: lines.length,
      column: (lines.at(-1)?.length ?? 0) + 1,
      found: text[error.offset],
    };
  }
}

export interface JsonStats {
  /** The kind of the top value: object, array, string, number, boolean or null. */
  root: string;
  keys: number;
  depth: number;
}

function stats(value: unknown): JsonStats {
  let keys = 0;
  let depth = 0;
  const walk = (node: unknown, level: number) => {
    depth = Math.max(depth, level);
    if (Array.isArray(node)) for (const item of node) walk(item, level + 1);
    else if (node && typeof node === "object")
      for (const [, item] of Object.entries(node)) {
        keys++;
        walk(item, level + 1);
      }
  };
  walk(value, 0);
  const root =
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  return { root, keys, depth };
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
    );
  return value;
}

export interface JsonOptions {
  mode: "format" | "minify";
  indent: "2" | "4" | "tab";
  sortKeys: boolean;
}

export type JsonResult =
  | { ok: true; text: string; stats: JsonStats }
  | { ok: false; error: JsonError };

/** Check `input`, and lay it out as the options say when it is JSON. */
export function formatJson(input: string, options: JsonOptions): JsonResult {
  const error = findJsonError(input);
  if (error) return { ok: false, error };
  const parsed: unknown = JSON.parse(input);
  const value = options.sortKeys ? sorted(parsed) : parsed;
  const indent =
    options.mode === "minify"
      ? undefined
      : options.indent === "tab"
        ? "\t"
        : Number(options.indent);
  return {
    ok: true,
    text: JSON.stringify(value, null, indent),
    stats: stats(parsed),
  };
}
