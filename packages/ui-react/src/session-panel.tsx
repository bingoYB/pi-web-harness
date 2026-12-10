import type { HarnessClient } from "@pi-web/client";
import { type FormEvent, useEffect, useState } from "react";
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

/** A complete conversation surface: session picker, transcript and composer. */
export function SessionPanel({ client }: { client: HarnessClient }) {
  const [ids, setIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("请提取当前文档的要点。");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  // What the user picked for the session on screen. Null follows the session's last model.
  const [choice, setChoice] = useState<string | null>(null);
  const { session, error: loadError } = useSession(client, selected);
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
      .list()
      .then((sessions) => {
        if (!active) return;
        const available = sessions.map((s) => s.id);
        setIds(available);
        setSelected(available[0] ?? null);
        setReady(true);
      })
      .catch((reason) => {
        if (active) setError(messageOf(reason));
      });
    return () => {
      active = false;
    };
  }, [client]);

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
        setIds((previous) => [created.id, ...previous]);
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

  const alert = error || loadError || run?.error;
  return (
    <section className="pi-panel" aria-label="助手会话">
      <header className="pi-toolbar">
        <label>
          会话{" "}
          <select
            aria-label="选择会话"
            disabled={!ready || pending}
            value={selected ?? ""}
            onChange={(e) => {
              setSelected(e.target.value || null);
              setChoice(null);
              setError("");
            }}
          >
            <option value="">新会话</option>
            {ids.map((id) => (
              <option key={id} value={id}>
                {id.slice(0, 8)}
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
      <section className="pi-transcript" aria-label="消息记录">
        {session?.messages.map((message, i) => (
          // Snapshots replace the transcript in place, so the position is the identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: messages have no ids in protocol v1
          <article key={i} data-role={message.role}>
            <strong>{roleLabels[message.role]}</strong>
            <p>{message.text}</p>
          </article>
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
