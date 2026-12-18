import { fill, type Lang, type Text } from "../text";
import { contrast, formats, parseColor, type Rgb, shades } from "./color";
import { type DiffLine, diffLines, MAX_LINES, unified } from "./diff";
import { type Direction, type Encoding, encode } from "./encode";
import { formatJson, type JsonOptions, type JsonProblem } from "./json";
import { MAX_MATCHES, type RegexMatch, testRegex } from "./regex";
import { convertTimestamp, ZONES, type Zone } from "./timestamp";

// Every tool of the site, as data: what it asks for, what it offers, and how
// it turns its input into output. The pages draw it, and the assistant's
// tools read and change it, so both see the same thing.

export const TOOL_IDS = [
  "json",
  "encode",
  "regex",
  "markdown",
  "diff",
  "timestamp",
  "color",
] as const;
export type ToolId = (typeof TOOL_IDS)[number];
export const isToolId = (value: unknown): value is ToolId =>
  typeof value === "string" && (TOOL_IDS as readonly string[]).includes(value);

export interface Field {
  id: string;
  label: Text;
  /** One line, or a text area. */
  kind: "line" | "text";
  placeholder?: Text;
}

export type OptionValue = string | boolean;
export type Option =
  | {
      id: string;
      label: Text;
      kind: "choice";
      choices: { value: string; label: Text }[];
      default: string;
    }
  | { id: string; label: Text; kind: "toggle"; default: boolean }
  | {
      /** Regular expression flags: a string of letters, drawn as toggles. */
      id: string;
      label: Text;
      kind: "flags";
      flags: { flag: string; label: Text }[];
      default: string;
    };

export interface ToolState {
  fields: Record<string, string>;
  options: Record<string, OptionValue>;
}

export type OutputView =
  | { kind: "text"; text: string }
  | { kind: "error"; message: string }
  | { kind: "regex"; source: string; matches: RegexMatch[] }
  | { kind: "markdown"; source: string }
  | { kind: "diff"; lines: DiffLine[] }
  | { kind: "rows"; rows: { label: string; value: string }[] }
  | {
      kind: "color";
      color: Rgb;
      rows: { label: string; value: string }[];
      shades: { l: number; hex: string; text: string }[];
    };

export interface Output {
  ok: boolean;
  /** One line about the result, for the status line and the assistant. */
  summary: string;
  /** The result as text: what "copy" copies and what the assistant reads. */
  text: string;
  view: OutputView;
  /** Where the input stops being valid, when the tool can tell. */
  at?: { field: string; line: number; column: number };
}

export interface Tool {
  id: ToolId;
  name: Text;
  summary: Text;
  fields: Field[];
  options: Option[];
  /** What a first visit shows. */
  initial: Record<string, string>;
  /** What "use a sample" puts in. */
  sample: Record<string, string>;
  /** Questions for the assistant, shown as buttons under the tool. */
  prompts: Text[];
  run(state: ToolState, lang: Lang): Output;
}

const t = (lang: Lang, text: Text, values?: Record<string, string | number>) =>
  values ? fill(text[lang], values) : text[lang];
const error = (message: string): Output => ({
  ok: false,
  summary: message,
  text: message,
  view: { kind: "error", message },
});

const JSON_PROBLEMS: Record<JsonProblem, Text> = {
  empty: { "zh-CN": "输入是空的。", en: "The input is empty." },
  end: {
    "zh-CN": "内容提前结束了，可能少了右括号、右方括号或引号。",
    en: "The text ends too early: a closing brace, bracket or quote may be missing.",
  },
  unexpected: {
    "zh-CN": "这里不应该出现「{found}」。",
    en: "“{found}” is not expected here.",
  },
  "single-quote": {
    "zh-CN": "字符串要用双引号，不能用单引号。",
    en: "Strings take double quotes, not single quotes.",
  },
  key: {
    "zh-CN": "属性名需要用双引号括起来。",
    en: "A property name needs double quotes.",
  },
  colon: {
    "zh-CN": "属性名后面少了冒号。",
    en: "A colon is missing after the property name.",
  },
  comma: {
    "zh-CN": "少了逗号，或者括号没有配对。",
    en: "A comma is missing, or a bracket is not closed.",
  },
  "trailing-comma": {
    "zh-CN": "最后一项后面多了一个逗号。",
    en: "There is a comma after the last item.",
  },
  string: {
    "zh-CN": "字符串没有结束，少了右引号。",
    en: "A string is not closed: the closing quote is missing.",
  },
  escape: {
    "zh-CN": "无效的转义序列。",
    en: "The escape sequence is not valid.",
  },
  control: {
    "zh-CN": "字符串里不能直接换行或用制表符，要写成 \\n 或 \\t。",
    en: "A string cannot hold a raw line break or tab. Write \\n or \\t.",
  },
  number: { "zh-CN": "数字的写法无效。", en: "The number is not valid." },
  after: {
    "zh-CN": "JSON 已经结束，后面还有多余的内容。",
    en: "The JSON has ended, and more text follows.",
  },
  depth: { "zh-CN": "嵌套太深了。", en: "It is nested too deeply." },
};

