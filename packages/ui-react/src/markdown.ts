// A small Markdown parser for model output. It produces a tree, never markup,
// so nothing the model writes can become an element or an attribute that the
// renderer did not choose. Raw HTML stays text.

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong" | "em" | "del"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "image"; src: string; alt: string }
  | { type: "break" };

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "quote"; children: Block[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** Nesting that a model has no honest use for, and that would let a hostile text exhaust the stack. */
const MAX_DEPTH = 8;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));

/** Parse a whole text. A code fence that is still open, as in a streaming reply, ends at the end. */
export function parseMarkdown(source: string): Block[] {
  return blocks(source.replace(/\r\n?/g, "\n").split("\n"), 0);
}

function blocks(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  const startsBlock = (line: string) =>
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    ITEM.test(line);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const [, marker, lang] = fence;
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (
          close &&
          close[1][0] === marker[0] &&
          close[1].length >= marker.length
        )
          break;
        body.push(lines[i++]);
      }
      i++;
      out.push({ type: "code", lang, text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({
        type: "heading",
        level: heading[1].length,
        children: inline(heading[2]),
      });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]))
        body.push(lines[i++].replace(QUOTE, ""));
      out.push(
        depth < MAX_DEPTH
          ? { type: "quote", children: blocks(body, depth + 1) }
          : { type: "paragraph", children: inline(body.join("\n")) },
      );
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const items: Block[][] = [];
      const start = ordered ? Number.parseInt(item[2], 10) : 1;
      while (i < lines.length) {
        const head = ITEM.exec(lines[i]);
        if (!head || /\d/.test(head[2]) !== ordered) break;
        // What belongs to the item is indented past its marker.
        const indent = head[0].length;
        const body = [lines[i++].slice(indent)];
        while (i < lines.length) {
          const next = lines[i];
          if (!next.trim()) {
            // A blank line stays in the item only if indented text follows it.
            const after = lines[i + 1];
            if (after?.trim() && /^\s/.test(after) && !ITEM.test(after)) {
              body.push("");
              i++;
              continue;
            }
            if (after && ITEM.test(after) && /^\s{2,}/.test(after)) {
              body.push("");
              i++;
              continue;
            }
            break;
          }
          const leading = next.length - next.trimStart().length;
          if (leading >= Math.min(indent, 2) && leading > head[1].length)
            body.push(next.slice(Math.min(indent, leading)));
          else if (startsBlock(next)) break;
          else body.push(next.trimStart());
          i++;
        }
        items.push(
          depth < MAX_DEPTH
            ? blocks(body, depth + 1)
            : [{ type: "paragraph", children: inline(body.join("\n")) }],
        );
        while (i < lines.length && !lines[i].trim()) {
          // Blank lines between items do not end the list.
          const after = lines.slice(i).find((l) => l.trim());
          if (!after || !ITEM.test(after)) break;
          i++;
        }
      }
      out.push({ type: "list", ordered, start, items });
      continue;
    }
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_RULE.test(lines[i + 1]) &&
      lines[i + 1].includes("-")
    ) {
      const head = cells(line).map(inline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const row = cells(lines[i++]).map(inline);
        // Every row has as many cells as the header, whatever the model wrote.
        rows.push(head.map((_, column) => row[column] ?? []));
      }
      out.push({ type: "table", head, rows });
      continue;
    }
    const body = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i]))
      body.push(lines[i++]);
    out.push({ type: "paragraph", children: inline(body.join("\n")) });
  }
  return out;
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;

