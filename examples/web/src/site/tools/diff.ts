/** A line diff of two texts, from their longest common subsequence. */

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  /** Line numbers in the original and in the changed text. */
  before?: number;
  after?: number;
}

export interface DiffOptions {
  ignoreWhitespace: boolean;
  ignoreCase: boolean;
}

export type DiffResult =
  | { ok: true; lines: DiffLine[]; added: number; removed: number }
  | { ok: false; problem: "too-long" };

/** Lines per side. The table it needs grows with the product of both. */
export const MAX_LINES = 2_000;

const split = (text: string) => (text === "" ? [] : text.split(/\r?\n/));

export function diffLines(
  original: string,
  changed: string,
  { ignoreWhitespace, ignoreCase }: DiffOptions,
): DiffResult {
  const a = split(original);
  const b = split(changed);
  if (a.length > MAX_LINES || b.length > MAX_LINES)
    return { ok: false, problem: "too-long" };
  const key = (line: string) => {
    let value = ignoreWhitespace ? line.trim().replace(/\s+/g, " ") : line;
    if (ignoreCase) value = value.toLowerCase();
    return value;
  };
  const ka = a.map(key);
  const kb = b.map(key);
  // lengths[i][j]: the longest common subsequence of a[i..] and b[j..].
  const width = kb.length + 1;
  const lengths = new Uint16Array((ka.length + 1) * width);
  for (let i = ka.length - 1; i >= 0; i--)
    for (let j = kb.length - 1; j >= 0; j--)
      lengths[i * width + j] =
        ka[i] === kb[j]
          ? lengths[(i + 1) * width + j + 1] + 1
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < ka.length || j < kb.length) {
    if (i < ka.length && j < kb.length && ka[i] === kb[j]) {
      lines.push({ kind: "same", text: b[j], before: i + 1, after: j + 1 });
      i++;
      j++;
    } else if (
      i < ka.length &&
      (j === kb.length ||
        lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])
    ) {
      // What was taken away comes before what replaced it, as in other diffs.
      lines.push({ kind: "removed", text: a[i], before: i + 1 });
      i++;
    } else {
      lines.push({ kind: "added", text: b[j], after: j + 1 });
      j++;
    }
  }
  return {
    ok: true,
    lines,
    added: lines.filter((line) => line.kind === "added").length,
    removed: lines.filter((line) => line.kind === "removed").length,
  };
}

/** The diff as text, one line each, marked as a unified diff marks them. */
export const unified = (lines: DiffLine[]) =>
  lines
    .map(
      (line) =>
        `${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "} ${line.text}`,
    )
    .join("\n");
