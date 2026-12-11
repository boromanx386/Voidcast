# Coding Panel

The coding panel is a standalone workspace beside the chat for editing real project files: file tree, file preview, inline text editing, and a terminal — plus git status colors and git actions. Everything here is grounded in `electron-app/src/components/CodingPanel.tsx`, `electron-app/src/components/coding/FileTree.tsx`, `FilePreview.tsx`, `FilePreviewEdit.tsx`, `TerminalView.tsx`, and `electron-app/src/hooks/useCodingSession.ts`.

**Also see:** how **multi-chat** and **Team workers** edit code — [multi-chat-and-team.md](multi-chat-and-team.md).

## Enabling

- The panel is available when the desktop runtime can access local files (`app.codingPanelAvailable`).
- The header shows a **code/coding toggle button** that calls `setShowCodingPanel`; the chat screen renders `CodingPanel` beside the chat only when `showCodingPanel && codingPanelAvailable`.
- The `coding.enabled` setting also gates tool availability: the agent's local coding tools (file read/write/search/terminal/git) are only registered when `toolsEnabled.coding` is on **and the chat has a bound project folder**. A General chat (no folder) sends no coding tools at all — it receives an explicit "enabled in Options but unavailable in this chat" note instead, and the chat header shows a `⚠ coding off · no folder` chip that binds a folder in one click. `buildToolsList` treats an unstated folder (`codingProjectPath === undefined`) as available, which is how the parallel workers and the sub-agent keep their tools.
- Defaults: `enabled: true`, `showFileTree: true`, `showFilePreview: true`, `showTerminal: true`, `showWeb: false`, `showGit: false`.
- The panel header carries the **mode switch** — `◆ CODING` / `● WEB` / `⑂ GIT`. `CODING` is the pane stack; `WEB` turns the whole body into the built-in browser and `GIT` into the commit history (see below). Leaving either exclusive mode restores the exact pane combination you had before it; `showWeb` and `showGit` are mutually exclusive (WEB wins if a stale settings file carries both).
- The section toolbar has three pane buttons: **FILES**, **PREVIEW** and **TERM**. They combine freely (the last remaining pane cannot be turned off) and are hidden while the panel is in WEB or GIT mode.

## Setting the Project Path

- `CodingSettings.projectPath` (top-level alias `codingProjectPath` for backward compatibility) selects the root folder.
- The panel header has a **Pick folder** action (`invokePickCodingDirectory`) that opens a native directory picker and calls `onUpdateProjectPath`.
- `projectPath` is also set by the agent (`set_coding_project`/path tool) and by new-chat-for-project flows. Sessions persist their own coding context memo.
- With no project, the tree shows an empty status (`noProject`).

## File Tree

- `FileTree` renders `CodingFileNode` entries (`type: 'file' | 'directory'`, `name`, `path`, `size`) loaded via `invokeListCodingDirectory`; directories expand lazily by toggling.
- The FILES header shows the active **git branch** label; files with git changes get status colors (from `parseGitStatusText` / `buildGitStatusByPath`) and the tree supports **dirty-only** filtering. Stage / unstage / discard live only in the **PREVIEW header** (`FilePreview`) — the tree row keeps its status letter + color and offers two per-file actions instead: **`＋`** appends the file's project-relative path to the chat composer (`onPointAtPath` → `onReferencePath`: the composer shows a cyan `@ path` chip and only the path reaches the model — no file content — so it reads the file itself with `read_file`) and **`🗑`** deletes it. Folder rows carry the same two actions.
- Deleting goes to the OS **Recycle Bin** (`shell.trashItem`) by default; **Shift-click** hard-deletes (`unlink`). Both go through `invokeDeleteCodingPath` → `voidcast:coding-delete-path`, which resolves the path inside `projectPath` and refuses to delete the project folder itself. Folders work the same way — the Recycle Bin receives the whole folder with its contents, and Shift-click removes it recursively (`rm -r`).
- Selecting a file (`onSelectFile`) opens it in the preview.
- The tree refreshes when `fileTreeRevision` increments (agent mutations on disk) and when directory changes are observed (`invokeCodingWatchProject`).
- Ignored/generated folders (`node_modules`, `dist`, …) are shown **dimmed** instead of hidden; a **double-click** opens the path in the OS file manager (`openPath`/shell).

## File Preview

