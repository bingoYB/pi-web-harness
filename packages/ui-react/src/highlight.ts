// A small tokenizer for code blocks. It knows comments, strings, numbers and
// a shared list of keywords, which is enough to make code readable without
// shipping a grammar per language.

export type TokenKind = "comment" | "string" | "number" | "keyword";
export interface Token {
  text: string;
  kind?: TokenKind;
}

const KEYWORDS = new Set(
  `abstract and as async await break case catch class const continue def default
  defer delete do elif else enum export extends false final finally fn for from
  func function go if impl implements import in instanceof interface is lambda
  let match mod mut new nil none not null of or package pass private protected
  pub public raise return self static struct super switch this throw true try
  type typeof undefined use var void while with yield`.split(/\s+/),
);
const HASH = new Set([
  "py",
  "python",
  "rb",
  "ruby",
  "sh",
  "bash",
  "zsh",
  "shell",
  "yaml",
  "yml",
  "toml",
  "ini",
  "r",
  "perl",
  "pl",
  "dockerfile",
  "makefile",
  "ps1",
]);
const DASH = new Set(["sql", "lua", "haskell", "hs", "ada"]);
const PLAIN = new Set(["", "text", "txt", "plain", "markdown", "md", "diff"]);
/** Past this size a block is shown as it is. Highlighting it would only cost time. */
const MAX_LENGTH = 40_000;

export function highlight(code: string, language: string): Token[] {
  const lang = language.toLowerCase();
  if (PLAIN.has(lang) || code.length > MAX_LENGTH) return [{ text: code }];
  const line = HASH.has(lang) ? "#" : DASH.has(lang) ? "--" : "//";
  const block = line === "//" || lang === "css" || lang === "sql";
  const pattern = new RegExp(
    [
      block ? "(\\/\\*[\\s\\S]*?(?:\\*\\/|$))" : "((?!))",
      `(${line.replace(/[/#-]/g, "\\$&")}[^\\n]*)`,
      "(\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?|`(?:\\\\.|[^`\\\\])*`?)",
      "(\\b\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b|\\b0[xX][\\da-fA-F_]+\\b)",
      "([A-Za-z_$][\\w$]*)",
    ].join("|"),
    "g",
  );
  const tokens: Token[] = [];
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    const at = match.index;
    const kind: TokenKind | undefined =
      match[1] !== undefined || match[2] !== undefined
        ? "comment"
        : match[3] !== undefined
          ? "string"
          : match[4] !== undefined
            ? "number"
            : KEYWORDS.has(match[0])
              ? "keyword"
              : undefined;
    if (!kind) continue;
    if (at > last) tokens.push({ text: code.slice(last, at) });
    tokens.push({ text: match[0], kind });
    last = at + match[0].length;
  }
  if (last < code.length) tokens.push({ text: code.slice(last) });
  return tokens;
}