const ROOTS: Record<string, Text> = {
  object: { "zh-CN": "对象", en: "object" },
  array: { "zh-CN": "数组", en: "array" },
  string: { "zh-CN": "字符串", en: "string" },
  number: { "zh-CN": "数字", en: "number" },
  boolean: { "zh-CN": "布尔值", en: "boolean" },
  null: { "zh-CN": "null", en: "null" },
};

const json: Tool = {
  id: "json",
  name: { "zh-CN": "JSON 格式化与校验", en: "JSON formatter" },
  summary: {
    "zh-CN": "检查 JSON 是否有效，指出出错的行和列，按需缩进或压缩。",
    en: "Check that JSON is valid, find the line and column of a mistake, indent or minify it.",
  },
  fields: [
    {
      id: "input",
      label: { "zh-CN": "JSON", en: "JSON" },
      kind: "text",
      placeholder: { "zh-CN": "粘贴 JSON", en: "Paste JSON" },
    },
  ],
  options: [
    {
      id: "mode",
      label: { "zh-CN": "输出", en: "Output" },
      kind: "choice",
      choices: [
        { value: "format", label: { "zh-CN": "格式化", en: "Formatted" } },
        { value: "minify", label: { "zh-CN": "压缩", en: "Minified" } },
      ],
      default: "format",
    },
    {
      id: "indent",
      label: { "zh-CN": "缩进", en: "Indent" },
      kind: "choice",
      choices: [
        { value: "2", label: { "zh-CN": "2 个空格", en: "2 spaces" } },
        { value: "4", label: { "zh-CN": "4 个空格", en: "4 spaces" } },
        { value: "tab", label: { "zh-CN": "制表符", en: "Tab" } },
      ],
      default: "2",
    },
    {
      id: "sortKeys",
      label: { "zh-CN": "按键名排序", en: "Sort keys" },
      kind: "toggle",
      default: false,
    },
  ],
  initial: {
    input:
      '{"name":"Pi Toolbox","version":1,"offline":true,"tools":["json","encode","regex"]}',
  },
  sample: {
    input: `{
  "order": 1024,
  "customer": { "name": "Ada", "email": "ada@example.com" },
  "items": [
    { "sku": "PEN-01", "qty": 2, "price": 3.5 },
    { "sku": "NOTE-12", "qty": 1, "price": 12 }
  ],
  "paid": true
}`,
  },
  prompts: [
    { "zh-CN": "这段 JSON 哪里有错？", en: "What is wrong with this JSON?" },
    { "zh-CN": "格式化成 4 个空格缩进", en: "Format it with 4 spaces" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields, options }, lang) {
    const result = formatJson(
      fields.input ?? "",
      options as unknown as JsonOptions,
    );
    if (!result.ok) {
      const { problem, line, column, found } = result.error;
      const reason = t(lang, JSON_PROBLEMS[problem], { found: found ?? "" });
      const message =
        problem === "empty"
          ? reason
          : t(
              lang,
              {
                "zh-CN": "第 {line} 行第 {column} 列：{reason}",
                en: "Line {line}, column {column}: {reason}",
              },
              { line, column, reason },
            );
      return { ...error(message), at: { field: "input", line, column } };
    }
    const { root, keys, depth } = result.stats;
    return {
      ok: true,
      summary: t(
        lang,
        {
          "zh-CN": "有效的 JSON · {root} · {keys} 个键 · {depth} 层",
          en: "Valid JSON · {root} · {keys} keys · {depth} levels",
        },
        { root: t(lang, ROOTS[root] ?? ROOTS.null), keys, depth },
      ),
      text: result.text,
      view: { kind: "text", text: result.text },
    };
  },
};

