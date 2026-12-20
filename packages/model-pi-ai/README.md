# @pi-web-harness/model-pi-ai

Model access for a runtime host: a registry of providers the user configures,
bindings for a model you configure yourself, and an offline demo model.

## Providers the user adds

```ts
import { createProviderRegistry } from "@pi-web-harness/model-pi-ai";
import { openAICompatible } from "@pi-web-harness/model-pi-ai/openai-compatible";

const models = createProviderRegistry({ kinds: [openAICompatible] });

// Or startExtensionHost, startSharedWorkerHost, createRuntimeHost.
createWebHarness({ databaseName: "my-app-agent", models, tools });
```

The registry resolves a model for each run and each task, and backs the
`client.providers` and `client.models` API. Profiles live in the store of the
host it is given to, unless you pass a `store` of its own. Without one, every
method rejects with `INVALID_OPTIONS` until a host has it. Such a registry
serves one database, so a second host with another store is refused: create
one registry per host. Keys are sealed in the store's credential vault and
reach pi-ai through its own auth path, so no method returns one. In an
extension the host tells the registry which endpoints its permissions reach.

| Option           | Purpose                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `store`          | Holds profiles, sealed keys and the default model. Default: the host's.      |
| `kinds`          | The endpoint kinds users may add by URL                                      |
| `builtins`       | pi-ai provider factories users may enable by id, such as `openaiProvider`    |
| `fallback`       | A binding that runs while the user has chosen no default model               |
| `fetch`          | Replaces `fetch` for every provider request, for an application with a relay |
| `canReach`       | Whether a URL may be called. Default: the host's `canReach`.                 |
| `passphrase`     | Derives the vault's key from a passphrase instead of storing one             |
| `probeTimeoutMs` | How long a connection test may take. Default 20 seconds.                     |

| Entry point                                        | Brings                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| `@pi-web-harness/model-pi-ai`                      | The registry, `createPiModel`, `createDemoModel`                       |
| `@pi-web-harness/model-pi-ai/openai-compatible`    | `openAICompatible`: endpoints that speak OpenAI's Chat Completions API |
| `@pi-web-harness/model-pi-ai/anthropic-compatible` | `anthropicCompatible`: endpoints that speak Anthropic's Messages API   |
| `@pi-web-harness/model-pi-ai/openai-responses`     | `openAIResponses`: endpoints that speak OpenAI's Responses API         |
| `@pi-web-harness/model-pi-ai/azure-openai`         | `azureOpenAI`: the Responses API of an Azure OpenAI resource           |

A kind is imported only where it is used, so a bundle carries the API
implementations of the kinds it lists and no others. In a page each one loads on
first use. An extension service worker cannot do that and includes them. The
host reports the kinds to its clients, and the chat's settings offer them.

**OpenAI's Responses API** takes the same base URL as Chat Completions, such as
`https://api.openai.com/v1`. A reasoning model's reasoning comes back sealed
and goes with the next step of a run, which Chat Completions drops, and some
models are offered only there. Nothing is stored with the provider: each
request carries the conversation, as with the other kinds.

**Azure OpenAI** takes the resource's endpoint, such as
`https://my-resource.openai.azure.com`, which becomes `…/openai/v1`. Another
address, such as a gateway in front of the resource, is used as it is. The key
goes in the `api-key` header. A model id is a deployment name, which the user
enters: Azure lists the models a resource could deploy, not the deployments it
has, so a connection test without a model checks the address and the key and
adds no models.

What an endpoint's model list says about a model is kept with the list: its
context window, its output limit, whether it reads images and whether it
reasons. OpenAI's own list says none of it. OpenRouter, Anthropic, Groq,
Mistral, vLLM and gateways that use LiteLLM's field names say some;
[the compatibility page](../../docs/compatibility.md#what-a-model-list-says)
has which fields are read. What the profile sets for a model wins, field by
field. A model nobody says anything about gets a context window of 128,000
tokens, an output limit of 4,096, text input only and no reasoning. Set
`contextWindow`, `maxTokens`, `input` and `reasoning` on a model in the profile
to change them.

A model is asked to reason, when a run or a task names a level, only if its
profile or the endpoint's list says `reasoning: true`. A model the user adds by
id says `false` until they mark it. An OpenAI-compatible model is then sent
`reasoning_effort`, and an Anthropic-compatible one a `thinking` budget, as
pi-ai maps the level. The table is in
[the architecture](../../docs/architecture.md#85-reasoning).

## A model you configure

```ts
import { createDemoModel, createPiModel } from "@pi-web-harness/model-pi-ai";

// From a pi-ai Models collection that you configured:
const binding = createPiModel(models, "provider-id", "model-id");

// Or an offline, deterministic model for demos and tests:
const demo = createDemoModel();

createRuntimeHost({ ...binding, tools });
```

`createPiModel` returns the `model` and `streamFn` a host needs. The endpoint,
the wire API and the credentials are all configured on the pi-ai `Models`
collection. Use it for a gateway that hands out short-lived tokens.

`createDemoModel` needs no network. It calls the first registered tool, then
quotes the result.

This is the only package that imports `pi-ai`. The root
[README](../../README.md#connecting-a-model) shows both setups in an
application.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md#8-models) for how model access works.
