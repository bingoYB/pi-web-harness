import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { fill, type Lang, type Text } from "./text";
import { TOOL_IDS, TOOLS, type ToolId } from "./tools";

// The model the site uses until the user adds a provider: a script, not a
// model. It knows a few phrases, the ones on the buttons under each tool, and
// calls the site's tools the way a model would, so that reading, the
// questions before a change, and a "no" can all be tried without a key.
// Everything it writes comes from the tool results it is given.

type Step = { tool: string; args: Record<string, unknown> } | { text: string };

interface Result {
  name: string;
  ok: boolean;
  text: string;
}

type Intent =
  | { kind: "read" }
  | { kind: "sample" }
  | { kind: "open"; tool: ToolId }
  | { kind: "run"; tool: ToolId; options: Record<string, string> };

const NAMES: [ToolId, RegExp][] = [
  ["json", /json/i],
  ["regex", /正则|regex|regular expression/i],
  ["markdown", /markdown/i],
  ["diff", /对比|差异|diff|compare/i],
  ["timestamp", /时间戳|timestamp/i],
  ["color", /颜色|colou?r/i],
  ["encode", /base64|url|编码|encod/i],
];

/** What the user asked for, by the phrases the script knows. */
function intent(input: string): Intent {
  if (/示例|例子|sample|example/i.test(input)) return { kind: "sample" };
  if (/打开|切换|换到|open|switch|go to/i.test(input)) {
    const found = NAMES.find(([, pattern]) => pattern.test(input));
    if (found) return { kind: "open", tool: found[0] };
  }
  if (/格式化|缩进|美化|format|indent|pretty/i.test(input))
    return {
      kind: "run",
      tool: "json",
      options: { mode: "format", indent: /4|四/.test(input) ? "4" : "2" },
    };
  if (/压缩|minify/i.test(input))
    return { kind: "run", tool: "json", options: { mode: "minify" } };
  if (/解码|decode/i.test(input))
    return { kind: "run", tool: "encode", options: { direction: "decode" } };
  return { kind: "read" };
}

const say = (
  lang: Lang,
  text: Text,
  values: Record<string, string | number> = {},
) => fill(text[lang], values);

const NOTE: Text = {
  "zh-CN":
    "_这是离线演示模型，只会几句固定的话。在设置里添加你自己的模型服务后，可以问任何问题。_",
  en: "_This is the offline demo model, which knows a few phrases only. Add your own model provider in the settings to ask anything._",
};

// biome-ignore lint/suspicious/noExplicitAny: tool results are JSON this site wrote
function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const fence = (text: string, language = "") => {
  const lines = text.split("\n");
  const shown = lines.slice(0, 14).join("\n");
  return `\`\`\`${language}\n${shown}${lines.length > 14 ? "\n…" : ""}\n\`\`\``;
};

/** An answer about a tool, from what `read_tool` returned. */
// biome-ignore lint/suspicious/noExplicitAny: see `parse`
function describe(read: any, lang: Lang) {
  if (!read?.tool)
    return say(lang, {
      "zh-CN":
        "你现在还没有打开工具。可以说“打开 JSON 工具”，或者在左边选一个。",
      en: "No tool is open yet. Say “open the JSON tool”, or pick one on the left.",
    });
  const id = read.tool.id as ToolId;
  const parts = [`**${read.tool.name}**`];
  const fields = (read.fields as { label: string; text: string }[])
    .map((field) =>
      say(
        lang,
        {
          "zh-CN": "{label}（{count} 个字符）",
          en: "{label} ({count} characters)",
        },
        {
          label: field.label,
          count: field.text.length,
        },
      ),
    )
    .join(lang === "en" ? ", " : "、");
  parts.push(
    `- ${say(lang, { "zh-CN": "输入：", en: "Input: " })}${fields}\n- ${say(lang, { "zh-CN": "结果：", en: "Result: " })}${read.output.summary}`,
  );
  const at = read.output.at;
  if (!read.output.ok && at) {
    const text: string =
      read.fields.find((field: { id: string }) => field.id === at.field)
        ?.text ?? "";
    const line = text.split("\n")[at.line - 1] ?? "";
    parts.push(
      say(
        lang,
        {
          "zh-CN": "问题出在第 {line} 行，`^` 指向第 {column} 列：",
          en: "The problem is on line {line}. The `^` points at column {column}:",
        },
        at,
      ),
      fence(`${line}\n${" ".repeat(Math.max(0, at.column - 1))}^`),
    );
  } else if (read.output.ok && read.output.text) {
    parts.push(
      say(lang, { "zh-CN": "输出：", en: "The output:" }),
      fence(read.output.text, id === "json" ? "json" : ""),
    );
  }
  parts.push(say(lang, NOTE));
  return parts.join("\n\n");
}

