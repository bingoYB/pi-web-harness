import type {
  ApprovalPrompt,
  RuntimeOptions,
  ToolCallInfo,
} from "@pi-web-harness/runtime-host";
import type { ChatOptions } from "@pi-web-harness/ui-react";
import { getLang } from "./i18n";
import { getRoute, navigate } from "./router";
import { getState, setField, setOptions } from "./store";
import { fill, type Lang, type Text } from "./text";
import {
  isToolId,
  type Option,
  type OptionValue,
  TOOL_IDS,
  TOOLS,
  type ToolId,
} from "./tools";

// The tools the site lends the assistant. They run in this page, on the
// state the page shows. Reading runs at once. Everything that changes the
// page asks first, and the host describes the change with `describeCall`, in
// the language on screen.

type HarnessClient = ChatOptions["client"];

/** What one field may hold, and what a tool result quotes of it. */
const MAX_INPUT = 100_000;
const QUOTED = 20_000;

const READ_ONLY = new Set(["read_tool"]);
const CHANGING = new Set(["open_tool", "set_input", "run_tool"]);

export const systemPrompt = `You are the assistant of Pi Toolbox, a website of developer tools that run in the user's browser: ${TOOL_IDS.join(", ")}.
Use read_tool to see the tool the user has open, with its input, options and output, before you answer about it.
set_input, run_tool and open_tool change the page. The user is asked before each runs and may say no; then do not try again in this turn.
Answer in the language the user writes in. Use Markdown, and put JSON, code and long output in fenced code blocks.`;

const quote = (text: string) =>
  text.length > QUOTED
    ? `${text.slice(0, QUOTED)}\n[… ${text.length - QUOTED} more characters]`
    : text;

function allowed(option: Option) {
  if (option.kind === "choice")
    return option.choices.map((choice) => choice.value);
  if (option.kind === "toggle") return [true, false];
  return `any of the letters ${option.flags.map((flag) => flag.flag).join("")}, without repeats`;
}

/** A tool as the assistant reads it. */
export function readTool(id: ToolId, lang: Lang = getLang()) {
  const tool = TOOLS[id];
  const state = getState().tools[id];
  const output = tool.run(state, lang);
  const route = getRoute();
  return {
    tool: { id, name: tool.name[lang], summary: tool.summary[lang] },
    open: route.page === "tool" && route.tool === id,
    fields: tool.fields.map((field) => ({
      id: field.id,
      label: field.label[lang],
      text: quote(state.fields[field.id] ?? ""),
    })),
    options: tool.options.map((option) => ({
      id: option.id,
      label: option.label[lang],
      value: state.options[option.id],
      allowed: allowed(option),
    })),
    output: {
      ok: output.ok,
      summary: output.summary,
      text: quote(output.text),
      ...(output.at ? { at: output.at } : {}),
    },
  };
}

const record = (args: unknown) =>
  typeof args === "object" && args !== null
    ? (args as Record<string, unknown>)
    : {};

/** The option values a call asks for, checked against the tool. Throws with what is wrong. */
function checkOptions(id: ToolId, given: unknown) {
  if (given === undefined) return {};
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw new Error("`options` must be an object of option ids and values.");
  const values: Record<string, OptionValue> = {};
  for (const [key, value] of Object.entries(given)) {
    const option = TOOLS[id].options.find((one) => one.id === key);
    if (!option)
      throw new Error(
        `${id} has no option "${key}". It has: ${TOOLS[id].options.map((one) => one.id).join(", ") || "none"}.`,
      );
    const ok =
      option.kind === "choice"
        ? option.choices.some((choice) => choice.value === value)
        : option.kind === "toggle"
          ? typeof value === "boolean"
          : typeof value === "string" &&
            [...value].every((flag) =>
              option.flags.some((one) => one.flag === flag),
            ) &&
            new Set(value).size === value.length;
    if (!ok)
      throw new Error(
        `"${String(value)}" is not a value of ${key}. Allowed: ${JSON.stringify(allowed(option))}.`,
      );
    values[key] = value as OptionValue;
  }
  return values;
}

function toolOf(args: Record<string, unknown>, fallback = true): ToolId {
  if (args.tool === undefined && fallback) {
    const route = getRoute();
    if (route.page === "tool") return route.tool;
    throw new Error(
      `No tool is open. Name one of: ${TOOL_IDS.join(", ")}, or call open_tool.`,
    );
  }
  if (!isToolId(args.tool))
    throw new Error(
      `There is no tool "${String(args.tool)}". The tools are: ${TOOL_IDS.join(", ")}.`,
    );
  return args.tool;
}

