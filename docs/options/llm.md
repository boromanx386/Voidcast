# LLM Tab

> Grounded in `electron-app/src/components/options/LlmOptionsPanel.tsx` and `electron-app/src/lib/settings.ts`. All settings auto-save as you change them; see the README for agent-editable vs hidden fields.

<p align="center">
  <img src="https://raw.githubusercontent.com/boromanx386/Voidcast/main/demos/voidcast-options-llm.png" width="720" alt="Options → Agent tab"/>
</p>
<p align="center"><em>Options → Agent.</em></p>

## Provider selector (`llmProvider`)

Type: `LlmProvider = 'ollama' | 'openrouter' | 'nvidia' | 'deepseek' | 'custom' | 'opencode-go'`
Default: `'openrouter'`

The active provider determines which provider-specific group of fields is shown and used for chat completion requests.

## Per-provider settings

### Ollama
One provider among the others: models on your own machine, or Ollama's hosted models (billed by Ollama, never by Voidcast). The default provider is OpenRouter.
- `ollamaBaseUrl` — default `http://localhost:11434`; on desktop a local proxy may be used.
- **CSP note:** the renderer's `connect-src` allows `https:`/`wss:` plus loopback `http:`/`ws:` only, so an Ollama server reached over plain HTTP at a **non-loopback** address (e.g. `http://192.168.1.50:11434`) is blocked until that origin is added to `index.html`.
- `ollamaModel` — default empty: Voidcast does not pick a model for you, and a chat turn without one is refused. A **Refresh/load models** button populates this from the Ollama server (`loadModels`, `ollamaModels`, `modelsLoading`, `modelsError`); you can also type a custom model id.

### Live model lists (OpenRouter, OpenCode Go)

The OpenRouter and OpenCode Go model pickers (Options → Agent and Options → Sub) show one list, A–Z by name: the curated presets plus every other model the provider's own catalog lists. A model the catalog lists is named as the catalog names it (OpenRouter: `Vendor: Model (ctx)`), so the order is consistent; a preset the catalog does not list keeps its hand-written label. New upstream models show up without a Voidcast update.

- **Sources** — OpenRouter `GET {openrouterBaseUrl}/models` (public, no key), filtered to models that answer in text and accept tools, since the rest cannot run the agent loop. OpenCode Go `GET /zen/go/v1/models` through the tools server (no CORS upstream); the tools server lets that one public route through without a key. Go models are kept only if their catalog `api` is chat-completions, messages or responses — embeddings, decision models and Google-only APIs are dropped.
- **Cache** — one shared list per provider in `localStorage` (`voidcast.liveModels.v1.<provider>`), refetched when older than 24 hours or on **↻** under the picker. If the fetch fails the last list (or just the presets) stays, and the line under the picker says so.
- **Search** — the model id field below the picker suggests ids from the whole list as you type.
- **Context window** — a model the live catalog lists gets its window from there (`source: 'live_catalog'`, shown as *provider model list*), after the hand-set overrides and before the name heuristics.
- `electron-app/src/lib/liveModels.ts` (fetch, parse, cache) and `electron-app/src/hooks/useProviderModels.ts` (picker hook). `npm run check:models` still curates the presets, which are the offline fallback.

### OpenRouter (cloud)
- `openrouterBaseUrl` — default `https://openrouter.ai/api/v1`
- `openrouterApiKey` — stored locally (hidden from the agent)
- `openrouterModel` — default `'openrouter/free'`; OpenRouter is the default `llmProvider`

One key for 300+ models (Claude, GPT, Gemini, DeepSeek, Llama, Qwen...), plus optional image models and TTS. OpenRouter can also serve the same model from several upstream providers, and Voidcast exposes that routing directly:

