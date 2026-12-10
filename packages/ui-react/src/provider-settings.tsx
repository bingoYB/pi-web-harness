import type { HarnessClient } from "@pi-web/client";
import type {
  ProbeFailure,
  ProbeResult,
  ProviderInfo,
  ProviderKind,
  ProviderProfile,
} from "@pi-web/protocol";
import { type FormEvent, useEffect, useState } from "react";
import {
  invalidateModels,
  modelKey,
  parseModelKey,
  useModels,
  useProviders,
} from "./use-models.js";
import { messageOf } from "./use-session.js";

type EndpointKind = Exclude<ProviderKind, "builtin">;

const kindLabels: Record<ProviderKind, string> = {
  "openai-compatible": "OpenAI 兼容",
  "anthropic-compatible": "Anthropic 兼容",
  builtin: "内置",
};
const addressHints: Record<EndpointKind, string> = {
  "openai-compatible": "https://api.openai.com/v1",
  "anthropic-compatible": "https://api.anthropic.com",
};
const failureLabels: Record<ProbeFailure, string> = {
  permission_required: "扩展没有访问该地址的权限，请在保存时允许访问。",
  blocked_by_cors: "服务可以连通，但不允许当前页面的来源访问（CORS）。",
  blocked_by_csp: "当前页面的内容安全策略（CSP）禁止连接该地址。",
  unreachable: "无法连接，请检查地址、端口和网络。",
  unauthorized: "API Key 无效，或没有访问权限。",
  model_not_found: "服务端没有这个模型。",
  rate_limited: "请求过于频繁，或额度不足。",
  bad_response: "对方返回的不是预期的接口，请检查接口地址。",
};

interface Draft {
  /** Empty for a provider that is not saved yet. */
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  /** Model ids, one per line. */
  models: string;
}

const blank = (kind: ProviderKind): Draft => ({
  id: "",
  name: "",
  kind,
  baseUrl: "",
  apiKey: "",
  models: "",
});
const draftOf = (provider: ProviderInfo): Draft => ({
  id: provider.id,
  name: provider.name,
  kind: provider.kind,
  baseUrl: provider.baseUrl ?? "",
  apiKey: "",
  models: provider.models.map((model) => model.id).join("\n"),
});

/** A stable id from a display name. Names without Latin letters get a generic one. */
function slug(name: string, taken: string[]) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "provider";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export interface ProviderSettingsProps {
  client: HarnessClient;
  /** The endpoint kinds the host supports. Default: both compatible kinds. */
  kinds?: EndpointKind[];
  /**
   * Called with the base URL from the click that saves a provider, before
   * anything else happens. An extension passes `requestEndpointPermission`
   * here, because Chrome only grants host access from a user gesture.
   */
  requestAccess?: (baseUrl: string) => Promise<boolean>;
}

/**
 * Where the user adds a model provider, stores its key, tests the connection
 * and picks the default model. The key is write-only: once saved, the form
 * shows that one exists, never what it is.
 */