- `FilePreview` renders the selected file's content. Modes:
  - `file` — read-only source view with syntax highlighting (`languageFromPreviewPath`, `highlightPreviewLine`).
  - `diff` — unified diff coloring (`+`/`-`/`@@` lines), with staged vs unstaged variants; stage/unstage/discard actions in the header.
  - `image` — data-URL image preview (`loadCodingPreviewImage`).
- Diff/stage actions call git IPC (`invokeCodingGit`); file content is loaded via `invokeReadCodingFile`.

## In-Preview Editing (FilePreviewEdit)

- In `file` mode the preview header shows an **Edit** button (`onStartEdit`), switching the tab to `FilePreviewEdit`.
- `FilePreviewEdit` is a textarea with a synchronized highlighted overlay, plus **Find** (`findQuery`), **Replace** (`replaceQuery`), match-case toggle, match navigation (`matchIndex`), and scroll-linked highlight (`buildFindHighlightHtml`).
- Save (`onSaveEdit`) writes the draft through `invokeWriteCodingFile`; Cancel discards. While busy, the editor is disabled (`editBusy`).
- The agent's edits also drive the preview: a `revealRequest` expands parent directories and opens the file with highlighting after an `apply_code_edit` / file-write tool runs.

## Terminal View

- `TerminalView` renders `TerminalLine` rows (`stream: 'stdout' | 'stderr' | 'stderr-output' | 'system'`), auto-scrolls to bottom (sticky when within 48px), keeps whitespace (`pre-wrap`), shows stderr/system styling, and has optional **CLEAR** (`onClear`) and **STOP** (`running` + `onStop`) controls. CLEAR and STOP act on the active tab.
- Tabs: **AGENT** (the agent's foreground `execute_command` runs), one tab per **background process**, and **SHELL** (commands typed in the RUN row, plus panel messages such as save, stage and commit results). Each tab keeps up to `MAX_TERMINAL_ROWS` (2000) rows. A dot marks a tab that got output while another one was shown. RUN switches to SHELL.
- A process tab opens when a run is started with `run_in_background`, or when a foreground run goes quiet and is handed back to the agent; its earlier rows move out of AGENT, which keeps a `→ still running in its own tab` pointer. The tab is named after the command, shows a live dot while the process runs, and STOP in its header stops that process. Once it exits the tab dims, its tooltip shows the exit line, and it can be closed (×). At most `MAX_PROCESS_TABS` (8) are kept; the oldest finished ones go first. Routing lives in `routeFeedLines` (`terminalTabs.ts`).
- Background output no longer counts as the foreground run, so RUN stays usable and the AGENT tab's STOP never targets a dev server.
- Rows are built by `appendTerminalChunk` (`terminalChunks.ts`): a chunk that continues the open last row of the same run is merged into it, `\r` (and the `ESC[2K` / `ESC[nG` spinner redraws) replaces the row instead of adding one, SGR color codes are kept and drawn by `parseAnsi` (`ansi.ts`, palette tokens `--ansi-0` … `--ansi-15`), and other escape sequences are dropped.
- Manual commands are run via `invokeExecuteCodingCommand` with `interactive: true`: no timeout, no idle hand-back to background, `FORCE_COLOR=1`, and stdin stays open. While one runs, the input row sends lines to its stdin (`codingWriteStdin`, button **SEND**), and **Ctrl+C** with no text selected stops it.
- Agent runs keep the timeout (default 20s, max 120s) and the idle hand-back; their stdin is never written.
- Output streams from the main process line by line (`ChunkThrottle`); a partial line with no newline is shown after 250ms of silence. Output is decoded as streaming UTF-8, and on Windows the command's console is switched to code page 65001 first.
- Agent `execute_command` tool output is mirrored into the panel via `agentShellFeed` (per-chat-session terminal ownership keyed by `codingOwnerId` / `runtimeKey`); `agentShellEpoch` clears stale lines when switching sessions. Feed lines carry `runId` and `source` (`'manual'` for RUN commands).
- `commandRunning` / `onStopCommand` reflect the foreground agent or manual run (`activeCodingRunId`, `stopCodingCommand` in `useVoidcastApp`).

## WEB — built-in browser (`showWeb`)

- The **WEB** toolbar button turns the panel body into the **Voidcast browser**: a real Chromium `WebContentsView` owned by the main process, rendered *over* the panel area by `electron-app/src/components/BrowserPane.tsx`.
- WEB is **exclusive**: switching to it turns `showFileTree` / `showFilePreview` / `showTerminal` off (the previous combination is remembered in the component and restored when you switch back to `◆ CODING`). The pane toolbar, the commit bar and the `RUN` row are hidden while WEB is active. The same applies to GIT (`showGit`); switching between WEB and GIT keeps the remembered combination.
- The same view is what the agent drives through the `browser_*` tools (see [options/tools.md](options/tools.md)) — you can watch the agent work and take over at any time. A `SHOT` button saves a viewport JPEG and `↗` opens the current URL in the system browser.
- Chrome above the view: status dot (`LIVE` / `IDLE` / `ERROR` / `DESKTOP APP ONLY`), back/forward/reload, URL bar, `GO`, `SHOT`, `↗`. The native view is glued to the host rect through a `ResizeObserver` → `voidcast:browser-set-bounds` (a native view does not follow CSS), and it is hidden on unmount so it can never float over the rest of the UI.
- **Browser profile** (`coding.browserProfile`): pages run in `persist:voidcast-browser-<key>`, where the key is derived from the setting — empty (default) = one profile per coding **project path**, `shared` = one profile for the whole app, anything else = a named profile you can reuse across projects. Cookies/logins persist between runs. The header shows the active key and the red `CLR` button wipes that profile's cookies/storage/cache. Changing the project or the setting closes the open pages, because a Chromium partition cannot be swapped on a live page. The switch does not depend on this panel being open: every agent call carries the project path and re-derives the key, so the agent never inherits the previous project's cookies while WEB is closed. The key is computed from a case-folded, trailing-separator-stripped path, so two spellings of the same project are one profile — and a page that was still loading when the partition changed is discarded instead of being adopted. Use per-project profiles with sites you log into: the agent reads untrusted pages, so keeping logins apart limits the blast radius. The session itself is hardened per partition: permissions are **denied** unless they are `fullscreen`, `clipboard-sanitized-write` or `pointerLock` (Electron would otherwise auto-approve camera, microphone, geolocation, notifications and clipboard reads), downloads are routed into `<project>/.voidcast/browser/downloads` instead of the OS Downloads folder, and a page that asks for HTTP Basic/Digest auth gets a **sign-in bar** in the panel — remembered credentials are `safeStorage`-encrypted and `CLR` forgets them together with the cookies.
- Requires the desktop runtime (the standalone web build shows `DESKTOP APP ONLY`). Registering the agent tools additionally requires `toolsEnabled.browser`.

## GIT — commit history (`showGit`)

- The **GIT** toolbar button turns the panel body into a read-only **commit history** (`electron-app/src/components/coding/GitHistory.tsx`): newest first, one dot-and-line rail per commit, subject, author, relative time, `HEAD`/branch/tag/remote chips and the short hash (click it to copy the full hash). Merges are marked with their parent count.
- Clicking a commit expands it with the files it touched (status letter and `+adds/−dels`, `binary` for binaries, renames shown as `old → new`). Clicking a file opens its patch inline. Merge commits show changes against their first parent. Opening a project subfolder still shows the repository's history and repository-relative paths.
- The filter box searches loaded commits by message, author, hash or ref. History loads 50 commits at a time. Saving a file or staging it in an external terminal keeps older pages loaded. The list refreshes after a commit in the app or when the project watcher detects Git ref changes. Use the reload button if Git metadata lives outside the watched folder.
- **Read-only**: checkout, cherry-pick and revert are deliberately not offered yet. A project that is not a git repository, or has no commits yet, shows an empty state instead of an error.

## Chat ⇄ Panel Split (width)

- A vertical `role="separator"` divider sits between chat and the coding panel; drag with the pointer (or use arrow keys, `Shift` for 32px steps, `Home` = max, `End` = min).
- Clamp constants in `electron-app/src/lib/settings.ts`:
  - `CODING_PANEL_WIDTH_DEFAULT = 416`
  - `CODING_PANEL_WIDTH_MIN = 280`
  - `CODING_PANEL_WIDTH_MAX = 1200`
- `clampCodingPanelWidth(px, containerWidth?)` also caps to 85% of the container. The persisted value is `coding.panelWidthPx`; `ChatScreen` keeps a width ratio so maximize/restore and ResizeObserver changes feel stable.

## FILES ⇄ Preview/Terminal Split (height)

- Inside the panel, the FILES section and the rest (preview/terminal) are split vertically by a horizontal divider that calls `CodingUiVisibilityPatch.fileTreeHeightPx`.
- Clamp constants:
  - `CODING_FILE_TREE_HEIGHT_DEFAULT = 220`
  - `CODING_FILE_TREE_HEIGHT_MIN = 100`
  - `CODING_FILE_TREE_HEIGHT_MAX = 480`
- `clampCodingFileTreeHeight(px, containerHeight?)` caps to 70% of the container height.

## Preview ⇄ Terminal Split (height)

- A draggable horizontal divider between the file preview and the terminal, shown only when **both** are visible (preview + terminal). It calls `CodingUiVisibilityPatch.terminalHeightPx`.
- When the terminal is visible without the preview (or with terminal + commit but no preview), it fills the remaining space with no divider; commit-only uses natural height.
- Clamp constants in `electron-app/src/lib/settings.ts`:
  - `CODING_TERMINAL_HEIGHT_DEFAULT = 200`
  - `CODING_TERMINAL_HEIGHT_MIN = 80`
  - `CODING_TERMINAL_HEIGHT_MAX = 480`
- Drag direction follows the bottom-anchored pane (drag up grows the terminal). Keyboard: ↑/↓ 16px step, `Shift` 32px, `Home` = max, `End` = min.

## How the Agent Applies File Edits

- The agent's coding tools live in `electron-app/src/lib/codingTools.ts` (IPC to the Electron main process) and are wired into the tool loop via `toolHandlers`, `toolDefinitions`, `applyAgentToolResult`.
- Tools: list directory, read file, write file (full rewrite), apply code edits (search/replace blocks), terminal command execution, git status/stage/discard, and (when coding SUB is on):
  - **`coding_explore`** — read-only nested sub-agent (map repo → compact digest).
  - **`run_coding_workers`** — 1–2 parallel coding workers on the **coding** sub model (`codingWorkers.ts`).
- After a file mutation the session bumps `codingFileTreeNonce` / `codingGitNonce`; the open panel refreshes tree + git colors, and `codingRevealParentDirs` expands parents + opens the changed file in preview.
- Manual edits via the UI write through the same `invokeWriteCodingFile` path, keeping preview, tree, and git status in sync.

### Parallel coding workers (`run_coding_workers`)

- Available in **Agent** (optional) and **Team** (preferred); not in Plan.
- Requires Options → SUB → **ENABLE_CODING_SUB_AGENT**, coding tools on, and a project path.
- Up to **2** tasks per call; each has `goal`, optional **`path_prefix`**, optional `max_rounds` (default/max **100**).
- **Two workers run in parallel** with each other; the **main** agent is **blocked** until the batch returns digests (one tool step).
- **Writes/edits** are rejected outside `path_prefix` when it is set: a file or directory, or several separated by commas (`src, test/tags.test.js`) so one worker can own code and its tests. **Reads** may span the whole project (read budget). **File locks** reduce two workers writing the same path.
- Workers cannot nest another `run_coding_workers` or `coding_explore`.
- **Sibling blackboard** — a successful write/edit is broadcast in-process; before each round a worker is told which files its sibling changed, so an interface change in one scope is not invisible to the other.
- **One typecheck per batch** — after **all** workers finish, `check_types` runs **once** over every file any of them wrote (grouped by package folder), not per edit and not per worker: a per-worker check could catch a sibling mid-edit and report its half-done errors. Its verdict lines go right under the report header as `Typecheck after all workers: …` (so they survive the 4000-character UI cut), and a failure marks the analysis card **partial** even when every worker slot is done; a stopped turn skips it. The batch report carries a **compact JSON block** per worker (`changed` / `verified` / `failed` / `blockers`, one line, blockers clipped) next to the **capped** prose digests; the raw terminal dump stays out. `run_coding_workers` then appends `git_status` and `git_diff`, and the prompt tells the main agent to read them rather than re-run them.
- **The batch report does not ride along forever** — it is one of the largest single tool results, so it is evicted from main's context like other old results after a few rounds; the eviction placeholder keeps the deterministic touched-file list and says not to re-run the workers.
- Workers may call **`stop_process`** so a worker that starts a dev server or watcher can clean it up.
- **Mid-run steering** — while a batch is live, a text-only steer from the composer is queued for that turn (`workerSteer.ts`, max 4 messages) instead of aborting the whole turn; each worker drains the queue before its next round and receives it as a course-correction user message. Attachments, or no live batch, keep the old abort-and-resend steer.
- **Live activity in the analysis card** — per-file writes, tool failures, read-budget warnings and the batch `check_types` verdicts stream in through `onCodingEvent` / `applyCodingEvent`, and each worker's status line names the file/query of its current tool call. A worker finishing flips **only its own slot** (`status: done` / `error`); the card's verdict, `done` / `partial` / `error` badge and auto-collapse come from the batch verdict (`onCodingDone`) — a finished worker never closes the card while its sibling still runs, and a failed worker does not mark a clean sibling as errored.
- See [options/subagent.md](options/subagent.md) for explore vs workers and analysis UI.

## Edit & Terminal Internals

Implementation details behind the agent's coding tools — deliberately kept out of the README:

- **`edit_code` is exact-match only.** The tool requires an exact `find_text` match. On a miss it returns the actual file snippet plus `closest_matches` instead of guessing, so a model-invented fuzzy diff can never land on disk. Without `replace_all`, the match must also be **unique**: a snippet found in several places is rejected with the line of each match, so the agent widens `find_text` or passes `start_line`/`end_line` instead of silently editing the first hit.
- **`write_file` writes atomically** via temp+rename, with an auto-closing trailing newline and range support for large files.
- **Result digests** — `git_diff`, `search_files`, and `list_directory` return compact digests rather than multi-thousand-char dumps.
- **`search_files` options** — the query is a case-insensitive literal by default, and a short word list (`coding search`, `codingSearch`, `coding_search`) also matches the other spellings (snake_case, kebab-case, compact), so guessing the casing style still finds the symbol; `regex: true` switches to a regular expression (ripgrep syntax, with a JS-regex walk fallback for patterns ripgrep rejects, such as lookaround). `glob` filters files the way `rg --iglob` does: without a `/` it matches file names anywhere (`*.test.ts`, `*.{ts,tsx}`), with a `/` it matches the path from the project root (`src/**/*.tsx`), and a `!` prefix excludes. A positive glob replaces the source-extension whitelist, so it can reach any file type; heavy folders and lock files stay skipped. `files_only: true` returns just the matching paths with per-file counts (up to 200).
- **Shell** — on Windows `execute_command` (and the commands you type in the RUN panel) runs in Git Bash when Git for Windows is installed, so `head`, `grep`, `sed` and `&&` work as models expect; the Windows `PATH` stays, so `python`, `node` and `npm` resolve as usual. Voidcast looks for `bin\bash.exe` under `Program Files\Git`, `%LOCALAPPDATA%\Programs\Git`, then next to a `git.exe` on `PATH`; WSL's `System32\bash.exe` is never used. Without Git Bash it falls back to `cmd.exe`. Set `VOIDCAST_BASH_PATH` to point at another `bash.exe`, or `VOIDCAST_SHELL=cmd` to keep `cmd.exe`; the choice is made once per app start and logged as `execute_command shell:`. Both shells switch the console to UTF-8 (`chcp 65001`). In Git Bash, `python3` runs `python` when it is missing or only the Microsoft Store alias, since models write `python3` and Windows installs ship `python`. Linux and macOS use `sh`. On Windows the tool description names the shell in one line (`codingShellNote` in `codingShell.ts`).
- **Command status** — every finished `execute_command` result ends with a status line the model can rely on: `[exit N]`, `[timed out, exit 124]` or `[stopped, exit 130]`. It is the last line on purpose, so head+tail trimming of long output keeps it. A non-zero exit, timeout or stop is recorded as a failure in the session memo and turn evidence. Background starts and auto-promoted commands carry no status line because they are still running.
- **Process awareness** — active shell processes (foreground/background) are surfaced to the agent as a CTX hint, so it knows about running dev servers, watchers and agent-browser sessions. `execute_command` takes `run_in_background`; long-lived commands **auto-promote to background after 2.5s** of idle output. Background processes survive chat switches; only foreground runs are stopped on session change. The stop button targets the current foreground command, and quitting the app kills everything. The tool description also tells the model that ports 8765 (tools server), 8799 and 8800 (model bridges) are Voidcast's own, so it starts its servers elsewhere.
- **Terminal ownership** — agent `execute_command` output is mirrored into the panel through `agentShellFeed`, keyed by `codingOwnerId` / `runtimeKey`, so switching sessions shows the right terminal (`agentShellEpoch` clears stale lines) and cannot leak another chat's output.