const ENCODE_PROBLEMS = {
  base64: { "zh-CN": "这不是有效的 Base64。", en: "This is not valid Base64." },
  utf8: {
    "zh-CN": "解码出的字节不是 UTF-8 文本。",
    en: "The decoded bytes are not UTF-8 text.",
  },
  percent: {
    "zh-CN": "百分号编码无效：% 后面要跟两位十六进制数。",
    en: "The percent-encoding is not valid: % takes two hex digits.",
  },
};

const encoder: Tool = {
  id: "encode",
  name: { "zh-CN": "Base64 与 URL 编码", en: "Base64 and URL encoding" },
  summary: {
    "zh-CN": "按 UTF-8 编码或解码 Base64、Base64URL 和 URL 百分号编码。",
    en: "Encode or decode Base64, Base64URL and URL percent-encoding, as UTF-8.",
  },
  fields: [
    {
      id: "input",
      label: { "zh-CN": "文本", en: "Text" },
      kind: "text",
      placeholder: {
        "zh-CN": "输入要编码或解码的内容",
        en: "Type what to encode or decode",
      },
    },
  ],
  options: [
    {
      id: "encoding",
      label: { "zh-CN": "格式", en: "Format" },
      kind: "choice",
      choices: [
        { value: "base64", label: { "zh-CN": "Base64", en: "Base64" } },
        {
          value: "base64url",
          label: { "zh-CN": "Base64URL", en: "Base64URL" },
        },
        { value: "url", label: { "zh-CN": "URL 编码", en: "URL encoding" } },
      ],
      default: "base64",
    },
    {
      id: "direction",
      label: { "zh-CN": "方向", en: "Direction" },
      kind: "choice",
      choices: [
        { value: "encode", label: { "zh-CN": "编码", en: "Encode" } },
        { value: "decode", label: { "zh-CN": "解码", en: "Decode" } },
      ],
      default: "encode",
    },
  ],
  initial: { input: "你好，Pi 工具箱！" },
  sample: { input: "UGkg5bel5YW3566x77ya5Zyo5rWP6KeI5Zmo6YeM6L+Q6KGM44CC" },
  prompts: [
    { "zh-CN": "解码这段 Base64", en: "Decode this Base64" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields, options }, lang) {
    const result = encode(
      fields.input ?? "",
      options.encoding as Encoding,
      options.direction as Direction,
    );
    if (!result.ok) return error(t(lang, ENCODE_PROBLEMS[result.problem]));
    return {
      ok: true,
      summary: t(
        lang,
        options.direction === "encode"
          ? {
              "zh-CN": "{bytes} 字节 → {length} 个字符",
              en: "{bytes} bytes → {length} characters",
            }
          : { "zh-CN": "解码得到 {bytes} 字节", en: "Decoded {bytes} bytes" },
        { bytes: result.bytes, length: result.text.length },
      ),
      text: result.text,
      view: { kind: "text", text: result.text },
    };
  },
};