export function ProviderSettings({
  client,
  kinds = ["openai-compatible", "anthropic-compatible"],
  requestAccess,
}: ProviderSettingsProps) {
  const { providers, status, error: loadError } = useProviders(client);
  const { models, defaultModel } = useModels(client);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [testModel, setTestModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const saved = providers.find((provider) => provider.id === draft?.id);
  const offered = models.filter((model) => model.providerId === draft?.id);
  const builtin = draft?.kind === "builtin";
  // Open the first provider once the list arrives, so that a configured host shows its settings.
  useEffect(() => {
    if (!draft && providers.length > 0) setDraft(draftOf(providers[0]));
  }, [draft, providers]);

  function edit(next: Draft | null) {
    setDraft(next);
    setTestModel("");
    setProbe(null);
    setNotice("");
    setError("");
  }
  const change = (fields: Partial<Draft>) =>
    setDraft((current) => (current ? { ...current, ...fields } : current));

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
      invalidateModels(client);
    }
  }

  /** Save the form. Resolves to the provider's id. */
  async function save(current: Draft) {
    // The permission request must be the first thing the click does, or Chrome refuses it.
    const granted =
      requestAccess && !builtin && current.baseUrl.trim()
        ? await requestAccess(current.baseUrl.trim())
        : true;
    setNotice(
      granted ? "" : "未获得访问该地址的权限，连接测试和对话将无法进行。",
    );
    const id =
      current.id ||
      slug(
        current.name,
        providers.map((provider) => provider.id),
      );
    const ids = [
      ...new Set(
        current.models
          .split(/[\n,]/)
          .map((model) => model.trim())
          .filter(Boolean),
      ),
    ];
    const profile: ProviderProfile = builtin
      ? { id, name: current.name, kind: "builtin", builtin: id, models: [] }
      : {
          id,
          name: current.name,
          kind: current.kind,
          baseUrl: current.baseUrl.trim(),
          ...(saved?.headers ? { headers: saved.headers } : {}),
          // Limits that were set for a model through the SDK stay with it.
          models: ids.map(
            (model) =>
              saved?.models.find((known) => known.id === model) ?? {
                id: model,
              },
          ),
        };
    const stored = await client.providers.put(profile);
    if (current.apiKey.trim())
      await client.providers.setCredential(id, current.apiKey.trim());
    setDraft({ ...draftOf(stored), apiKey: "" });
    return id;
  }

  function submit(event: FormEvent, test: boolean) {
    event.preventDefault();
    if (!draft || busy) return;
    setProbe(null);
    void act(async () => {
      const id = await save(draft);
      if (test)
        setProbe(await client.providers.test(id, testModel || undefined));
    });
  }

  if (status === "unavailable")
    return (
      <section className="pi-settings" aria-label="模型设置">
        <p>此应用使用固定的模型，不需要配置。</p>
      </section>
    );

  return (
    <section className="pi-settings" aria-label="模型设置">
      <header className="pi-toolbar">
        <strong>模型服务</strong>
        <button
          type="button"
          data-testid="provider-add"
          onClick={() => edit(blank(kinds[0]))}
        >
          添加
        </button>
      </header>
      {providers.length === 0 && !draft && (
        <p>还没有配置模型服务。添加后，对话请求会直接从本机发往该服务。</p>
      )}
      <ul className="pi-providers">
        {providers.map((provider) => (
          <li key={provider.id}>
            <button
              type="button"
              className="pi-provider"
              data-testid="provider-item"
              aria-pressed={provider.id === draft?.id}
              onClick={() => edit(draftOf(provider))}
            >
              {provider.name}
            </button>
            <small>
              {kindLabels[provider.kind]} ·{" "}
              {provider.credential.configured ? "已保存 Key" : "未设置 Key"}
            </small>
          </li>
        ))}
      </ul>
      {draft && (
        <form
          className="pi-provider-form"
          data-testid="provider-form"
          onSubmit={(event) => submit(event, false)}
        >
          <label>
            名称
            <input
              data-testid="provider-name"
              required
              maxLength={80}
              value={draft.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </label>
          {!builtin && (
            <>
              <label>
                接口类型
                <select
                  data-testid="provider-kind"
                  value={draft.kind}
                  onChange={(e) =>
                    change({ kind: e.target.value as EndpointKind })
                  }
                >
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {kindLabels[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                接口地址
                <input
                  data-testid="provider-url"
                  required
                  type="url"
                  placeholder={addressHints[draft.kind as EndpointKind]}
                  value={draft.baseUrl}
                  onChange={(e) => change({ baseUrl: e.target.value })}
                />
              </label>
            </>
          )}
          <label>
            API Key
            <input
              data-testid="provider-key"
              type="password"
              autoComplete="off"
              placeholder={
                saved?.credential.configured
                  ? "已保存。留空则保持不变"
                  : "本地服务可留空"
              }
              value={draft.apiKey}
              onChange={(e) => change({ apiKey: e.target.value })}
            />
          </label>
          {!builtin && (
            <label>
              模型
              <textarea
                data-testid="provider-models"
                rows={3}
                placeholder="每行一个模型 ID。可留空，连接测试通过后会自动获取。"
                value={draft.models}
                onChange={(e) => change({ models: e.target.value })}
              />
            </label>
          )}
          {offered.length > 0 && (
            <p data-testid="provider-offered">
              可用模型：{offered.map((model) => model.id).join("、")}
            </p>
          )}
          <label>
            测试方式
            <select
              data-testid="probe-model"
              value={testModel}
              onChange={(e) => setTestModel(e.target.value)}
            >
              <option value="">仅检查连接和 Key</option>
              {offered.map((model) => (
                <option key={model.id} value={model.id}>
                  用 {model.id} 发一条最小请求
                </option>
              ))}
            </select>
          </label>
          <div className="pi-actions">
            {saved && (
              <button
                type="button"
                className="pi-quiet"
                data-testid="provider-delete"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await client.providers.delete(saved.id);
                    edit(null);
                  })
                }
              >
                删除
              </button>
            )}
            {saved?.credential.configured && (
              <button
                type="button"
                className="pi-quiet"
                data-testid="provider-clear-key"
                disabled={busy}
                onClick={() =>
                  void act(() => client.providers.clearCredential(saved.id))
                }
              >
                清除 Key
              </button>
            )}
            <button type="submit" data-testid="provider-save" disabled={busy}>
              保存
            </button>
            <button
              type="button"
              data-testid="provider-test"
              disabled={busy}
              onClick={(event) => {
                // A plain button skips the form's own validation, so ask for it.
                if (event.currentTarget.form?.reportValidity())
                  submit(event, true);
              }}
            >
              保存并测试
            </button>
          </div>
          {probe && (
            <p
              role="status"
              data-testid="probe-result"
              data-ok={probe.ok}
              data-reason={probe.ok ? "" : probe.reason}
            >
              {probe.ok
                ? `连接正常，耗时 ${probe.latencyMs} 毫秒。`
                : failureLabels[probe.reason]}
              {!probe.ok && <small>{probe.detail}</small>}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
        </form>
      )}
      {models.length > 0 && (
        <label className="pi-default-model">
          默认模型
          <select
            data-testid="default-model"
            value={defaultModel ? modelKey(defaultModel) : ""}
            onChange={(e) =>
              void act(() =>
                client.models.setDefault(parseModelKey(e.target.value) ?? null),
              )
            }
          >
            <option value="">未设置</option>
            {models.map((model) => {
              const key = modelKey({
                providerId: model.providerId,
                modelId: model.id,
              });
              return (
                <option key={key} value={key}>
                  {model.providerId} / {model.name}
                </option>
              );
            })}
          </select>
        </label>
      )}
      {(error || loadError) && <p role="alert">{error || loadError}</p>}
    </section>
  );
}
