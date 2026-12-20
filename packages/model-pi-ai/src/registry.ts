import {
  type Api,
  type AssistantMessageEventStream,
  type Credential,
  createModels,
  createProvider,
  type Model,
  type Provider,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  type CredentialVault,
  createCredentialVault,
  type Store,
  type VaultOptions,
} from "@pi-web-harness/persistence";
import {
  HarnessError,
  isModelRef,
  type ModelInfo,
  type ModelProfile,
  type ModelRef,
  type ProbeResult,
  type ProviderInfo,
  type ProviderKind,
  type ProviderProfile,
} from "@pi-web-harness/protocol";
import type { EndpointKind } from "./endpoint.js";
import { classify, observe, watchPolicyViolations } from "./probe.js";

export type StreamFunction = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/** A model and the function that streams from it, as a runtime host takes them. */
export interface PiModelBinding {
  model: Model<Api>;
  streamFn: StreamFunction;
  ref?: ModelRef;
  redact?(message: string): Promise<string>;
}

export interface ProviderRegistryOptions {
  /**
   * Holds the profiles, the sealed credentials and the default model.
   * Default: the store of the host the registry is given to, which is where
   * that host keeps its sessions.
   */
  store?: Store;
  /** The endpoint kinds users may add by URL. */
  kinds?: EndpointKind[];
  /** pi-ai provider factories users may enable by id, such as `openaiProvider`. */
  builtins?: (() => Provider)[];
  /** The model that runs while the user has not chosen a default one. */
  fallback?: { model: Model<Api>; streamFn: StreamFunction };
  /** Replaces `fetch` for every request to a provider, for an application that has a relay. */
  fetch?: typeof fetch;
  /**
   * Whether this context is allowed to reach a URL, so that a failed test can
   * say a permission is missing. Default: what the host the registry is given
   * to says, which in an extension's background is its host permissions.
   */
  canReach?: (url: string) => boolean | Promise<boolean>;
  /** Puts the credential vault in passphrase mode. See `createCredentialVault`. */
  passphrase?: VaultOptions["passphrase"];
  /** How long a connection test may take. Default 20 seconds. */
  probeTimeoutMs?: number;
}

/**
 * Applied to a model whose limits nobody stated. The window errs high: a real
 * limit is then reported by the provider, where a window that is too small
 * would silently starve the reply. The output limit errs low, because
 * providers reject a request that asks for more than the model can write.
 */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 4_096;

const DEFAULT_MODEL = "model.default";
/** Sent where an endpoint needs no key, because the client libraries insist on one. */
const NO_KEY = "none";
/** Request headers that carry credentials. A profile is readable, so it must not hold them. */
const SECRET_HEADERS = ["authorization", "x-api-key", "api-key"];
const discovered = (providerId: string) => `models:${providerId}`;
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const invalid = (message: string) =>
  new HarnessError("INVALID_PROVIDER", message);

/**
 * Providers that the user adds, edits and tests at run time, as a model
 * resolver for a runtime host. Profiles and keys live in the store: the
 * host's, unless `store` names another. Keys are sealed in a credential vault
 * and reach pi-ai through its own auth path, so no method here returns one.
 */