/** Find `[label](destination)` starting at the `[` at `at`. */
function link(source: string, at: number) {
  let depth = 0;
  let close = -1;
  for (let i = at; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\") i++;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0 || source[close + 1] !== "(") return undefined;
  let parens = 1;
  let end = -1;
  for (let i = close + 2; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\") i++;
    else if (ch === "\n") break;
    else if (ch === "(") parens++;
    else if (ch === ")" && --parens === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) return undefined;
  // The destination, without an optional title and without angle brackets.
  const destination = source
    .slice(close + 2, end)
    .trim()
    .replace(/\s+(?:"[^"]*"|'[^']*')$/, "")
    .replace(/^<(.*)>$/, "$1")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return { label: source.slice(at + 1, close), destination, end: end + 1 };
}

export function inline(source: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ type: "text", text });
    text = "";
  };
  const nested = (inner: string): Inline[] =>
    depth < MAX_DEPTH
      ? inline(inner, depth + 1)
      : [{ type: "text", text: inner }];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\\" && next !== undefined && PUNCTUATION.test(next)) {
      text += next;
      i += 2;
      continue;
    }
    if (ch === "\n") {
      flush();
      out.push({ type: "break" });
      i++;
      continue;
    }
    if (ch === "`") {
      const run = /^`+/.exec(source.slice(i))?.[0] ?? "`";
      const close = source.indexOf(run, i + run.length);
      // The closing run has to be exactly as long as the opening one.
      if (close > 0 && source[close + run.length] !== "`") {
        flush();
        out.push({
          type: "code",
          text: source
            .slice(i + run.length, close)
            .replace(/\n/g, " ")
            .replace(/^ (.*) $/, "$1"),
        });
        i = close + run.length;
        continue;
      }
      text += run;
      i += run.length;
      continue;
    }
    if (ch === "!" && next === "[") {
      const found = link(source, i + 1);
      if (found) {
        flush();
        out.push({ type: "image", src: found.destination, alt: found.label });
        i = found.end;
        continue;
      }
    }
    if (ch === "[") {
      const found = link(source, i);
      if (found) {
        flush();
        out.push({
          type: "link",
          href: found.destination,
          children: nested(found.label),
        });
        i = found.end;
        continue;
      }
    }
    if (
      (ch === "<" && /^<https?:\/\//.test(source.slice(i, i + 9))) ||
      (ch === "h" &&
        /^https?:\/\//.test(source.slice(i, i + 8)) &&
        (i === 0 || /[\s(（：:，,]/.test(source[i - 1])))
    ) {
      const bare = ch === "h";
      const match = (
        bare ? /^https?:\/\/[^\s<>]+/ : /^<(https?:\/\/[^\s<>]+)>/
      ).exec(source.slice(i));
      if (match) {
        // Punctuation that ends a sentence is not part of a bare address.
        const href = bare
          ? match[0].replace(/[.,;:!?'"。，；：！？）)\]]+$/, "")
          : match[1];
        flush();
        out.push({
          type: "link",
          href,
          children: [{ type: "text", text: href }],
        });
        i += bare ? href.length : match[0].length;
        continue;
      }
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const run = (/^(\*+|_+|~+)/.exec(source.slice(i))?.[0] ?? ch).length;
      // An underscore inside a word is part of the word, as in snake_case.
      const intraword =
        ch === "_" && i > 0 && /[\p{L}\p{N}]/u.test(source[i - 1]);
      const sizes = ch === "~" ? [2] : run >= 2 ? [2, 1] : [1];
      let matched = false;
      if (
        !intraword &&
        source[i + run] !== undefined &&
        !/\s/.test(source[i + run])
      )
        for (const size of sizes) {
          if (run < size) continue;
          const mark = ch.repeat(size);
          let close = source.indexOf(mark, i + size + 1);
          // The closing mark follows text, and is not the start of a longer run.
          while (
            close > 0 &&
            (/\s/.test(source[close - 1]) ||
              (size === 1 &&
                (source[close + 1] === ch || source[close - 1] === ch)) ||
              (ch === "_" && /[\p{L}\p{N}]/u.test(source[close + size] ?? "")))
          )
            close = source.indexOf(mark, close + 1);
          if (close < 0) continue;
          const inner = source.slice(i + size, close);
          if (!inner.trim() || inner.includes("\n\n")) continue;
          flush();
          out.push({
            type: size === 2 ? (ch === "~" ? "del" : "strong") : "em",
            children: nested(inner),
          });
          i = close + size;
          matched = true;
          break;
        }
      if (matched) continue;
      text += ch.repeat(run);
      i += run;
      continue;
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/**
 * The address a link may point to, or undefined when it may not be followed.
 * Only absolute `http`, `https` and `mailto` addresses pass. That keeps out
 * `javascript:` and `data:` links, and relative ones, which would resolve
 * against the application's own pages.
 */
export function safeLink(href: string): string | undefined {
  try {
    const url = new URL(href.trim());
    return ["http:", "https:", "mailto:"].includes(url.protocol)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an image may be loaded. Loading a remote image tells its server
 * whatever the address contains, so the origin has to be one the application
 * allowed. An inline raster image contacts nobody and always passes.
 */
export function imageSource(
  src: string,
  allowedOrigins: readonly string[],
):
  | { src: string }
  | {
      /** The host that was refused, or "" for an address that is no web address. */ blocked: string;
      href?: string;
    } {
  const trimmed = src.trim();
  if (
    /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(trimmed)
  )
    return { src: trimmed };
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return { blocked: "" };
    return allowedOrigins.includes(url.origin)
      ? { src: url.href }
      : { blocked: url.host, href: url.href };
  } catch {
    return { blocked: "" };
  }
}