- **Pin the provider per model** — `openrouterProviderOnly` (string slug, e.g. `'anthropic'`, `'openai'`, `'deepinfra'`) is the lock for the **currently selected model**. When set, requests use `provider.only` and never fall back to another provider; leave it empty for OpenRouter's default load balancing.
- **Remembered per model** — `openrouterProviderByModel` (`Record<string, string>`) stores a lock **per model id**. Selecting a model that has a saved lock restores it into `openrouterProviderOnly`; editing the lock updates both.
- **LIST ALL** — queries OpenRouter for every provider serving the selected model and renders a table: **provider (with the tag variant, e.g. `fp8/flex`) · QUANT · IN/OUT price (per 1M) · CACHE HIT price (per 1M) · recent uptime**. Click a row to apply that provider as the current model's lock.
- **Sticky routing for upstream cache** — each chat sends a stable `session_id`, so OpenRouter keeps routing the conversation to the same upstream provider and that provider's prompt cache stays warm. Cache-friendly prompt ordering (a byte-identical system prompt + history prefix, with volatile context on the final user turn) is **not** OpenRouter-specific: it holds for **every** provider, and cached-token counts are read back from Ollama, OpenAI-style endpoints, DeepSeek and OpenRouter alike. See [../chat.md](../chat.md).
- **Pinned models** — `pinnedModels` (`string[]`). Provider-specific ids like `'openrouter:anthropic/claude-sonnet-5'` or `'openrouter:openai/gpt-5.6-sol'`. Pinned models appear as quick-select chips in the panel (and in the chat model picker); toggle a pin on/off per candidate model.

<p align="center">
  <img src="https://raw.githubusercontent.com/boromanx386/Voidcast/main/demos/voidcast-options-openrouter.png" width="720" alt="Agent tab with OpenRouter selected — model, provider lock and the LIST ALL provider table"/>
</p>
<p align="center"><em>OpenRouter in the Agent tab: <code>OPENROUTER_PROVIDER</code> locked to one upstream, with <b>LIST ALL</b> showing every provider for the model.</em></p>

### NVIDIA
NVIDIA's free developer tier: no subscription and no paid plan to buy, so there is nothing to cancel or upgrade. It is also the slowest of the cloud providers in practice — free capacity is shared, so throughput varies and large models can crawl. Third-party lists put the free tier at roughly 40 requests/minute, which is indicative, not a contract.
- `nvidiaBaseUrl` — default `https://integrate.api.nvidia.com/v1`. NVIDIA sends no CORS headers, so with this hosted address requests go through the local tools server at `/api/nvidia/v1`; any other address (a self-hosted NIM) is called directly.
- `nvidiaApiKey` — local key
- `nvidiaModel` — default `'nvidia/nemotron-3-ultra-550b-a55b'`

### DeepSeek
- `deepseekBaseUrl` — default `https://api.deepseek.com`
- `deepseekApiKey` — local key
- `deepseekModel` — default `'deepseek-v4-pro'`

