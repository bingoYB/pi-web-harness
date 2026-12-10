import { useEffect, useState, type FormEvent } from "react";
import type { HarnessClient } from "@pi-web/client";
import type { Session } from "@pi-web/protocol";

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useSession(client: HarnessClient, id: string | null) {
  const [snapshot, setSnapshot] = useState<Session | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setSnapshot(null);
    setError("");
    if (!id) return;
    return client.sessions.subscribe(id, event => setSnapshot(event.snapshot), reason => {
      setError(messageOf(reason));
    });
  }, [client, id]);
  return { session: snapshot?.id === id ? snapshot : null, error };
}

const runLabels = {
  running: "生成中", completed: "已完成", cancelled: "已停止",
  interrupted: "已中断", failed: "运行失败",
};

export function SessionPanel({ client }: { client: HarnessClient }) {
  const [ids, setIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("请提取当前文档的要点。");
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const { session, error: loadError } = useSession(client, selected);
  const run = session?.run;
  const running = run?.status === "running";
  useEffect(() => {
    let active = true;
    client.sessions.list().then(sessions => {
      if (!active) return;
      const available = sessions.map(s => s.id);
      setIds(available);
      setSelected(available[0] ?? null);
      setReady(true);
    }).catch(reason => { if (active) setError(messageOf(reason)); });
    return () => { active = false; };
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
        setIds(previous => [created.id, ...previous]);
        setSelected(created.id);
      }
      await client.runs.start({ sessionId, input: prompt.trim() });
      setPrompt("");
    } catch (reason) { setError(messageOf(reason)); }
    finally { setPending(false); }
  }

  return <section className="pi-panel" aria-label="助手会话">
    <header className="pi-toolbar">
      <label>会话 <select aria-label="选择会话" disabled={!ready || pending}
        value={selected ?? ""} onChange={e => { setSelected(e.target.value || null); setError(""); }}>
        <option value="">新会话</option>
        {ids.map(id => <option key={id} value={id}>{id.slice(0, 8)}</option>)}
      </select></label>
      <span role="status" data-testid="run-status" data-status={run?.status ?? "idle"}>
        {run ? runLabels[run.status] : "就绪"}
      </span>
    </header>
    <div className="pi-transcript" aria-label="消息记录">
      {session?.messages.map((message, i) => (
        <article key={i} data-role={message.role}>
          <strong>{{user: "你", assistant: "助手", tool: "工具结果"}[message.role]}</strong>
          <p>{message.text}</p>
        </article>
      ))}
    </div>
    {(error || loadError || run?.error) && <p role="alert">{error || loadError || run?.error}</p>}
    <form onSubmit={send}>
      <label>消息<textarea data-testid="prompt" value={prompt} rows={3} maxLength={12000}
        onChange={e => setPrompt(e.target.value)} /></label>
      <div className="pi-actions">
        <button data-testid="send" disabled={!ready || pending || running || !prompt.trim() || (!!selected && !session)}>发送</button>
        {running && <button type="button" data-testid="cancel" onClick={() => {
          client.runs.cancel(run.id).catch(reason => setError(messageOf(reason)));
        }}>停止生成</button>}
      </div>
    </form>
  </section>;
}
