import type { HarnessClient } from "@pi-web-harness/client";
import type {
  HostInfo,
  ModelProfile,
  ProbeResult,
  ProviderInfo,
  ProviderKind,
  ProviderProfile,
} from "@pi-web-harness/protocol";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type LabelKey, type Translate, useText } from "./i18n.js";
import { useHostInfo } from "./use-host-info.js";
import {
  invalidateModels,
  modelKey,
  parseModelKey,
  useModels,
  useProviders,
} from "./use-models.js";
import { messageOf } from "./use-session.js";

/** A kind of endpoint a user adds by its URL. */
type UrlKind = Exclude<ProviderKind, "builtin">;

/** The kinds that most gateways and local servers speak, for a host that does not say which it takes. */
const COMPATIBLE: readonly UrlKind[] = [
  "openai-compatible",
  "anthropic-compatible",
];

/**
 * The kinds of endpoint the settings offer: the ones the application passed,
 * else the ones the host reports, else both compatible kinds.
 */
export function offeredKinds(
  given: readonly UrlKind[] | undefined,
  info: HostInfo | null,
): readonly UrlKind[] {
  if (given) return given;
  const reported = info?.providerKinds;
  if (!reported) return COMPATIBLE;
  return reported.filter((kind): kind is UrlKind => kind !== "builtin");
}

const addressHints: Record<UrlKind, string> = {
  "openai-compatible": "https://api.openai.com/v1",
  "anthropic-compatible": "https://api.anthropic.com",
  "openai-responses": "https://api.openai.com/v1",
  "azure-openai": "https://my-resource.openai.azure.com",
};

/** A kind's name. A newer host may report a kind this build has no name for. */
function kindName(t: Translate, kind: string) {
  const name = t(`providers.kind.${kind}` as LabelKey);
  return name === `providers.kind.${kind}` ? kind : name;
}

/** What the form says about one model. A field left unset follows the endpoint's list. */
interface ModelDraft {
  /** The stored entry. It may hold fields only the SDK sets, such as `contextWindow`. */
  saved?: ModelProfile;
  images?: boolean;
  reasoning?: boolean;
  /** The output limit as typed. Empty follows the list. */
  limit: string;
}

interface Draft {
  /** Empty for a provider that is not saved yet. */
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  /** Model ids, one per line. */
  models: string;
  /** By model id: what the profile says, then what this form changed. */
  details: Record<string, ModelDraft>;
  /** The models whose details this form changed. */
  touched: string[];
}

const blank = (kind: ProviderKind): Draft => ({
  id: "",
  name: "",
  kind,
  baseUrl: "",
  apiKey: "",
  models: "",
  details: {},
  touched: [],
});
const draftOf = (provider: ProviderInfo): Draft => ({
  id: provider.id,
  name: provider.name,
  kind: provider.kind,
  baseUrl: provider.baseUrl ?? "",
  apiKey: "",
  models: provider.models.map((model) => model.id).join("\n"),
  details: Object.fromEntries(
    provider.models.map((model) => [
      model.id,
      {
        saved: model,
        images: model.input?.includes("image"),
        reasoning: model.reasoning,
        limit: model.maxTokens ? String(model.maxTokens) : "",
      },
    ]),
  ),
  touched: [],
});
/** The model ids in the form's list. */
const idsOf = (models: string) => [
  ...new Set(
    models
      .split(/[\n,]/)
      .map((model) => model.trim())
      .filter(Boolean),
  ),
];