### Custom
Any endpoint you type in, over the wire format you pick: OpenAI or Anthropic directly, a self-hosted server (vLLM `http://localhost:8000/v1`, llama.cpp `llama-server` `http://localhost:8080/v1`, LM Studio, TGI, SGLang, Ollama's own `/v1` route), or a gateway such as Groq. It replaced the OpenAI provider; saved OpenAI settings (base URL, key, model, pins, sub-agent provider) move to Custom on load.

Endpoints are stored as profiles in `customProviders` (`CustomProviderProfile[]`, never empty); `activeCustomProviderId` picks the one Custom uses. In Options → Agent, LLM_PROVIDER lists every profile by name under **Your providers**; picking one makes it active and shows its fields (name, API format, base URL, key, model, context). **+ Add provider…** opens a form with templates that fill in the base URL and API format — LM Studio (`http://localhost:1234/v1`), Ollama's OpenAI route (`http://localhost:11434/v1`), llama.cpp (`http://localhost:8080/v1`), vLLM (`http://localhost:8000/v1`), OpenAI, Anthropic (Messages), Google Gemini, Groq, Mistral, xAI, Together AI, or Other. **Test connection** lists the endpoint's models so you can pick one before adding. The first profile you add replaces the empty placeholder a fresh install starts with. **Remove** deletes a profile and its pins; the last profile cannot be removed. Sub-agent roles on that profile go back to following the active one, and the id is kept in `removedCustomProviderIds` so a chat that used one of its models runs on the current model instead of sending that model to another endpoint. The model switcher and the status bar show the profile name instead of "Custom". Each profile has:
- `id` — slug (`[a-z0-9-]`, never `:`); `'default'` for the single endpoint of settings saved before profiles existed, whose flat `custom*` fields move into it on load.
- `name` — display name (`'Custom'` for the migrated profile).
- `apiStyle` — `'chat-completions'` (default, `{base}/chat/completions`), `'responses'` (`{base}/responses`) or `'messages'` (Anthropic, `{base}/messages` with `x-api-key`). There is no probing between formats: an arbitrary server answers a path it lacks with anything from a 404 to a hang.
- `baseUrl` — default empty; the API root including `/v1`. A turn without one fails before any request.
- `apiKey` — optional (local servers need none); sent as `Authorization: Bearer` for the OpenAI formats and as `x-api-key` for Messages. Stored in the OS key store as `customProvider.<id>.apiKey` and hidden from the agent like the other keys.
- `model` — default empty; any id. **Load models** lists the endpoint's `GET /models` as suggestions.
- `contextTokens` — default `128_000`; the context window the CTX meter and auto-compress use (`source: 'custom_setting'`). An id-keyed table cannot know what a custom endpoint serves.
- Pins are `custom:<profileId>:<model>`, so the same model on two endpoints gets two pins. Pins from before profiles (`custom:<model>`, even with a `:` in the model such as `qwen:7b`) are rewritten to the `default` profile on load.
- Sub-agents set to Custom can each run on their own profile (Options → Sub → `*_CUSTOM_PROVIDER`, stored as `subAgent.customProviderId` / `subAgent.codingCustomProviderId`). Unset, they follow the active profile.
- Requests go through the tools server at `/api/custom-llm`, which forwards to the `x-voidcast-upstream` header, so endpoints without CORS work. With OpenAI itself on Chat Completions, tool turns still send `reasoning_effort: 'none'` (GPT-5.x rejects tools otherwise); other endpoints get `reasoning_effort` only when THINKING_LEVEL asks for one.

### OpenCode Go
- `opencodeGoBaseUrl` — kept in settings but not used and not shown in Options: OpenCode Go sends no CORS headers, so every request goes through the tools server at `/api/opencode-go`, which forwards to `OPENCODE_GO_BASE_URL` (env, default `https://opencode.ai/zen/go`)
- `opencodeGoApiKey` — local key
- `opencodeGoModel` — default `'deepseek-v4-pro'`
- Voidcast sends a stable `x-opencode-session` header for each chat so OpenCode Go can route and cache the conversation correctly.

#### Three wire formats (`openCodeGoApiStyle`)

OpenCode Go serves its models over more than one protocol, and `openCodeGoApiStyle(model)` (`electron-app/src/lib/cloudLlmPresets.ts`) picks the endpoint per model — it is not a setting. In order: a format a real request proved this run, then the `api` the live Go catalog names for the model (`setOpenCodeGoCatalogStyles`), then the static lists below:

| Style | Endpoint | Models |
| --- | --- | --- |
| `openai-chat` | `{base}/chat/completions` | the default — DeepSeek V4, Kimi, GLM, MiMo, LongCat, Step, … |
| `anthropic-messages` | `{base}/messages` | `claude-haiku-5-5`, `minimax-m3`, `minimax-m2.7`, `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-plus` |
| `opencode-responses` | `{base}/responses` | the Contributor tier — `grok-4.6`, `grok-4.7`, `muse-spark-1.2-contributor`, `muse-spark-1.3-contributor`, `gpt-5.6-luna`, `gpt-6-luna` |

- **Responses is a real adapter, not a shim.** `electron-app/src/lib/openResponses.ts` flattens Voidcast's internal OpenAI-shaped history into Responses `input` items: tools are flat (`{type:'function', name, parameters}`), an assistant tool call is its own `function_call` item whose result is a `function_call_output` linked by `call_id` (there is no `role: 'tool'`), the system prompt is `instructions`, and the output cap is `max_output_tokens` — default 16 384, stepping down to 8 192 then 4 096 if a model rejects the cap with a 400. Responses SSE events are folded back into the same tool-call/usage shapes the chat-completions parser produces, so the rest of the app never sees a difference. Only the network loop differs: it lives in `openrouter.ts`.
- **Routing is by catalog, then family, with a runtime fallback.** The live catalog names each model's API, so a new model routes right on its first turn. Without a catalog (offline, first run before the fetch) the static rules match families (`grok*`, `muse-spark*`, `gpt-<ver>-luna`) plus explicit per-id pins. If a model the rules do not know answers `/chat/completions` with `ModelProtocolUnsupported`, the turn is replayed on the format that worked and `rememberOpenCodeGoApiStyle` caches it for the rest of the session (in-memory on purpose: one extra probe per model per run, never a stale hint across restarts).
- **Contributor models are paste-in.** They are not preset entries — put the slug from the Go dashboard into the custom model field and the API style routes it to `{base}/responses`. `npm run check:models --apply` resolves the endpoint per model from models.dev, suggests the right ones and can write pins into `OPENCODE_GO_RESPONSES_MODELS`.
- **The routing keys off the OpenCode Go URL.** `isOpenCodeGoApi()` (`electron-app/src/lib/openrouter.ts`) accepts `…/opencode.ai/zen/go…` or the local proxy path `/api/opencode-go`. Since chat always uses the proxy path, all three formats work; a self-hosted gateway goes in the tools server's `OPENCODE_GO_BASE_URL`.


## Generation/context defaults

- `llmTemperature` (`number`, default `0.8`) — sent as `options.temperature` to Ollama.
- `llmNumCtx` (`number`, default `100_000`) — Ollama `options.num_ctx`, the context window size in tokens.
- `contextAutoCompress` (`boolean`, default `true`) — auto-run context compression when prompt usage reaches ~90% of the model context limit. Also toggled from the chat footer **CTX** popup; **COMPRESS NOW** there works anytime regardless of this setting.
- `longMemoryDefaultEnabled` (`boolean`, default `true`) — default for new chats: whether to include long-term memory retrieval.

## Think level (`llmThinkLevel`)

Type: `LlmThinkLevel = 'off' | 'low' | 'medium' | 'high' | 'max' | 'on'`, default `'on'`.

`max` is offered only when the provider is a Custom endpoint set to the Messages (Anthropic) format, and is sent there as `output_config.effort: "max"`. Every other provider, including OpenCode Go's Messages models, receives it as `high`, so a chat left on `max` keeps working after a provider switch.

Thinking-capable models default to thinking unless `think: false` is sent; OpenRouter/NVIDIA reasoning is shown in the UI when the level is not `off`.

This is the **default**. Each chat can override it from the think-level menu in the composer; a chat left on *Default* follows this value.

## System prompt (`llmSystemPrompt`)

Default is a short neutral “Void” prompt that only sets tone — operating rules live in the app's harness core, so put your own always-on preferences here (language, tone, answer length). Long-term memory is also sent every turn, but it is capped at 4000 characters, so keep rules that must never be dropped here. Settings still holding the old long default text are moved to the new one on load; an edited prompt is kept. The text you type here is sent as the `<persona>` section of the system message, after the app's fixed `<harness_core>` rules (which always come first and take precedence over the persona).

The agent **cannot** change this field, or any other setting: there is no settings tool. Web, MCP and file content flows into the context, and a self-editable system prompt would let injected text persist into every future chat. Edit it here. API keys are hidden from the agent (`AGENT_HIDDEN_SETTINGS_FIELDS`).