const refused = (result: Result) =>
  !result.ok && /did not allow|in time/i.test(result.text);

/** What to do next, from what was asked and what the tools answered since. */
function next(asked: Intent, results: Result[], lang: Lang): Step {
  const last = results.at(-1);
  if (last && !last.ok)
    return {
      text: refused(last)
        ? say(lang, {
            "zh-CN": "好的，我没有改动页面。",
            en: "All right, I left the page as it was.",
          })
        : say(
            lang,
            { "zh-CN": "没有成功：{error}", en: "That did not work: {error}" },
            {
              error: last.text,
            },
          ),
    };
  switch (asked.kind) {
    case "read":
      return last
        ? { text: describe(parse(last.text), lang) }
        : { tool: "read_tool", args: {} };
    case "open":
      return last
        ? {
            text: say(
              lang,
              { "zh-CN": "已打开 **{name}**。", en: "**{name}** is open." },
              {
                name: TOOLS[asked.tool].name[lang],
              },
            ),
          }
        : { tool: "open_tool", args: { tool: asked.tool } };
    case "run":
      return last
        ? { text: describe(parse(last.text), lang) }
        : {
            tool: "run_tool",
            args: { tool: asked.tool, options: asked.options },
          };
    case "sample": {
      if (!last) return { tool: "read_tool", args: {} };
      const read = parse(results[0].text);
      const id = read?.tool?.id as ToolId | undefined;
      if (!id || !TOOL_IDS.includes(id)) return { text: describe(read, lang) };
      // One question for each field, since every change of an input is asked about.
      const fields = Object.entries(TOOLS[id].sample);
      const done = results.length - 1;
      if (done < fields.length)
        return {
          tool: "set_input",
          args: { tool: id, field: fields[done][0], text: fields[done][1] },
        };
      return {
        text: `${say(lang, {
          "zh-CN": "示例已经填好，可以在页面上撤销。",
          en: "The sample is in. You can undo it on the page.",
        })}\n\n${describe(parse(last.text), lang)}`,
      };
    }
  }
}

const textOf = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .flatMap((part) =>
            part?.type === "text" ? [part.text as string] : [],
          )
          .join(" ")
      : "";

/** Decide the next message from the conversation so far. */
export function decide(
  messages: readonly {
    role: string;
    content?: unknown;
    toolName?: string;
    isError?: boolean;
  }[],
  lang: Lang,
): Step {
  let at = messages.length - 1;
  while (at >= 0 && messages[at].role !== "user") at--;
  const input = at >= 0 ? textOf(messages[at].content) : "";
  // The host asks for a summary of a long conversation in a message of its own.
  if (input.includes("<conversation>"))
    return {
      text: say(lang, {
        "zh-CN": "演示摘要：用户在工具箱里用助手读取并修改了工具。",
        en: "Demo summary: the user had the assistant read and change the site's tools.",
      }),
    };
  const results: Result[] = messages.slice(at + 1).flatMap((message) =>
    message.role === "toolResult"
      ? [
          {
            name: message.toolName ?? "",
            ok: !message.isError,
            text: textOf(message.content),
          },
        ]
      : [],
  );
  return next(intent(input), results, lang);
}

/** The demo model, in the shape a provider registry takes as its fallback. */
export function createSiteDemoModel(lang: () => Lang) {
  const factory = () =>
    createFauxCore({
      api: "toolbox-demo",
      provider: "local-demo",
      tokensPerSecond: 200,
      tokenSize: { min: 3, max: 6 },
    });
  const model = factory().getModel();
  const streamFn: ReturnType<typeof factory>["streamSimple"] = (
    requested,
    context,
    options,
  ) => {
    const faux = factory();
    const step = decide(context.messages, lang());
    faux.setResponses([
      "tool" in step
        ? fauxAssistantMessage(fauxToolCall(step.tool, step.args as never), {
            stopReason: "toolUse",
          })
        : fauxAssistantMessage(step.text),
    ]);
    return faux.streamSimple(requested, context, options);
  };
  return { model, streamFn };
}