const regex: Tool = {
  id: "regex",
  name: { "zh-CN": "正则表达式测试", en: "Regex tester" },
  summary: {
    "zh-CN": "用 JavaScript 正则表达式匹配文本，标出每处匹配和分组。",
    en: "Match a JavaScript regular expression against text, with every match and group marked.",
  },
  fields: [
    {
      id: "pattern",
      label: { "zh-CN": "正则表达式", en: "Pattern" },
      kind: "line",
      placeholder: { "zh-CN": "例如 \\d+", en: "For example \\d+" },
    },
    {
      id: "text",
      label: { "zh-CN": "测试文本", en: "Test text" },
      kind: "text",
    },
  ],
  options: [
    {
      id: "flags",
      label: { "zh-CN": "标志", en: "Flags" },
      kind: "flags",
      flags: [
        { flag: "g", label: { "zh-CN": "全部匹配 g", en: "Global g" } },
        { flag: "i", label: { "zh-CN": "忽略大小写 i", en: "Ignore case i" } },
        { flag: "m", label: { "zh-CN": "多行 m", en: "Multiline m" } },
        { flag: "s", label: { "zh-CN": "点号匹配换行 s", en: "Dot all s" } },
        { flag: "u", label: { "zh-CN": "Unicode u", en: "Unicode u" } },
      ],
      default: "g",
    },
  ],
  initial: {
    pattern: "(\\w+)@(\\w+)\\.com",
    text: "联系 ada@example.com，或者抄送 grace@example.com。",
  },
  sample: {
    pattern: "(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})",
    text: "发布：2026-12-10\n更新：2026-12-16\n计划：2027-01-05",
  },
  prompts: [
    { "zh-CN": "解释一下这个正则", en: "Explain this pattern" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields, options }, lang) {
    const text = fields.text ?? "";
    const result = testRegex(fields.pattern ?? "", String(options.flags), text);
    if (!result.ok)
      return error(
        t(
          lang,
          {
            "zh-CN": "正则表达式无效：{message}",
            en: "Invalid pattern: {message}",
          },
          {
            message: result.message,
          },
        ),
      );
    const { matches } = result;
    const listed = matches
      .map(
        (match, n) =>
          `${n + 1}. @${match.index} "${match.text}"${match.groups
            .map(
              (group) =>
                ` ${group.name}=${group.text === undefined ? "∅" : `"${group.text}"`}`,
            )
            .join("")}`,
      )
      .join("\n");
    return {
      ok: true,
      summary: matches.length
        ? t(
            lang,
            result.truncated
              ? { "zh-CN": "前 {count} 处匹配", en: "First {count} matches" }
              : { "zh-CN": "{count} 处匹配", en: "{count} matches" },
            { count: Math.min(matches.length, MAX_MATCHES) },
          )
        : t(lang, { "zh-CN": "没有匹配", en: "No match" }),
      text: listed,
      view: { kind: "regex", source: text, matches },
    };
  },
};

