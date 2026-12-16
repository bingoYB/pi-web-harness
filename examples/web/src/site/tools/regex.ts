/** Matching a regular expression against a text, with limits. */

export interface RegexMatch {
  index: number;
  text: string;
  /** Numbered groups, then named ones. A group that did not take part is undefined. */
  groups: { name: string; text: string | undefined }[];
}

export type RegexResult =
  | { ok: true; matches: RegexMatch[]; truncated: boolean }
  | { ok: false; message: string };

/** The text is searched up to this length, and this many matches are listed. */
export const MAX_TEXT = 50_000;
export const MAX_MATCHES = 500;
const FLAGS = /^[dgimsuvy]*$/;

/**
 * Every match of `pattern` in `text`. Without the `g` or `y` flag a pattern
 * matches once, as `exec` does. The pattern runs on the page's own thread, as
 * in any regex tester, so the text it reads is capped.
 */
export function testRegex(
  pattern: string,
  flags: string,
  text: string,
): RegexResult {
  if (!FLAGS.test(flags) || new Set(flags).size !== flags.length)
    return { ok: false, message: `Invalid flags "${flags}"` };
  let expression: RegExp;
  try {
    expression = new RegExp(pattern, flags);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const subject = text.slice(0, MAX_TEXT);
  const all = expression.global || expression.sticky;
  const matches: RegexMatch[] = [];
  let truncated = text.length > MAX_TEXT;
  expression.lastIndex = 0;
  for (;;) {
    const found = expression.exec(subject);
    if (!found) break;
    if (matches.length === MAX_MATCHES) {
      truncated = true;
      break;
    }
    const named = found.groups ?? {};
    const names = new Set(Object.keys(named));
    matches.push({
      index: found.index,
      text: found[0],
      groups: [
        ...found
          .slice(1)
          .map((text, i) => ({ name: String(i + 1), text }))
          .filter((group) => !names.has(group.name)),
        ...Object.entries(named).map(([name, text]) => ({ name, text })),
      ],
    });
    if (!all) break;
    // An empty match would be found at the same place for ever.
    if (found[0] === "")
      expression.lastIndex +=
        expression.unicode &&
        (subject.codePointAt(expression.lastIndex) ?? 0) > 0xffff
          ? 2
          : 1;
  }
  return { ok: true, matches, truncated };
}

/** The text cut into the stretches between and inside matches, for drawing. */
export function segments(text: string, matches: RegexMatch[]) {
  const parts: { text: string; match?: number }[] = [];
  let at = 0;
  matches.forEach((match, n) => {
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    if (match.text) parts.push({ text: match.text, match: n });
    at = Math.max(at, match.index + match.text.length);
  });
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
