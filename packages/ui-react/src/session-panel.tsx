import type { HarnessClient } from "@pi-web/client";
import type { Message, Part, SessionSummary, Usage } from "@pi-web/protocol";
import { type FormEvent, memo, useEffect, useState } from "react";
import { modelKey, parseModelKey, useModels } from "./use-models.js";
import { messageOf, useSession } from "./use-session.js";

const runLabels = {
  running: "生成中",
  completed: "已完成",
  cancelled: "已停止",
  interrupted: "已中断",
  failed: "运行失败",
};
const roleLabels = { user: "你", assistant: "助手", tool: "工具结果" };
const toolLabels = {
  pending: "等待执行",
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  unknown: "结果未知",
};

/** Providers count cached input apart. To a reader it is all input. */
function usageText(usage: Usage) {
  const input = usage.input + usage.cacheRead + usage.cacheWrite;
  const cached = usage.cacheRead ? `（缓存命中 ${usage.cacheRead}）` : "";
  return `输入 ${input}${cached} · 输出 ${usage.output} token`;
}

/** Arguments are model output. They are shown as text and never interpreted. */
function argumentsText(args: unknown) {
  try {
    return JSON.stringify(args, null, 2) ?? "";
  } catch {
    return String(args);
  }
}

function PartView({ part }: { part: Part }) {
  switch (part.type) {
    case "text":
      return <p>{part.text}</p>;
    case "thinking":
      return (
        <details className="pi-thinking" data-part="thinking">
          <summary>思考过程</summary>
          <p>{part.text}</p>
        </details>
      );
    case "tool-call":
      return (
        <div
          className="pi-tool"
          data-part="tool-call"
          data-status={part.status}
        >
          <span>
            调用工具 <code>{part.name}</code> · {toolLabels[part.status]}
          </span>
          <pre>{argumentsText(part.args)}</pre>
        </div>
      );
    case "tool-result":
      return (
        <div
          className="pi-tool"
          data-part="tool-result"
          data-error={part.isError}
        >
          <span>
            <code>{part.name}</code>
            {part.isError ? " · 失败" : ""}
          </span>
          <p>{part.text}</p>
        </div>
      );
  }
}

// A message that did not change keeps its identity, so only the one being written re-renders.
const MessageView = memo(function MessageView({
  message,
}: {
  message: Message;
}) {
  return (
    <article data-role={message.role}>
      <strong>{roleLabels[message.role]}</strong>
      {message.parts.map((part, i) => (
        // Parts are only ever appended to or replaced in place, so the position is the identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: parts have no ids
        <PartView key={i} part={part} />
      ))}
      {message.usage && (
        <small data-testid="usage">{usageText(message.usage)}</small>
      )}
    </article>
  );
});

/**
 * A conversation surface with fixed Chinese labels and global styles.
 *
 * @deprecated Use `Chat`. This panel is removed in v1.0.
 */