const markdown: Tool = {
  id: "markdown",
  name: { "zh-CN": "Markdown 预览", en: "Markdown preview" },
  summary: {
    "zh-CN":
      "边写边预览 Markdown。链接只接受 http 和 https，外部图片不会加载。",
    en: "Preview Markdown as you write. Links must be http or https, and outside images do not load.",
  },
  fields: [
    {
      id: "source",
      label: { "zh-CN": "Markdown", en: "Markdown" },
      kind: "text",
    },
  ],
  options: [],
  initial: {
    source: `# 发布说明

这一版带来了 **离线演示模型** 和新的确认框。

- 工具在浏览器里运行
- 助手修改页面前会先问你

\`\`\`js
const answer = await chat.send("你好");
\`\`\``,
  },
  sample: {
    source: `## 周报

1. 完成 *JSON 工具* 的错误定位
2. 编写 \`regex\` 的测试

> 下周：时间戳工具支持更多时区。

详情见 [项目主页](https://example.com/)。`,
  },
  prompts: [
    { "zh-CN": "这篇文档有哪些标题？", en: "Which headings does it have?" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields }, lang) {
    const source = fields.source ?? "";
    const headings = source
      .split("\n")
      .filter((line) => /^#{1,6}\s/.test(line))
      .map((line) => line.replace(/^#+\s*/, ""));
    return {
      ok: true,
      summary: t(
        lang,
        {
          "zh-CN": "{chars} 个字符 · {count} 个标题",
          en: "{chars} characters · {count} headings",
        },
        { chars: source.length, count: headings.length },
      ),
      text: headings.map((heading) => `- ${heading}`).join("\n"),
      view: { kind: "markdown", source },
    };
  },
};

const diff: Tool = {
  id: "diff",
  name: { "zh-CN": "文本对比", en: "Text diff" },
  summary: {
    "zh-CN": "逐行比较两段文本，标出新增和删除的行。",
    en: "Compare two texts line by line, with added and removed lines marked.",
  },
  fields: [
    {
      id: "original",
      label: { "zh-CN": "原文", en: "Original" },
      kind: "text",
    },
    {
      id: "changed",
      label: { "zh-CN": "修改后", en: "Changed" },
      kind: "text",
    },
  ],
  options: [
    {
      id: "ignoreWhitespace",
      label: { "zh-CN": "忽略空白", en: "Ignore whitespace" },
      kind: "toggle",
      default: false,
    },
    {
      id: "ignoreCase",
      label: { "zh-CN": "忽略大小写", en: "Ignore case" },
      kind: "toggle",
      default: false,
    },
  ],
  initial: {
    original: "苹果 3 个\n香蕉 2 根\n牛奶 1 瓶",
    changed: "苹果 3 个\n香蕉 6 根\n牛奶 1 瓶\n面包 1 个",
  },
  sample: {
    original: "server:\n  port: 8080\n  host: localhost\nlog: info",
    changed:
      "server:\n  port: 9090\n  host: localhost\n  tls: true\nlog: debug",
  },
  prompts: [
    { "zh-CN": "改了哪些行？", en: "Which lines changed?" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields, options }, lang) {
    const result = diffLines(fields.original ?? "", fields.changed ?? "", {
      ignoreWhitespace: options.ignoreWhitespace === true,
      ignoreCase: options.ignoreCase === true,
    });
    if (!result.ok)
      return error(
        t(
          lang,
          {
            "zh-CN": "每边最多 {max} 行。",
            en: "Up to {max} lines on each side.",
          },
          {
            max: MAX_LINES,
          },
        ),
      );
    return {
      ok: true,
      summary:
        result.added || result.removed
          ? t(
              lang,
              {
                "zh-CN": "新增 {added} 行，删除 {removed} 行",
                en: "{added} added, {removed} removed",
              },
              { added: result.added, removed: result.removed },
            )
          : t(lang, { "zh-CN": "两边相同", en: "No difference" }),
      text: unified(result.lines),
      view: { kind: "diff", lines: result.lines },
    };
  },
};

const ZONE_LABELS: Record<Zone, Text> = {
  local: { "zh-CN": "本机时区", en: "This device" },
  UTC: { "zh-CN": "UTC", en: "UTC" },
  "Asia/Shanghai": { "zh-CN": "上海", en: "Shanghai" },
  "Asia/Tokyo": { "zh-CN": "东京", en: "Tokyo" },
  "Europe/London": { "zh-CN": "伦敦", en: "London" },
  "America/New_York": { "zh-CN": "纽约", en: "New York" },
  "America/Los_Angeles": { "zh-CN": "洛杉矶", en: "Los Angeles" },
};

const timestamp: Tool = {
  id: "timestamp",
  name: { "zh-CN": "时间戳转换", en: "Timestamp converter" },
  summary: {
    "zh-CN": "在 Unix 时间戳（秒或毫秒）和日期之间转换，可选时区。",
    en: "Convert between Unix timestamps, in seconds or milliseconds, and dates, in a time zone you pick.",
  },
  fields: [
    {
      id: "value",
      label: { "zh-CN": "时间戳或日期", en: "Timestamp or date" },
      kind: "line",
      placeholder: {
        "zh-CN": "例如 1700000000 或 2026-12-16T08:00:00Z",
        en: "For example 1700000000 or 2026-12-16T08:00:00Z",
      },
    },
  ],
  options: [
    {
      id: "zone",
      label: { "zh-CN": "时区", en: "Time zone" },
      kind: "choice",
      choices: ZONES.map((zone) => ({ value: zone, label: ZONE_LABELS[zone] })),
      default: "local",
    },
  ],
  initial: { value: "1700000000" },
  sample: { value: "2026-12-16T08:30:00+08:00" },
  prompts: [
    { "zh-CN": "这个时间戳是哪一天？", en: "Which day is this timestamp?" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields, options }, lang) {
    const result = convertTimestamp(
      fields.value ?? "",
      options.zone as Zone,
      lang,
    );
    if (!result.ok)
      return error(
        t(
          lang,
          result.problem === "empty"
            ? {
                "zh-CN": "输入一个时间戳或日期。",
                en: "Type a timestamp or a date.",
              }
            : {
                "zh-CN": "看不懂这个时间。可以写秒、毫秒或 ISO 8601 日期。",
                en: "This is not a time. Write seconds, milliseconds or an ISO 8601 date.",
              },
        ),
      );
    const read = {
      seconds: { "zh-CN": "按秒读取", en: "Read as seconds" },
      milliseconds: { "zh-CN": "按毫秒读取", en: "Read as milliseconds" },
      date: { "zh-CN": "按日期读取", en: "Read as a date" },
    }[result.read];
    const rows = [
      {
        label: t(lang, { "zh-CN": "Unix 秒", en: "Unix seconds" }),
        value: result.seconds,
      },
      {
        label: t(lang, { "zh-CN": "Unix 毫秒", en: "Unix milliseconds" }),
        value: result.milliseconds,
      },
      { label: "ISO 8601 (UTC)", value: result.iso },
      { label: result.zone, value: result.zoned },
    ];
    return {
      ok: true,
      summary: `${t(lang, read)} · ${result.iso}`,
      text: rows.map((row) => `${row.label}: ${row.value}`).join("\n"),
      view: { kind: "rows", rows },
    };
  },
};

const color: Tool = {
  id: "color",
  name: { "zh-CN": "颜色转换", en: "Color converter" },
  summary: {
    "zh-CN": "在 HEX、RGB 和 HSL 之间转换，并计算与白色、黑色的对比度。",
    en: "Convert between HEX, RGB and HSL, with the contrast against white and black.",
  },
  fields: [
    {
      id: "color",
      label: { "zh-CN": "颜色", en: "Color" },
      kind: "line",
      placeholder: {
        "zh-CN": "例如 #1971c2 或 rgb(25 113 194)",
        en: "For example #1971c2 or rgb(25 113 194)",
      },
    },
  ],
  options: [],
  initial: { color: "#1971c2" },
  sample: { color: "hsl(268 48% 47%)" },
  prompts: [
    { "zh-CN": "这个颜色的对比度够吗？", en: "Is the contrast good enough?" },
    { "zh-CN": "填入示例", en: "Use a sample" },
  ],
  run({ fields }, lang) {
    const parsed = parseColor(fields.color ?? "");
    if (!parsed)
      return error(
        t(lang, {
          "zh-CN": "看不懂这个颜色。可以写 #rrggbb、rgb() 或 hsl()。",
          en: "This is not a colour. Write #rrggbb, rgb() or hsl().",
        }),
      );
    const all = formats(parsed);
    const verdict = (ratio: number) =>
      ratio >= 7
        ? "AAA"
        : ratio >= 4.5
          ? "AA"
          : ratio >= 3
            ? t(lang, { "zh-CN": "仅大字号 AA", en: "AA large text only" })
            : t(lang, { "zh-CN": "不达标", en: "Fails" });
    const white = contrast(parsed, { r: 255, g: 255, b: 255, a: 1 });
    const black = contrast(parsed, { r: 0, g: 0, b: 0, a: 1 });
    const rows = [
      { label: "HEX", value: all.hex },
      { label: "RGB", value: all.rgb },
      { label: "HSL", value: all.hsl },
      {
        label: t(lang, {
          "zh-CN": "白色文字对比度",
          en: "Contrast with white",
        }),
        value: `${white}:1 · ${verdict(white)}`,
      },
      {
        label: t(lang, {
          "zh-CN": "黑色文字对比度",
          en: "Contrast with black",
        }),
        value: `${black}:1 · ${verdict(black)}`,
      },
    ];
    return {
      ok: true,
      summary: t(
        lang,
        {
          "zh-CN": "{hex} · 与白色对比度 {white}:1",
          en: "{hex} · {white}:1 against white",
        },
        { hex: all.hex, white },
      ),
      text: rows.map((row) => `${row.label}: ${row.value}`).join("\n"),
      view: { kind: "color", color: parsed, rows, shades: shades(parsed) },
    };
  },
};

export const TOOLS: Record<ToolId, Tool> = {
  json,
  encode: encoder,
  regex,
  markdown,
  diff,
  timestamp,
  color,
};

/** The options a tool starts with. */
export const defaultOptions = (tool: Tool) =>
  Object.fromEntries(tool.options.map((option) => [option.id, option.default]));