export function createProviderRegistry(options: ProviderRegistryOptions = {}) {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  /** The host this registry was given to, if any. Its store serves when the registry has none of its own. */
  let host:
    | (Pick<ProviderRegistryOptions, "canReach"> & { store: Store })
    | undefined;
  /** What needs the store, made on first use, once the store is known. */
  let opened:
    | {
        store: Store;
        vault: CredentialVault<Credential>;
        models: ReturnType<typeof createModels>;
      }
    | undefined;
  function open() {
    if (opened) return opened;
    const store = options.store ?? host?.store;
    if (!store)
      throw new HarnessError(
        "INVALID_OPTIONS",
        "This provider registry has no store yet. Pass `store`, or give the registry to a host as `models`",
      );
    const vault = createCredentialVault<Credential>(store, {
      passphrase: options.passphrase,
    });
    const models = createModels({
      credentials: vault,
      // A browser has no environment to read keys from. Saying so also keeps tests away from the machine's own keys.
      authContext: {
        env: async () => undefined,
        fileExists: async () => false,
      },
    });
    opened = { store, vault, models };
    return opened;
  }
  const kinds = new Map(options.kinds?.map((kind) => [kind.kind, kind]));
  const builtins = new Map(
    options.builtins?.map((create) => {
      const provider = create();
      return [provider.id, provider];
    }),
  );
  /** What is registered with pi-ai for each provider, to rebuild only on change. */
  const registered = new Map<string, string>();

  // Only handed out in a binding, which exists only once the store is open.
  const streamFn: StreamFunction = (model, context, streamOptions) =>
    open().models.streamSimple(
      model,
      context,
      options.fetch
        ? { ...streamOptions, fetch: options.fetch }
        : streamOptions,
    );

  async function load(providerId: string) {
    const profile = await open().store.providers.get(providerId);
    if (!profile)
      throw new HarnessError(
        "PROVIDER_NOT_FOUND",
        `Unknown provider "${providerId}"`,
      );
    return profile;
  }

  function endpointKind(profile: ProviderProfile) {
    const kind =
      profile.kind === "builtin" ? undefined : kinds.get(profile.kind);
    if (!kind)
      throw invalid(`This host does not support ${profile.kind} endpoints`);
    return kind;
  }

  function toModel(
    profile: ProviderProfile,
    kind: EndpointKind,
    model: ModelProfile,
  ): Model<Api> {
    return {
      id: model.id,
      name: model.name ?? model.id,
      api: kind.api,
      provider: profile.id,
      baseUrl: profile.baseUrl ?? "",
      input: model.input ?? ["text"],
      reasoning: model.reasoning ?? false,
      contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      maxTokens: model.maxTokens ?? DEFAULT_MAX_TOKENS,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...(kind.thinkingLevelMap
        ? { thinkingLevelMap: kind.thinkingLevelMap }
        : {}),
      ...(profile.headers ? { headers: profile.headers } : {}),
    };
  }

  /** Make pi-ai's view of a provider match its profile. Other tabs may have changed it. */
  async function sync(profile: ProviderProfile) {
    const { store, models } = open();
    if (profile.kind === "builtin") {
      const provider = builtins.get(profile.id);
      if (!provider)
        throw invalid(
          `This host does not offer the built-in provider "${profile.id}"`,
        );
      if (models.getProvider(profile.id) !== provider)
        models.setProvider(provider);
      return;
    }
    const kind = endpointKind(profile);
    const listed =
      ((await store.settings.get(discovered(profile.id))) as
        | ModelProfile[]
        | undefined) ?? [];
    const signature = JSON.stringify([profile, listed]);
    if (registered.get(profile.id) === signature) return;
    // What the user entered wins over what the endpoint listed, field by field.
    const merged = new Map<string, ModelProfile>();
    for (const model of profile.models) merged.set(model.id, model);
    for (const model of listed)
      merged.set(model.id, { ...model, ...merged.get(model.id) });
    models.setProvider(
      createProvider({
        id: profile.id,
        name: profile.name,
        baseUrl: profile.baseUrl,
        api: kind.streams,
        models: [...merged.values()].map((model) =>
          toModel(profile, kind, model),
        ),
        auth: {
          apiKey: {
            name: `${profile.name} API key`,
            async resolve({ credential }) {
              return {
                auth: { apiKey: credential?.key || NO_KEY },
                source: credential?.key ? "stored credential" : "no key",
              };
            },
          },
        },
      }),
    );
    registered.set(profile.id, signature);
  }

  async function bind(ref: ModelRef): Promise<PiModelBinding> {
    await sync(await load(ref.providerId));
    const model = open().models.getModel(ref.providerId, ref.modelId);
    if (!model)
      throw new HarnessError(
        "MODEL_NOT_FOUND",
        `Provider "${ref.providerId}" has no model "${ref.modelId}"`,
      );
    return {
      model,
      streamFn,
      ref: { providerId: ref.providerId, modelId: ref.modelId },
      redact: (message) => redact(ref.providerId, message),
    };
  }

  async function getDefaultModel() {
    const chosen = await open().store.settings.get(DEFAULT_MODEL);
    return isModelRef(chosen) ? chosen : null;
  }

  async function apiKey(providerId: string) {
    const credential = await open().vault.read(providerId);
    return credential?.type === "api_key" ? credential.key : undefined;
  }

  /** A provider's own words help, but a key it echoes back must not travel further. */
  async function redact(providerId: string, message: string) {
    const key = await apiKey(providerId);
    return key && key.length >= 6 ? message.split(key).join("[key]") : message;
  }

  /** Ask an endpoint for its models and keep the answer. */
  async function discover(
    profile: ProviderProfile,
    via: typeof fetch,
    signal: AbortSignal,
  ) {
    const listed = await endpointKind(profile).listModels({
      baseUrl: profile.baseUrl ?? "",
      apiKey: await apiKey(profile.id),
      headers: profile.headers ?? {},
      fetch: via,
      signal,
    });
    await open().store.settings.set(discovered(profile.id), listed);
  }

  function normalize(profile: ProviderProfile): ProviderProfile {
    const { id, name } = profile;
    if (profile.kind === "builtin") {
      if (profile.builtin !== id)
        throw invalid("A built-in provider's id must be its `builtin` id");
      if (!builtins.has(id))
        throw invalid(`This host does not offer the built-in provider "${id}"`);
      // A built-in provider brings its own address and catalog.
      return {
        id,
        name: name.trim(),
        kind: "builtin",
        builtin: id,
        models: [],
      };
    }
    endpointKind(profile);
    let url: URL;
    try {
      url = new URL(profile.baseUrl ?? "");
    } catch {
      throw invalid("The base URL is not a valid URL");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw invalid("The base URL must start with https:// or http://");
    if (url.username || url.password)
      throw invalid("Store the key as the credential, not in the base URL");
    if (url.search || url.hash)
      throw invalid("The base URL cannot have a query or a fragment");
    const headers = Object.entries(profile.headers ?? {});
    const secret = headers.find(([header]) =>
      SECRET_HEADERS.includes(header.toLowerCase()),
    );
    if (secret)
      throw invalid(
        `The "${secret[0]}" header carries a secret. Store the key as the credential instead`,
      );
    const unique = new Map(profile.models.map((model) => [model.id, model]));
    return {
      id,
      name: name.trim(),
      kind: profile.kind,
      baseUrl: url.href.replace(/\/+$/, ""),
      ...(headers.length > 0 ? { headers: Object.fromEntries(headers) } : {}),
      models: [...unique.values()],
    };
  }

  async function info(profiles: ProviderProfile[]): Promise<ProviderInfo[]> {
    const stored = new Map(
      (await open().vault.list()).map((entry) => [
        entry.providerId,
        entry.type,
      ]),
    );
    return profiles.map((profile) => {
      const type = stored.get(profile.id);
      return {
        ...profile,
        credential: type ? { configured: true, type } : { configured: false },
      };
    });
  }

  const profiles = async () =>
    (await open().store.providers.entries())
      .map(([, profile]) => profile)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  /** What a user may add: the endpoint kinds in the order given, then the built-in providers. */
  const providerKinds: readonly ProviderKind[] = [
    ...kinds.keys(),
    ...(builtins.size > 0 ? (["builtin"] as const) : []),
  ];

  return {
    /**
     * The kinds of provider a user may add here: every entry of `kinds`, in
     * order, then `"builtin"` when `builtins` has an entry. The host reports
     * them in its answer to `hello`.
     */
    providerKinds,
    /**
     * Called by the host this registry is given to. The registry keeps its
     * data in that host's store, unless it was created with a store of its
     * own, and asks that host whether a URL can be reached, unless it was
     * created with `canReach`. The parameter has the shape of
     * `HostEnvironment` in `@pi-web-harness/runtime-host`.
     */
    attach(environment: {
      store: Store;
      canReach?: (url: string) => boolean | Promise<boolean>;
    }) {
      if (!options.store && host && host.store !== environment.store)
        // Its data would be split between two databases, and nothing would say so.
        throw new HarnessError(
          "INVALID_OPTIONS",
          "This provider registry is already given to a host with another store. Create one registry per host, or pass `store`",
        );
      host ??= environment;
    },

    async resolve(
      ref: ModelRef | undefined,
      signal: AbortSignal,
    ): Promise<PiModelBinding> {
      signal.throwIfAborted();
      if (ref) return bind(ref);
      const chosen = await getDefaultModel();
      if (chosen) {
        try {
          return await bind(chosen);
        } catch (error) {
          // A default that no longer exists counts as none.
          if (
            !(error instanceof HarnessError) ||
            !["PROVIDER_NOT_FOUND", "MODEL_NOT_FOUND"].includes(error.code)
          )
            throw error;
        }
      }
      if (options.fallback) return options.fallback;
      throw new HarnessError(
        "MODEL_REQUIRED",
        "No model is selected. Add a provider and choose a default model",
      );
    },

    async listProviders(): Promise<ProviderInfo[]> {
      return info(await profiles());
    },

    async putProvider(profile: ProviderProfile): Promise<ProviderInfo> {
      const { store } = open();
      const next = normalize(profile);
      const previous = await store.providers.get(next.id);
      // A list that came from another address says nothing about this one.
      if (previous?.baseUrl !== next.baseUrl || previous?.kind !== next.kind)
        await store.settings.delete(discovered(next.id));
      await store.providers.set(next.id, next);
      return (await info([next]))[0];
    },

    async deleteProvider(providerId: string) {
      const { store, vault, models } = open();
      await store.providers.delete(providerId);
      await vault.delete(providerId);
      await store.settings.delete(discovered(providerId));
      const chosen = await getDefaultModel();
      if (chosen?.providerId === providerId)
        await store.settings.delete(DEFAULT_MODEL);
      registered.delete(providerId);
      // A built-in provider object is shared with pi-ai's catalog. Only profiles built here are dropped.
      if (!builtins.has(providerId)) models.deleteProvider(providerId);
    },

    async setCredential(providerId: string, key: string) {
      await load(providerId);
      await open().vault.modify(providerId, async () => ({
        type: "api_key",
        key: key.trim(),
      }));
    },

    async clearCredential(providerId: string) {
      await open().vault.delete(providerId);
    },

    /**
     * Check that a provider can be used from here. With a model the test is a
     * real completion of a few tokens. Without one the endpoint is asked for
     * its models, and a successful answer is kept as the provider's model list.
     */
    async testProvider(
      providerId: string,
      modelId: string | undefined,
      signal: AbortSignal,
    ): Promise<ProbeResult> {
      signal.throwIfAborted();
      const { models } = open();
      const profile = await load(providerId);
      await sync(profile);
      // A built-in provider has no listing to ask for, so its first model stands in.
      const target =
        modelId ??
        (profile.kind === "builtin"
          ? models.getModels(providerId)[0]?.id
          : undefined);
      const model = target
        ? (await bind({ providerId, modelId: target })).model
        : undefined;
      const seconds = (options.probeTimeoutMs ?? 20_000) / 1000;
      const timeout = AbortSignal.timeout(seconds * 1000);
      const within = AbortSignal.any([signal, timeout]);
      const { fetch: observed, seen } = observe(request);
      // Watched until the verdict: the browser reports a violation after the request has failed.
      const policy = watchPolicyViolations();
      try {
        const started = performance.now();
        let failure: string | undefined;
        let unusable = false;
        try {
          if (model) {
            const reply = await models.completeSimple(
              model,
              {
                messages: [
                  { role: "user", content: "Hi", timestamp: Date.now() },
                ],
              },
              { maxTokens: 16, maxRetries: 0, signal: within, fetch: observed },
            );
            if (reply.stopReason === "error" || reply.stopReason === "aborted")
              failure = reply.errorMessage ?? "The request failed";
            else if (
              reply.content.length === 0 &&
              reply.usage.totalTokens === 0
            ) {
              failure = "The endpoint answered, but not with a completion";
              unusable = true;
            }
          } else {
            await discover(profile, observed, within);
          }
        } catch (error) {
          if (error instanceof HarnessError) throw error;
          failure = reason(error);
          // A listing that arrived and could not be read is the wrong API, whatever its status.
          unusable = !model && seen.status !== undefined && seen.status < 400;
        }
        signal.throwIfAborted();
        if (failure === undefined)
          return {
            ok: true,
            latencyMs: Math.round(performance.now() - started),
          };
        const origin = seen.url ? new URL(seen.url).origin : profile.baseUrl;
        if (timeout.aborted)
          return {
            ok: false,
            reason: "unreachable",
            detail: `No answer from ${origin} within ${seconds} seconds`,
          };
        const detail = (
          await redact(providerId, failure).catch(
            () => "The model provider reported an error",
          )
        ).slice(0, 400);
        if (unusable)
          return {
            ok: false,
            reason: "bad_response",
            ...(seen.status === undefined ? {} : { status: seen.status }),
            detail,
          };
        return await classify({
          seen,
          detail,
          model: model !== undefined,
          blocked: policy.blocked,
          fetch: request,
          canReach: options.canReach ?? host?.canReach,
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
      } finally {
        policy.stop();
      }
    },

    async listModels(
      providerId: string | undefined,
      refresh: boolean,
      signal: AbortSignal,
    ): Promise<ModelInfo[]> {
      const { models } = open();
      const chosen = await getDefaultModel();
      const listed: ModelInfo[] = [];
      for (const profile of providerId
        ? [await load(providerId)]
        : await profiles()) {
        // Asked for one provider, the caller hears what went wrong with it.
        // Asked for all, each answers with what is known about it.
        try {
          if (refresh && profile.kind !== "builtin")
            await discover(profile, request, signal);
        } catch (error) {
          if (providerId)
            throw error instanceof HarnessError
              ? error
              : new HarnessError(
                  "MODEL_LIST_FAILED",
                  `Could not list the models of "${profile.name}": ${reason(error)}`,
                );
        }
        try {
          await sync(profile);
        } catch (error) {
          if (providerId) throw error;
          continue;
        }
        for (const model of models.getModels(profile.id))
          listed.push({
            providerId: profile.id,
            id: model.id,
            name: model.name,
            contextWindow: model.contextWindow,
            maxTokens: model.maxTokens,
            input: model.input,
            reasoning: model.reasoning,
            isDefault:
              chosen?.providerId === profile.id && chosen.modelId === model.id,
          });
      }
      return listed;
    },

    getDefaultModel,

    async setDefaultModel(model: ModelRef | null) {
      const { store } = open();
      if (!model) {
        await store.settings.delete(DEFAULT_MODEL);
        return;
      }
      const { ref } = await bind(model);
      await store.settings.set(DEFAULT_MODEL, ref);
    },
  };
}
