import {
  createTranslator,
  Markdown,
  TextContext,
} from "@pi-web-harness/ui-react";
import { useEffect, useMemo, useState } from "react";
import { useLang, useT } from "../i18n";
import { CopyIcon } from "../icons";
import {
  clear,
  dismissUndo,
  fillSample,
  setField,
  setOptions,
  undo,
  useTool,
  useUndo,
} from "../store";
import {
  type Field,
  type Option,
  type Output,
  TOOLS,
  type ToolId,
  type ToolState,
} from "../tools";
import { segments } from "../tools/regex";

function FieldControl({
  tool,
  field,
  value,
  rows,
}: {
  tool: ToolId;
  field: Field;
  value: string;
  rows: number;
}) {
  const lang = useLang();
  const id = `${tool}-${field.id}`;
  const common = {
    id,
    value,
    spellCheck: false,
    autoComplete: "off",
    "data-testid": `field-${field.id}`,
    placeholder: field.placeholder?.[lang],
  };
  return (
    <div className="field">
      <label htmlFor={id}>{field.label[lang]}</label>
      {field.kind === "line" ? (
        <input
          {...common}
          type="text"
          onChange={(event) => setField(tool, field.id, event.target.value)}
        />
      ) : (
        <textarea
          {...common}
          rows={rows}
          onChange={(event) => setField(tool, field.id, event.target.value)}
        />
      )}
    </div>
  );
}

function OptionControl({
  tool,
  option,
  state,
}: {
  tool: ToolId;
  option: Option;
  state: ToolState;
}) {
  const lang = useLang();
  const value = state.options[option.id];
  const id = `${tool}-option-${option.id}`;
  if (option.kind === "choice")
    return (
      <div className="option">
        <label htmlFor={id}>{option.label[lang]}</label>
        <select
          id={id}
          data-testid={`option-${option.id}`}
          value={String(value)}
          onChange={(event) =>
            setOptions(tool, { [option.id]: event.target.value })
          }
        >
          {option.choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label[lang]}
            </option>
          ))}
        </select>
      </div>
    );
  if (option.kind === "toggle")
    return (
      <label className="option check">
        <input
          type="checkbox"
          data-testid={`option-${option.id}`}
          checked={value === true}
          onChange={(event) =>
            setOptions(tool, { [option.id]: event.target.checked })
          }
        />
        {option.label[lang]}
      </label>
    );
  const flags = String(value);
  return (
    <fieldset className="option flags">
      <legend>{option.label[lang]}</legend>
      {option.flags.map(({ flag, label }) => (
        <label key={flag} className="check">
          <input
            type="checkbox"
            checked={flags.includes(flag)}
            onChange={(event) =>
              setOptions(tool, {
                [option.id]: event.target.checked
                  ? flags + flag
                  : flags.replace(flag, ""),
              })
            }
          />
          {label[lang]}
        </label>
      ))}
    </fieldset>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="button quiet"
      disabled={!text}
      onClick={() => {
        // Refused without focus or permission. Nothing useful to say then.
        navigator.clipboard
          ?.writeText(text)
          .then(() => setCopied(true))
          .catch(() => undefined);
      }}
    >
      <CopyIcon />
      {copied ? t("tool.copied") : t("tool.copy")}
    </button>
  );
}

/** A block that may scroll, reachable by keyboard and named for it. */
function Scroll({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`output ${className}`}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard
      tabIndex={0}
      data-testid="tool-output"
    >
      {children}
    </section>
  );
}