/** Show the tool a change is made to, so that the user sees it happen. */
function show(id: ToolId) {
  const route = getRoute();
  if (route.page !== "tool" || route.tool !== id)
    navigate({ page: "tool", tool: id });
}

const TOOL_PARAMETER = {
  type: "string",
  enum: TOOL_IDS,
  description: "The tool's id.",
};

/** Lend the host the site's tools. They run in this page for as long as it is open. */
export function provideSiteTools(client: HarnessClient) {
  return client.tools.provide([
    {
      name: "read_tool",
      description:
        "Read a tool of the site: its fields with their text, its options with the values they allow, and its output or error. Without `tool`, reads the tool the user has open. Also says which tools exist.",
      parameters: {
        type: "object",
        properties: {
          tool: { ...TOOL_PARAMETER, description: "Default: the open tool." },
        },
        additionalProperties: false,
      },
      execute(args) {
        const given = record(args);
        const route = getRoute();
        if (given.tool === undefined && route.page !== "tool")
          return JSON.stringify({
            page: route.page,
            note: "The user has no tool open. open_tool opens one.",
            tools: TOOL_IDS.map((id) => ({
              id,
              name: TOOLS[id].name[getLang()],
            })),
          });
        return JSON.stringify(readTool(toolOf(given)), null, 2);
      },
    },
    {
      name: "open_tool",
      description:
        "Open a tool of the site, so that the user sees it. Each tool keeps its input.",
      parameters: {
        type: "object",
        properties: { tool: TOOL_PARAMETER },
        required: ["tool"],
        additionalProperties: false,
      },
      execute(args) {
        const id = toolOf(record(args), false);
        show(id);
        return JSON.stringify({ opened: id, ...readTool(id) }, null, 2);
      },
    },
    {
      name: "set_input",
      description:
        "Replace the text of one field of a tool. The tool runs at once, and the result has its new output. The page shows that tool.",
      parameters: {
        type: "object",
        properties: {
          tool: TOOL_PARAMETER,
          field: {
            type: "string",
            description: "The field's id, from read_tool. Default: the first.",
          },
          text: { type: "string", description: "The new text of the field." },
        },
        required: ["tool", "text"],
        additionalProperties: false,
      },
      execute(args) {
        const given = record(args);
        const id = toolOf(given, false);
        const fields = TOOLS[id].fields;
        const field = given.field ?? fields[0].id;
        if (!fields.some((one) => one.id === field))
          throw new Error(
            `${id} has no field "${String(field)}". It has: ${fields.map((one) => one.id).join(", ")}.`,
          );
        if (typeof given.text !== "string")
          throw new Error("Give the new text as `text`.");
        if (given.text.length > MAX_INPUT)
          throw new Error(`The text is longer than ${MAX_INPUT} characters.`);
        show(id);
        setField(id, field as string, given.text, "assistant");
        return JSON.stringify({ changed: field, ...readTool(id) }, null, 2);
      },
    },
    {
      name: "run_tool",
      description:
        "Run a tool, after setting the options given, and return its output. The page shows that tool. Option ids and allowed values come from read_tool.",
      parameters: {
        type: "object",
        properties: {
          tool: TOOL_PARAMETER,
          options: {
            type: "object",
            description:
              'Option values to set first, by id, for example {"indent": "4"}. Leave out to run as it is.',
            additionalProperties: { type: ["string", "boolean"] },
          },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      execute(args) {
        const given = record(args);
        const id = toolOf(given, false);
        const values = checkOptions(id, given.options);
        show(id);
        if (Object.keys(values).length) setOptions(id, values, "assistant");
        return JSON.stringify(readTool(id), null, 2);
      },
    },
  ]);
}

/** Read-only tools run at once. The site's other tools ask, as any tool a page provides does. */
export const toolPolicy: RuntimeOptions["toolPolicy"] = ({ tool, provided }) =>
  provided && READ_ONLY.has(tool)
    ? "auto"
    : provided && CHANGING.has(tool)
      ? "ask"
      : undefined;

const say = (
  lang: Lang,
  text: Text,
  values: Record<string, string | number> = {},
) => fill(text[lang], values);

/** The start of what the model wrote, on one line and short enough for the prompt. */
function opening(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

function optionText(id: ToolId, key: string, value: unknown, lang: Lang) {
  const option = TOOLS[id].options.find((one) => one.id === key);
  if (!option) return `${key}: ${String(value)}`;
  const shown =
    option.kind === "choice"
      ? (option.choices.find((choice) => choice.value === value)?.label[lang] ??
        String(value))
      : option.kind === "toggle"
        ? say(
            lang,
            value ? { "zh-CN": "开", en: "on" } : { "zh-CN": "关", en: "off" },
          )
        : String(value) || "—";
  return `${option.label[lang]}${lang === "en" ? ": " : "："}${shown}`;
}

/**
 * What the question before a call of the site's tools says: what it does, to
 * which tool, and what the user will see afterwards. What the model wrote is
 * quoted as text. A call that will fail says so, so the user can say no.
 */
export function describeCall({
  tool,
  args,
}: ToolCallInfo): ApprovalPrompt | undefined {
  if (!CHANGING.has(tool)) return undefined;
  const lang = getLang();
  const given = record(args);
  const id = isToolId(given.tool) ? given.tool : undefined;
  const name = id ? TOOLS[id].name[lang] : String(given.tool ?? "");
  const fails = say(lang, {
    "zh-CN": "没有这个工具，这次调用会失败。",
    en: "There is no such tool. This call will fail.",
  });
  const route = getRoute();
  const elsewhere =
    id && (route.page !== "tool" || route.tool !== id)
      ? say(
          lang,
          {
            "zh-CN": "页面会切换到「{name}」。",
            en: "The page switches to {name}. ",
          },
          { name },
        )
      : "";
  switch (tool) {
    case "open_tool":
      return {
        title: say(lang, { "zh-CN": "打开工具", en: "Open a tool" }),
        target: name,
        description: id
          ? say(
              lang,
              {
                "zh-CN": "页面会切换到「{name}」。每个工具的输入都会保留。",
                en: "The page switches to {name}. Each tool keeps its input.",
              },
              { name },
            )
          : fails,
      };
    case "set_input": {
      const fields = id ? TOOLS[id].fields : [];
      const fieldId =
        typeof given.field === "string" ? given.field : fields[0]?.id;
      const field = fields.find((one) => one.id === fieldId);
      const text = typeof given.text === "string" ? given.text : "";
      const before =
        id && field ? (getState().tools[id].fields[field.id] ?? "") : "";
      return {
        title: say(lang, { "zh-CN": "替换输入", en: "Replace the input" }),
        target: field
          ? `${name} · ${field.label[lang]}`
          : `${name} · ${String(fieldId ?? "")}`,
        description: !id
          ? fails
          : !field
            ? say(lang, {
                "zh-CN": "这个工具没有这个输入框，这次调用会失败。",
                en: "The tool has no such field. This call will fail.",
              })
            : elsewhere +
              say(
                lang,
                before.trim()
                  ? {
                      "zh-CN":
                        "现在的 {old} 个字符会换成新的 {new} 个字符，换完可以在页面上撤销。新内容开头是“{start}”。",
                      en: "The {old} characters there now are replaced with {new} new ones, which you can undo on the page. The new text starts “{start}”.",
                    }
                  : {
                      "zh-CN": "会填入 {new} 个字符，开头是“{start}”。",
                      en: "It fills in {new} characters, starting “{start}”.",
                    },
                { old: before.length, new: text.length, start: opening(text) },
              ),
        // It overwrites what the user typed: every call is asked about.
        destructive: before.trim() !== "" && before !== text,
        remember: false,
      };
    }
    case "run_tool": {
      const options =
        typeof given.options === "object" && given.options !== null
          ? Object.entries(given.options)
          : [];
      const unknown = id
        ? options.find(
            ([key]) => !TOOLS[id].options.some((one) => one.id === key),
          )
        : undefined;
      return {
        title: say(lang, { "zh-CN": "运行工具", en: "Run the tool" }),
        target: name,
        description: !id
          ? fails
          : unknown
            ? say(
                lang,
                {
                  "zh-CN": "这个工具没有选项「{key}」，这次调用会失败。",
                  en: "The tool has no option “{key}”. This call will fail.",
                },
                { key: unknown[0] },
              )
            : elsewhere +
              (options.length
                ? say(
                    lang,
                    {
                      "zh-CN": "会先把选项改为 {list}，再显示新的输出。",
                      en: "It sets {list}, then shows the new output.",
                    },
                    {
                      list: options
                        .map(([key, value]) => optionText(id, key, value, lang))
                        .join(lang === "en" ? ", " : "、"),
                    },
                  )
                : say(lang, {
                    "zh-CN": "会用现在的输入和选项运行，并显示输出。",
                    en: "It runs with the input and options it has now, and shows the output.",
                  })),
      };
    }
  }
  return undefined;
}