/** A model's profile entry: the stored one, with what the form says in place of its own. */
function profileOf(id: string, model?: ModelDraft): ModelProfile {
  const { input, reasoning, maxTokens, ...kept } = model?.saved ?? { id };
  const limit = Number(model?.limit);
  return {
    ...kept,
    id,
    ...(model?.images === undefined
      ? {}
      : { input: model.images ? ["text", "image"] : ["text"] }),
    ...(model?.reasoning === undefined ? {} : { reasoning: model.reasoning }),
    ...(Number.isSafeInteger(limit) && limit > 0 ? { maxTokens: limit } : {}),
  };
}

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
  /**
   * The kinds of endpoint a user may add. Default: the kinds the host
   * reports, or both compatible kinds from a host that does not say. Pass a
   * list to offer fewer.
   */
  kinds?: Exclude<ProviderKind, "builtin">[];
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
  kinds,
  requestAccess,
}: ProviderSettingsProps) {
  const t = useText();
  const info = useHostInfo(client);
  const addable = useMemo(() => offeredKinds(kinds, info), [kinds, info]);
  const { providers, status, error: loadError } = useProviders(client);
  const { models, defaultModel } = useModels(client);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [testModel, setTestModel] = useState("");
  const [detailed, setDetailed] = useState("");
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const saved = providers.find((provider) => provider.id === draft?.id);
  const offered = models.filter((model) => model.providerId === draft?.id);
  const builtin = draft?.kind === "builtin";
  // Every model the user named or the endpoint lists can be described.
  const choices = draft
    ? [...new Set([...idsOf(draft.models), ...offered.map((m) => m.id)])]
    : [];
  const shown = choices.includes(detailed) ? detailed : choices[0];
  const listed = offered.find((model) => model.id === shown);
  const own = draft?.details[shown];
  // Open the first provider once the list arrives, so that a configured host shows its settings.
  useEffect(() => {
    if (!draft && providers.length > 0) setDraft(draftOf(providers[0]));
  }, [draft, providers]);
  // A new provider begun before the host said what it takes moves to a kind it takes.
  useEffect(() => {
    if (
      draft &&
      !draft.id &&
      addable.length > 0 &&
      !addable.includes(draft.kind as UrlKind)
    )
      setDraft((current) => current && { ...current, kind: addable[0] });
  }, [draft, addable]);

  function edit(next: Draft | null) {
    setDraft(next);
    setTestModel("");
    setDetailed("");
    setProbe(null);
    setNotice("");
    setError("");
  }
  const change = (fields: Partial<Draft>) =>
    setDraft((current) => (current ? { ...current, ...fields } : current));
  const describe = (model: string, fields: Partial<ModelDraft>) =>
    setDraft(
      (current) =>
        current && {
          ...current,
          details: {
            ...current.details,
            [model]: {
              ...(current.details[model] ?? { limit: "" }),
              ...fields,
            },
          },
          touched: [...new Set([...current.touched, model])],
        },
    );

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
    setNotice(granted ? "" : t("providers.denied"));
    const id =
      current.id ||
      slug(
        current.name,
        providers.map((provider) => provider.id),
      );
    // A listed model joins the profile once the user describes it.
    const ids = [
      ...new Set([
        ...idsOf(current.models),
        ...current.touched.filter((model) =>
          offered.some((known) => known.id === model),
        ),
      ]),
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
          models: ids.map((model) => profileOf(model, current.details[model])),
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
      <section className="pi-settings" aria-label={t("providers.label")}>
        <p>{t("providers.fixed")}</p>
      </section>
    );

  return (
    <section className="pi-settings" aria-label={t("providers.label")}>
      <header className="pi-toolbar">
        <strong>{t("providers.title")}</strong>
        {addable.length > 0 && (
          <button
            type="button"
            data-testid="provider-add"
            onClick={() => edit(blank(addable[0]))}
          >
            {t("providers.add")}
          </button>
        )}
      </header>
      {providers.length === 0 && !draft && <p>{t("providers.empty")}</p>}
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
              {kindName(t, provider.kind)} ·{" "}
              {t(
                provider.credential.configured
                  ? "providers.keySaved"
                  : "providers.keyMissing",
              )}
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
            {t("providers.name")}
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
                {t("providers.kind")}
                <select
                  data-testid="provider-kind"
                  value={draft.kind}
                  onChange={(e) => change({ kind: e.target.value as UrlKind })}
                >
                  {/* The kind the form will save shows, offered or not. */}
                  {(addable.includes(draft.kind as UrlKind)
                    ? addable
                    : [...addable, draft.kind]
                  ).map((kind) => (
                    <option key={kind} value={kind}>
                      {kindName(t, kind)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("providers.url")}
                <input
                  data-testid="provider-url"
                  required
                  type="url"
                  placeholder={addressHints[draft.kind as UrlKind]}
                  value={draft.baseUrl}
                  onChange={(e) => change({ baseUrl: e.target.value })}
                />
              </label>
            </>
          )}
          <label>
            {t("providers.key")}
            <input
              data-testid="provider-key"
              type="password"
              autoComplete="off"
              placeholder={t(
                saved?.credential.configured
                  ? "providers.keyKeep"
                  : "providers.keyOptional",
              )}
              value={draft.apiKey}
              onChange={(e) => change({ apiKey: e.target.value })}
            />
          </label>
          {!builtin && (
            <label>
              {t("providers.models")}
              <textarea
                data-testid="provider-models"
                rows={3}
                placeholder={t(
                  draft.kind === "azure-openai"
                    ? "providers.deploymentsHint"
                    : "providers.modelsHint",
                )}
                value={draft.models}
                onChange={(e) => change({ models: e.target.value })}
              />
            </label>
          )}
          {offered.length > 0 && (
            <p data-testid="provider-offered">
              {t("providers.offered", {
                models: offered.map((model) => model.id).join(", "),
              })}
            </p>
          )}
          {!builtin && shown && (
            <fieldset data-testid="model-details">
              <legend>{t("providers.details")}</legend>
              <label>
                {t("providers.detailsModel")}
                <select
                  data-testid="details-model"
                  value={shown}
                  onChange={(e) => setDetailed(e.target.value)}
                >
                  {choices.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pi-check">
                <input
                  type="checkbox"
                  data-testid="model-images"
                  checked={
                    own?.images ?? listed?.input.includes("image") ?? false
                  }
                  onChange={(e) =>
                    describe(shown, { images: e.target.checked })
                  }
                />
                {t("providers.images")}
              </label>
              <label className="pi-check">
                <input
                  type="checkbox"
                  data-testid="model-reasoning"
                  checked={own?.reasoning ?? listed?.reasoning ?? false}
                  onChange={(e) =>
                    describe(shown, { reasoning: e.target.checked })
                  }
                />
                {t("providers.reasoning")}
              </label>
              <label>
                {t("providers.maxTokens")}
                <input
                  data-testid="model-max-tokens"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  placeholder={listed ? String(listed.maxTokens) : undefined}
                  value={own?.limit ?? ""}
                  onChange={(e) => describe(shown, { limit: e.target.value })}
                />
              </label>
              <p>
                <small>{t("providers.detailsHint")}</small>
              </p>
            </fieldset>
          )}
          <label>
            {t("providers.testMode")}
            <select
              data-testid="probe-model"
              value={testModel}
              onChange={(e) => setTestModel(e.target.value)}
            >
              <option value="">{t("providers.testBasic")}</option>
              {offered.map((model) => (
                <option key={model.id} value={model.id}>
                  {t("providers.testModel", { model: model.id })}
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
                {t("providers.delete")}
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
                {t("providers.clearKey")}
              </button>
            )}
            <button type="submit" data-testid="provider-save" disabled={busy}>
              {t("providers.save")}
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
              {t("providers.saveAndTest")}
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
                ? t("providers.ok", { ms: probe.latencyMs })
                : t(`probe.${probe.reason}`)}
              {!probe.ok && <small>{probe.detail}</small>}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
        </form>
      )}
      {models.length > 0 && (
        <label className="pi-default-model">
          {t("providers.default")}
          <select
            data-testid="default-model"
            value={defaultModel ? modelKey(defaultModel) : ""}
            onChange={(e) =>
              void act(() =>
                client.models.setDefault(parseModelKey(e.target.value) ?? null),
              )
            }
          >
            <option value="">{t("providers.noDefault")}</option>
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