export function SessionPanel({ client }: { client: HarnessClient }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("请提取当前文档的要点。");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  // What the user picked for the session on screen. Null follows the session's last model.
  const [choice, setChoice] = useState<string | null>(null);
  // The title being edited, or null when it is not.
  const [title, setTitle] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { session, deleted, error: loadError } = useSession(client, selected);
  const { models, defaultModel } = useModels(client);
  const run = session?.run;
  const running = run?.status === "running";
  const keys = models.map((m) =>
    modelKey({ providerId: m.providerId, modelId: m.id }),
  );
  const remembered = session?.model ? modelKey(session.model) : "";
  // A model that no longer exists falls back to the default, instead of failing the next run.
  const model = [choice, remembered].find(
    (key) => key !== null && key !== undefined && keys.includes(key),
  );
  const modelValue = choice === "" ? "" : (model ?? "");
  useEffect(() => {
    let active = true;
    client.sessions
      .list({ limit: 100 })
      .then((page) => {
        if (!active) return;
        setSessions(page.sessions);
        setSelected(page.sessions[0]?.id ?? null);
        setReady(true);
      })
      .catch((reason) => {
        if (active) setError(messageOf(reason));
      });
    return () => {
      active = false;
    };
  }, [client]);
  // Another tab or page removed the session on screen.
  useEffect(() => {
    if (!deleted || !selected) return;
    setSessions((previous) => previous.filter((s) => s.id !== selected));
    setSelected(null);
  }, [deleted, selected]);

  function select(id: string | null) {
    setSelected(id);
    setChoice(null);
    setTitle(null);
    setConfirming(false);
    setError("");
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim() || pending || running || !ready) return;
    setPending(true);
    setError("");
    try {
      let sessionId = selected;
      if (!sessionId) {
        const created = await client.sessions.create();
        sessionId = created.id;
        const { messages: _messages, ...state } = created;
        setSessions((previous) => [{ ...state, messageCount: 0 }, ...previous]);
        setSelected(created.id);
      }
      await client.runs.start({
        sessionId,
        input: prompt.trim(),
        model: parseModelKey(modelValue),
      });
      setPrompt("");
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setPending(false);
    }
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!selected || title === null) return;
    try {
      await client.sessions.rename(selected, title);
      setTitle(null);
    } catch (reason) {
      setError(messageOf(reason));
    }
  }

  async function remove() {
    if (!selected) return;
    try {
      await client.sessions.delete(selected);
      setSessions((previous) => previous.filter((s) => s.id !== selected));
      select(null);
    } catch (reason) {
      setConfirming(false);
      setError(messageOf(reason));
    }
  }

  const alert = error || loadError || run?.error?.message;
  // The list was loaded once. The session on screen knows its own title better.
  const titleOf = (s: SessionSummary) =>
    (s.id === session?.id ? session.title : s.title) || s.id.slice(0, 8);
  return (
    <section className="pi-panel" aria-label="助手会话">
      <header className="pi-toolbar">
        <label>
          会话{" "}
          <select
            aria-label="选择会话"
            disabled={!ready || pending}
            value={selected ?? ""}
            onChange={(e) => select(e.target.value || null)}
          >
            <option value="">新会话</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {titleOf(s)}
              </option>
            ))}
          </select>
        </label>
        {models.length > 0 && (
          <label>
            模型{" "}
            <select
              data-testid="model"
              aria-label="选择模型"
              disabled={pending || running}
              value={modelValue}
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value="">
                {defaultModel
                  ? `默认（${defaultModel.providerId} / ${defaultModel.modelId}）`
                  : "默认模型"}
              </option>
              {models.map((m, i) => (
                <option key={keys[i]} value={keys[i]}>
                  {m.providerId} / {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <span
          role="status"
          data-testid="run-status"
          data-status={run?.status ?? "idle"}
        >
          {run ? runLabels[run.status] : "就绪"}
        </span>
      </header>
      {session && (
        <div className="pi-session-actions">
          {title === null ? (
            <>
              <button
                className="pi-minor"
                type="button"
                data-testid="session-rename"
                onClick={() => setTitle(session.title)}
              >
                重命名
              </button>
              <button
                className="pi-minor"
                type="button"
                data-testid="session-delete"
                disabled={running}
                onClick={() =>
                  confirming ? void remove() : setConfirming(true)
                }
              >
                {confirming ? "确认删除" : "删除会话"}
              </button>
              {run?.usage && (
                <small data-testid="run-usage">
                  本次运行：{usageText(run.usage)}
                </small>
              )}
            </>
          ) : (
            <form onSubmit={rename}>
              <input
                data-testid="session-title"
                aria-label="会话标题"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
              />
              <button
                className="pi-minor"
                type="submit"
                data-testid="session-rename-save"
              >
                保存
              </button>
              <button
                className="pi-minor"
                type="button"
                onClick={() => setTitle(null)}
              >
                取消
              </button>
            </form>
          )}
        </div>
      )}
      <section className="pi-transcript" aria-label="消息记录">
        {session?.messages.map((message) => (
          <MessageView key={message.id} message={message} />
        ))}
      </section>
      {alert && <p role="alert">{alert}</p>}
      <form onSubmit={send}>
        <label>
          消息
          <textarea
            data-testid="prompt"
            value={prompt}
            rows={3}
            maxLength={12000}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <div className="pi-actions">
          <button
            type="submit"
            data-testid="send"
            disabled={
              !ready ||
              pending ||
              running ||
              !prompt.trim() ||
              (!!selected && !session)
            }
          >
            发送
          </button>
          {running && (
            <button
              type="button"
              data-testid="cancel"
              onClick={() => {
                client.runs
                  .cancel(run.id)
                  .catch((reason) => setError(messageOf(reason)));
              }}
            >
              停止生成
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
