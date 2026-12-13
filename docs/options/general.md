# General Tab

> Grounded in `electron-app/src/components/options/GeneralOptionsPanel.tsx` and `electron-app/src/lib/settings.ts`.

<p align="center">
  <img src="https://raw.githubusercontent.com/boromanx386/Voidcast/main/demos/voidcast-options-general.png" width="720" alt="Options → General tab"/>
</p>
<p align="center"><em>Options → General.</em></p>

## Interface Theme

- **Field:** `uiTheme`
- **Type:** `UiTheme` (`'dystopian' | 'minimal' | 'matrix' | 'light' | 'blood-moon' | 'obsidian' | 'terminal' | 'pixel'`)
- **Default:** `'obsidian'`

Selects the visual chrome of the app. The `dystopian` and `matrix` themes also enable ambient effects (CRT overlay, particles, or matrix rain) behind the settings screen. `pixel` matches the website's pixel-art look: square notched frames, pixel fonts for labels and headings, no glow.

## Cloud API Keys (`CloudApiKeysSection`)

All cloud API keys are stored locally on this device (device storage in the desktop app, encrypted with the OS key store).

Pick a provider chip to edit its key. A filled green dot means a key is already set.

| Provider | Setting field | Placeholder / where to get it |
| --- | --- | --- |
| OpenRouter | `openrouterApiKey` | `sk-or-v1-...` — https://openrouter.ai/keys |
| DeepSeek | `deepseekApiKey` | `sk-...` — https://platform.deepseek.com/api_keys |
| NVIDIA | `nvidiaApiKey` | `nvapi-...` — https://build.nvidia.com/ |
| OpenCode Go | `opencodeGoApiKey` | `sk-...` — https://opencode.ai/auth |
| Runware | `runwareApiKey` | `rw_...` — https://runware.ai/ |

These keys are in `AGENT_HIDDEN_SETTINGS_FIELDS` in `settings.ts` — the agent never sees them.

## Chat & Updates

- **Auto-save chat** — `autoSaveChat` (`boolean`, default `true`). When enabled, chat sessions are saved automatically. When off, a manual save button appears in the chat UI.
- **Auto-update** — `autoUpdate` (`boolean`, default `false`, desktop only). If enabled, the app checks for updates automatically on startup. You can also run a manual “Check for updates…” from this panel; update status/download availability is reported via the desktop updater bridge.

## Notification Sounds

- **Enable sounds** — `notificationSoundsEnabled` (`boolean`, default `true`). Plays user-selected sounds on chat events.
- **Volume** — `notificationSoundVolume` (`number`, 0–1, default `0.8`). Output volume for chat notification sounds.
- **Pick sound files** — two kinds exist: `'reply'` and `'error'` (`NotificationSoundKind`). Each kind can have a custom audio file attached (files are validated with `looksLikeAudioFile` and limited to `MAX_NOTIFICATION_SOUND_BYTES`; saved via `saveNotificationSound`). A preview button plays the sound at the current volume.

The sounds are stored independently from `AppSettings` (see `electron-app/src/lib/notificationSoundStorage.ts`).

## Long-Term Memory

Meant for simple, lasting facts about you that every chat should know: what to call you, your answer language, the tools and stack you use daily, how you like answers. Rules for one codebase belong in that project's `AGENTS.md`, not here. The panel says this above the toggle.

- **Use long memory in active chat** — `activeSessionUseLongMemory` (chat-level toggle, not part of `AppSettings`; backed by `useLongMemoryInActiveChat`/`onToggleUseLongMemoryInActiveChat`). Controls whether the current chat retrieves long-term memories.
- **Default for new chats** — see `longMemoryDefaultEnabled` in the LLM tab; the General tab manages the *current session* toggle and the stored memories.
- **Memory list** — `longMemories` (`LongMemoryItem[]`). You can edit an entry’s text (`onUpdateLongMemory`) or delete it (`onDeleteLongMemory`). Long-term memories are surfaced to the agent in later conversations.
- **Saved by the agent** — when you ask it to remember something, the agent calls `save_memory` (`scope`, `text`, `kind`, `importance`, `tags`). `scope` is required and has no default:
  - `user` — stored here, in long-term memory, and sent in every chat. `kind` is `preference`, `fact` (default), `constraint` or `task`; `kind: "project"` is refused with a pointer to `scope: "project"`.
  - `project` — a rule for working in the open project (git workflow, commit/push habits, commands, code style). It is added as a bullet under `## User preferences` in that project's `AGENTS.md` (`CLAUDE.md` when only that exists; `AGENTS.md` is created when neither does), so it shows up in the project's git diff and never reaches other chats. Refused when the chat has no project folder, and the agent is told not to fall back to `user`. A rule already in the file is not added twice.

  Secret-looking values are refused in both scopes, a text over 400 characters is refused (not cut) so the agent shortens it, and a memory text that is already stored is refreshed instead of saved twice.
- **What goes in the prompt** — memory is meant as a short profile of you (name, language, how you like to work), so every memory goes into every turn; nothing is filtered by matching words. Preferences and constraints come first, then the rest by importance and recency. The block is capped at 4000 characters; if memories do not fit, the prompt says how many were left out. Memories below 0.35 confidence are skipped.

## PDF Output Directory

In the current build the PDF output directory (`pdfOutputDir`, see Tools tab) is not edited on the General tab — it lives in the **Tools** tab. Its default is empty; `save_pdf` returns an error until a directory is configured. If your build’s General panel ever shows it, the field is the same `pdfOutputDir` string setting.