function OutputView({ output, state }: { output: Output; state: ToolState }) {
  const t = useT();
  const lang = useLang();
  const translate = useMemo(() => createTranslator(lang), [lang]);
  const label = t("tool.output");
  const { view } = output;
  switch (view.kind) {
    case "text":
      return (
        <Scroll label={label} className="text">
          {view.text ? (
            <pre>{view.text}</pre>
          ) : (
            <p className="hint">{t("tool.empty")}</p>
          )}
        </Scroll>
      );
    case "error": {
      const at = output.at;
      const line = at
        ? (state.fields[at.field] ?? "").split("\n")[at.line - 1]
        : undefined;
      return (
        <Scroll label={label} className="error">
          {/* The status line above says what is wrong; this shows where. */}
          {at && line !== undefined ? (
            <pre>
              {line}
              {"\n"}
              <span className="caret">{`${" ".repeat(Math.max(0, at.column - 1))}^`}</span>
            </pre>
          ) : (
            <p>{view.message}</p>
          )}
        </Scroll>
      );
    }
    case "regex":
      return (
        <>
          <Scroll label={label} className="regex">
            <pre>
              {segments(view.source, view.matches).map((part, i) =>
                part.match === undefined ? (
                  part.text
                ) : (
                  <mark key={i} title={`#${part.match + 1}`}>
                    {part.text}
                  </mark>
                ),
              )}
            </pre>
          </Scroll>
          {view.matches.length > 0 && (
            <ol className="matches">
              {view.matches.slice(0, 50).map((match) => (
                <li key={match.index}>
                  <code>{match.text || "∅"}</code>
                  <span className="at">@{match.index}</span>
                  {match.groups.map((group) => (
                    <span key={group.name} className="group">
                      {group.name}: <code>{group.text ?? "∅"}</code>
                    </span>
                  ))}
                </li>
              ))}
            </ol>
          )}
        </>
      );
    case "markdown":
      return (
        <Scroll label={label} className="markdown">
          {/* The chat's own renderer: links must be http or https, and outside images do not load. */}
          <TextContext.Provider value={translate}>
            <Markdown text={view.source} />
          </TextContext.Provider>
        </Scroll>
      );
    case "diff":
      return (
        <Scroll label={label} className="diff">
          <table>
            <thead>
              <tr>
                <th scope="col">{lang === "en" ? "Old" : "原"}</th>
                <th scope="col">{lang === "en" ? "New" : "新"}</th>
                <th scope="col">
                  <span className="sr-only">
                    {lang === "en" ? "Change" : "变化"}
                  </span>
                </th>
                <th scope="col">{lang === "en" ? "Line" : "内容"}</th>
              </tr>
            </thead>
            <tbody>
              {view.lines.map((line, i) => (
                <tr key={i} data-kind={line.kind}>
                  <td className="number">{line.before ?? ""}</td>
                  <td className="number">{line.after ?? ""}</td>
                  <td className="mark">
                    {line.kind === "added"
                      ? "+"
                      : line.kind === "removed"
                        ? "−"
                        : ""}
                  </td>
                  <td className="line">{line.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      );
    case "rows":
      return (
        <dl className="output rows" data-testid="tool-output">
          {view.rows.map((row) => (
            <div key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "color": {
      const { r, g, b, a } = view.color;
      return (
        <div className="output color" data-testid="tool-output">
          <div
            className="swatch"
            role="img"
            aria-label={view.rows[0].value}
            style={{ backgroundColor: `rgb(${r} ${g} ${b} / ${a})` }}
          />
          <dl className="rows">
            {view.rows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          <ul
            className="shades"
            aria-label={lang === "en" ? "Shades" : "深浅变化"}
          >
            {view.shades.map((shade) => (
              <li
                key={shade.l}
                style={{
                  backgroundColor: shade.hex,
                  color: shade.text,
                }}
              >
                {shade.hex}
              </li>
            ))}
          </ul>
        </div>
      );
    }
  }
}

export function ToolPage({
  id,
  onAsk,
}: {
  id: ToolId;
  onAsk?: (text: string) => void;
}) {
  const tool = TOOLS[id];
  const state = useTool(id);
  const changed = useUndo(id);
  const lang = useLang();
  const t = useT();
  const output = useMemo(() => tool.run(state, lang), [tool, state, lang]);
  const textFields = tool.fields.filter(
    (field) => field.kind === "text",
  ).length;
  const what =
    changed?.what === "options"
      ? t("tool.options")
      : (tool.fields.find((field) => field.id === changed?.what)?.label[lang] ??
        "");
  return (
    <article className="tool" data-tool={id}>
      <header className="page-head">
        <h1 id="page-title" tabIndex={-1}>
          {tool.name[lang]}
        </h1>
        <p>{tool.summary[lang]}</p>
      </header>
      {changed && (
        <div className="notice" role="status" data-testid="assistant-change">
          <span>{t("tool.changed", { field: what })}</span>
          <button
            type="button"
            className="button"
            data-testid="undo"
            onClick={() => undo(id)}
          >
            {t("tool.undo")}
          </button>
          <button
            type="button"
            className="button quiet"
            onClick={() => dismissUndo(id)}
          >
            {t("tool.dismiss")}
          </button>
        </div>
      )}
      <div className="toolbar">
        {tool.options.map((option) => (
          <OptionControl
            key={option.id}
            tool={id}
            option={option}
            state={state}
          />
        ))}
        <span className="spacer" />
        {id === "timestamp" && (
          <button
            type="button"
            className="button"
            onClick={() =>
              setField(id, "value", String(Math.floor(Date.now() / 1000)))
            }
          >
            {lang === "en" ? "Now" : "现在"}
          </button>
        )}
        <button
          type="button"
          className="button"
          data-testid="sample"
          onClick={() => fillSample(id)}
        >
          {t("tool.sample")}
        </button>
        <button
          type="button"
          className="button quiet"
          onClick={() => clear(id)}
        >
          {t("tool.clear")}
        </button>
      </div>
      <div className="panes">
        {/* Not landmarks: the heading names each pane, and the output block is the region. */}
        <section className="pane">
          <h2 className="pane-title">{t("tool.input")}</h2>
          {tool.fields.map((field) => (
            <FieldControl
              key={field.id}
              tool={id}
              field={field}
              value={state.fields[field.id] ?? ""}
              // Two text boxes share the height one would have.
              rows={textFields > 1 ? 7 : 12}
            />
          ))}
        </section>
        <section className="pane">
          <div className="pane-head">
            <h2 className="pane-title">{t("tool.output")}</h2>
            <CopyButton text={output.ok ? output.text : ""} />
          </div>
          <p className="status" data-ok={output.ok} data-testid="tool-status">
            {output.summary}
          </p>
          <OutputView output={output} state={state} />
        </section>
      </div>
      {onAsk && (
        <section className="ask" aria-labelledby={`${id}-ask-title`}>
          <h2 id={`${id}-ask-title`} className="ask-title">
            {t("assistant.ask")}
          </h2>
          <div className="chips">
            {tool.prompts.map((prompt) => (
              <button
                key={prompt.en}
                type="button"
                className="chip"
                data-testid="ask"
                onClick={() => onAsk(prompt[lang])}
              >
                {prompt[lang]}
              </button>
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
