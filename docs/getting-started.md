# Getting Started

## Install & Launch

Voidcast is an **Electron desktop app**. Install the packaged build for your platform and launch it; the renderer loads the chat screen (`Screen = 'chat'` from `electron-app/src/types/voidcast.ts`).

Packaged builds are published on [Releases](https://github.com/boromanx386/Voidcast/releases):

| Platform | Artifact | How to install |
|---|---|---|
| Windows 10/11 (x64) | `Voidcast_x.y.z_Setup.exe` | Run the installer |
| Linux (x64) | `Voidcast_x.y.z.AppImage` | `chmod +x` then run it — supports auto-update |
| Linux (x64) | `Voidcast_x.y.z.deb` | `sudo apt install ./Voidcast_x.y.z.deb` — updates are manual |

Both packages bundle the Python tools server (port **8765**), so no Python setup is needed.

- First launch opens a fresh chat session with an empty composer and the **Sessions** sidebar.

## First Chat

Until a model can answer, a new chat shows a **Connect a model to start** card instead of the greeting (`ChatSetupCard.tsx`, logic in `electron-app/src/lib/chatSetup.ts`). It names what is missing and offers:

- an **OpenRouter API key** field (or the key of whichever cloud provider is selected), with a link to get one — saving it selects that provider;
- **Ollama** on this machine: if it is running, pick one of its installed models; if not, how to install it and **Check again**. Voidcast never picks an Ollama model for you;
- a link to **Options → General** for the other providers.

Once a model is connected, a new install shows a short **Finish setting up** checklist above the greeting (`ChatSetupGuide.tsx`, logic in `electron-app/src/lib/setupGuide.ts`). One step at a time, each with **Skip**, and **Hide guide** closes it for good:

1. **Images you attach** — the app checks whether the main model can see images (OpenRouter reports it per model, Ollama through `/api/show`; other providers ask you). If it can, the vision sub-agent stays off and pictures go straight to it. If not, you can pick a helper model that describes images for it (Options → Sub).
2. **Image and music generation** — offered when you have an OpenRouter or Runware key; it picks which one the agent uses and its image and music models (the same lists as Options → Media), or turns the tools off. Without either key it points to Options → General.
3. **Voice** — read aloud (OpenRouter or Runware, by the keys you have) and dictation (offline Whistle, or OpenRouter Whisper).

Everything it sets stays editable in Options. Installs updated from a version without the checklist never see it.

Then:

1. Type a message in the composer at the bottom of the chat screen and press **Send** (or `Ctrl+Enter`).
2. The assistant reply renders as markdown in the message list. TTS auto-voice and STT input are available when enabled (see [chat.md](chat.md) and the TTS options tab).
3. Use the mode button in the composer to switch **Agent / Team / Plan** (cycle with `Shift+Tab`).  
   - **Multi-chat:** you can leave one chat running and open another — see [multi-chat-and-team.md](multi-chat-and-team.md).  
   - **Team workers:** for multi-file work, enable Options → SUB → coding sub-agent, set a coding project path, pick **Team**.
4. New chat: **Ctrl+N** or the **New chat** button in the sidebar.

## Picking a Provider

Open **Options** (gear icon in the header) → **LLM** tab. `llmProvider` is one of:

| value | What it is | Setup |
|---|---|---|
| `openrouter` | Cloud routing hub, default `https://openrouter.ai/api/v1`, model `openrouter/free` (default provider) | OpenRouter API key |
| `ollama` | Ollama endpoint `http://localhost:11434` — models on your own machine, or Ollama's hosted models | Install [Ollama](https://ollama.com), `ollama pull <model>`, then pick the model — no API key for local models |
| `nvidia` | NVIDIA NIM cloud, default `https://integrate.api.nvidia.com/v1` | NVIDIA API key — free developer tier at [build.nvidia.com](https://build.nvidia.com), no subscription; free capacity is shared, so it is often slow |
| `deepseek` | DeepSeek API, default `https://api.deepseek.com`, model `deepseek-v4-pro` | DeepSeek API key |
| `opencode-go` | OpenCode Go (OpenAI-compatible), default `https://opencode.ai/zen/go/v1`, model `deepseek-v4-pro` | OpenCode Go API key |
| `custom` | Any endpoint you type in — OpenAI or Anthropic directly, LM Studio, vLLM, llama.cpp, Groq, … — over Chat Completions, Responses or Anthropic Messages | Base URL, model, and a key only if the endpoint wants one |

Provider default/model presets come from `electron-app/src/lib/cloudLlmPresets.ts`. The **chat system status** area lists the active provider and model; the model switcher popup (`ModelSwitcherPopup.tsx`) shows provider presets, Ollama model fetch, and pinned models (`pinnedModels`, stored as ids like `openrouter:openai/gpt-5.6-terra`).

### Creating API keys

- **OpenRouter**: https://openrouter.ai/keys — paste into **Options → General → CLOUD_API_KEYS** (or click **Manage models** in the model switcher and select a provider/model there).
- **NVIDIA**: https://build.nvidia.com — API key field `nvidiaApiKey`.
- **DeepSeek**: https://platform.deepseek.com/api_keys — `deepseekApiKey`.
- **Custom**: whatever the endpoint issues (for OpenAI, https://platform.openai.com/api-keys) — the profile's `apiKey`, entered next to the base URL in **Options → Agent**. Optional: local servers need none.
- **OpenCode Go**: https://opencode.ai — `opencodeGoApiKey`.

On desktop, cloud API keys are encrypted with the OS key store (Electron `safeStorage`) in `secrets.json` in `userData`.

## Using Ollama

Ollama is one provider among the six, not the identity of the app: Voidcast is BYOK first — the accounts and keys you already pay for come first, so the default provider is OpenRouter. Ollama also serves hosted models on its own Cloud plans; that billing is Ollama's, never Voidcast's.

- Default `ollamaBaseUrl` is `http://localhost:11434`. When a local Ollama refuses the connection, the request fails at once with "Can't reach Ollama at …" instead of retrying; a remote one is still retried with backoff.
- **Plain HTTP to a non-loopback host is blocked by CSP**: the renderer's `connect-src` allows `https:`/`wss:` plus loopback `http:`/`ws:` only. A LAN Ollama at `http://192.168.x.x:11434` needs its origin added to `index.html` to work.
- `ollamaModel` starts empty: choose one of the models Ollama has installed. A chat turn with no model refuses with a message saying so. The model list is fetched from `/api/tags` in `electron-app/src/lib/ollama.ts`.
- Ollama-specific LLM options: `llmTemperature`, `llmNumCtx` (`options.num_ctx`), `llmThinkLevel` (`think`), and `llmSystemPrompt`.
- OpenRouter/NVIDIA reasoning appears in the UI when `llmThinkLevel` is not `off`.

## Using your own server or a direct API (Custom)

The `custom` provider points the app at any endpoint you type in, in whichever of the three wire formats it speaks (see below). It replaced the old `openai` provider: OpenAI directly is just `https://api.openai.com/v1` here, and an install that had OpenAI set up moves over on its own — base URL, key and model carry across. It is also the supported path for self-hosted inference — no gateway, no OpenAI account, no Voidcast account.

| Server | Typical base URL |
|---|---|
| vLLM | `http://localhost:8000/v1` |
| llama.cpp (`llama-server`) | `http://localhost:8080/v1` |
| Ollama, OpenAI-compatible route | `http://localhost:11434/v1` |
| TGI / SGLang / LM Studio / llama-cpp-python | their own `/v1` address |
| OpenAI | `https://api.openai.com/v1` (Chat Completions or Responses) |
| Anthropic | `https://api.anthropic.com/v1` (Messages) |

In **Options → Agent**, open **LLM_PROVIDER** and choose **+ Add provider…**. Pick a template (LM Studio, Ollama's OpenAI route, llama.cpp, vLLM, OpenAI, Anthropic, Google Gemini, Groq, Mistral, xAI, Together AI or Other) to fill in the base URL and format, give it a name, add a key if the endpoint wants one, and press **Test connection** to list its models. Added providers appear by name in the same list, and you can keep several. To edit one, pick it there: choose the **CUSTOM_API_FORMAT**, paste the root into **CUSTOM_BASE_URL** (up to and including `/v1`; Voidcast appends `/chat/completions`, `/responses` or `/messages`), and put the model id into **CUSTOM_MODEL** — **Load models** fills suggestions from the endpoint's `GET /models`, and any id can be typed, so a self-hosted `--served-model-name` works. **CUSTOM_CONTEXT_TOKENS** (default 128 000) is the window the CTX meter and auto-compress use: Voidcast cannot look it up for an arbitrary endpoint.

Custom requests go through the local tools server at `/api/custom-llm`, with the real base URL in an `x-voidcast-upstream` header. Servers without CORS headers therefore work, and so does a plain-HTTP server on another machine of your LAN: the renderer only ever talks to the loopback tools server. Voidcast also sends its volatile per-turn context merged onto the final user turn rather than as a trailing `system` message — which is exactly what local llama.cpp and Llama-3-style Jinja templates require.

A Custom sub-agent can use a different provider from the main chat: in **Options → Sub**, pick it under **CUSTOM_PROVIDER** (for example Groq for the main chat and a local LM Studio for coding). **Same as main chat** follows whichever provider the main chat has active.

## Three wire formats, not one

The app speaks three protocols, each with a real adapter in `electron-app/src/lib/`. **Custom** uses the one you pick; **OpenCode Go** picks one per model:

| Format | Endpoint | Adapter |
|---|---|---|
| OpenAI Chat Completions | `{base}/chat/completions` | `openrouter.ts` |
| Anthropic Messages | `{base}/messages` — sends `x-api-key` and `anthropic-version: 2023-06-01` | `anthropicMessages.ts` |
| OpenAI Responses | `{base}/responses` — flat `function_call` items, system prompt as `instructions`, cap via `max_output_tokens` | `openResponses.ts` |

This matters for **OpenCode Go**, whose models are spread across all three formats and which publishes no ids for the Responses-only ones: `openCodeGoApiStyle(model)` (`electron-app/src/lib/cloudLlmPresets.ts`) routes by model id, and when a model it sent to `/chat/completions` answers `ModelProtocolUnsupported`, the turn is replayed on `/responses` and then `/messages`, with the working format remembered for the rest of the session — one extra probe per model per app run, not per turn. Per-model table: [options/llm.md](options/llm.md).

Only the network loop lives in `openrouter.ts`. Anthropic requires `max_tokens` on every request, so that adapter sends 16 384 by default and steps down to 8 192 then 4 096 when a model rejects the cap.

OpenCode Go requests always go through the local tools server at `/api/opencode-go`, because Go sends no CORS headers. The upstream is the tools server's `OPENCODE_GO_BASE_URL` env variable (default `https://opencode.ai/zen/go`); there is no base URL field in Options for it.

## Where Settings Are Stored

All settings live in `electron-app/src/lib/settings.ts`:

- **Storage**: renderer `localStorage` under the key **`voidcast-settings-v1`** (`STORAGE_KEY`).
- **API keys** (`openrouterApiKey`, `nvidiaApiKey`, `deepseekApiKey`, `opencodeGoApiKey`, `runwareApiKey`, and each Custom profile's `apiKey` as `customProvider.<id>.apiKey`): on desktop they are kept out of `localStorage` and encrypted with Electron `safeStorage` (DPAPI on Windows, the Secret Service keyring on Linux) in `secrets.json` in `userData`, via `electron/main/secretStore.ts` and the sync `voidcast:secrets-*` IPC. Keys left in `localStorage` by older versions are moved there on load. On Linux without a keyring (`basic_text` backend) they stay in `localStorage` as before.
- **Load**: `loadSettings()` reads `localStorage`, merges over `defaults`, runs `normalizeAll` (llm, subAgent, tts, tools, pdf dir, ui theme, agent mode, runware, notification sounds), then `sanitizeDesktopServiceUrls`.
- **Save**: `saveSettings(s)` writes `JSON.stringify` to `localStorage` without the API keys, which go to the encrypted store only when they changed. If the store refuses a write, the keys stay in `localStorage` so they are never lost.
- **Defaults**: `export const defaults: AppSettings` (settings.ts). See [settings-reference.md](settings-reference.md) for every key.

The React state wrapper is `useAppSettings()` in `electron-app/src/hooks/useAppSettings.ts` (loads via `loadSettings`, persists via `saveSettings`).
