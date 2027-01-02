# AgentShell

[![CI](https://github.com/Neonity2020/agentshell/actions/workflows/ci.yml/badge.svg)](https://github.com/Neonity2020/agentshell/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/Neonity2020/agentshell)](https://github.com/Neonity2020/agentshell/releases/latest)
[![MIT License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

AgentShell is a local-first coding agent workbench written in TypeScript. It combines a framework-free agent loop and toolset, a loopback Bun HTTP/SSE session server with pure-file persistence and git checkpoints, a React + TanStack Router web UI, an optional Electron desktop shell, and a CLI sharing the same engine.

For full contracts, wire protocols, and milestone history, see [Spec.md](./Spec.md).

## Architecture

Dependencies flow strictly downward:

- **Agent (`src/agent/`)**: Pure TypeScript loop (`loop.ts`), context/compaction (`context.ts`), pricing (`pricing.ts`), git checkpoints (`snapshot.ts`), AI SDK provider adapters (`provider/`), and the six tools (`read`, `write`, `edit`, `bash`, `glob`, `grep` in `tools/`). No React, TanStack, server, or UI imports.
- **Server (`src/server/`)**: Single `Bun.serve` process (`main.ts`, `app.ts`, `router.ts`) serving both `/api/*` and built `dist/` static assets, plus `daemon.ts` background lifecycle, `SessionController`, `SessionStore` (`journal.jsonl` + `transcript.json`), SSE replay buffer, auth/tickets, and file sandbox.
- **Web UI (`src/routes/`, `src/components/`, `src/lib/`)**: Client-side React 19 + TanStack Router SPA with pure event reducer (`reducer.ts`), fetch-based SSE client (`stream.ts`), paced streaming renderer (`pacer.ts`), diff/changes panel, file preview, and settings.
- **Desktop (`desktop/`, `scripts/package-*.ts`)**: Thin Electron wrapper managing the background server, window/tray lifecycle, native menus, in-memory draft preservation across restarts, and instant `en` / `zh-CN` UI switching. The macOS and Windows packages include Bun, the server and the SPA.
- **CLI (`src/cli.ts`)**: Headless and minimal REPL entrypoints using the same `SessionStore` and `SessionController` without HTTP.
- **Shared protocol (`src/shared/protocol.ts`)**: Single source of truth for wire types and zod schemas.

State is stored under `$AGENTSHELL_HOME` (default `~/.agentshell`, mode `0700`) as JSON/JSONL files and private bare git directories under `snapshots/`. No database is used.

## Bot and project workspaces

New chats start in **Bots · Default**. Open the workspace picker below the message box to choose an existing bot
or enter a name and click **Use bot**. On case-insensitive filesystems, use the spelling **Default** for the built-in bot.
The picker remembers your choice while you navigate the app, even before your first message.
Sending the first message or saving a nonempty persona creates `$AGENTSHELL_HOME/bots/<name>/`.
Select **New bot chat** in the sidebar to start another conversation with the same bot.

Open **Settings → Bot persona** and choose a bot to edit its role, communication style and working preferences.
Changing the selection here leaves the workspace for your next chat unchanged. You can also open **Bot persona**
beside the workspace picker or in a bot chat. **Use example** fills the empty form with an editable tutor persona.
Choose **Save persona** to apply the changes to every chat with that bot from its next turn, including CLI sessions.
A reply in progress keeps its original preferences. **Clear fields** followed by **Save persona** restores the default.

Personas live in the private file `$AGENTSHELL_HOME/bot-personas.json`, outside the shared workspace.
The selected model receives the preferences in its system prompt. Keep credentials and sensitive details out of them.
Editing a persona leaves project instructions, permissions, files and chat history unchanged.

Under **Bot collections** in the sidebar, select a bot to expand or collapse its chats. Each collection shows
the number of unarchived chats, with the most recently active chats first. A dot on a collapsed collection means
a chat is running. Press **Ctrl/⌘ + K** to search by title, bot, project name or path, even in collapsed groups.

Chats with the same bot share working files, including changes made by other chats. They have separate conversations,
attachments, approvals and tool outputs. Only one thread may run or undo at a time in an overlapping workspace. Once another thread runs, older checkpoints cannot be undone. Deleting a chat leaves the bot and its files in place.

Select **New project** to register an existing folder and optionally give it a display name. On desktop, you can
browse for a folder or pick the last one you used. On macOS, the folder picker also lets you create a directory.
AgentShell saves the project immediately. Opening the same folder again reuses its project.

Under **Projects**, click a name to expand or collapse its threads. Use **+** to start a new thread.
The first message creates the thread. Threads share working files and have separate histories, approvals and attachments.
Undo rejects a checkpoint when another thread has since used an overlapping working directory. It can still affect manual edits.

- Use **…** beside a thread to rename or archive it. The trash button moves the thread to AgentShell's trash.
- Use **…** beside a project to rename it, restore an archived thread or remove an empty project. Removing a project
  leaves the directory and its files untouched. Deleting the last thread keeps the project available.

Projects live in `$AGENTSHELL_HOME/projects.json`. Existing project chats and CLI sessions started with
`--cwd` join the project for their original folder. Opening the list leaves existing chat files unchanged.

You can switch workspaces below the message box until you send the first message. If the directory is invalid,
your draft stays in place so you can correct the path. Existing chats keep their original working directories.
Both workspace types use the shell access policy below; full access is an explicit opt-in.

## Requirements

- **OS**: Windows 10/11, macOS or Linux. Restricted shell mode uses system Bash on Linux/macOS; on Windows it fails closed. In explicit full mode, POSIX uses `bash -lc`; Windows prefers Git Bash, then PowerShell, then `cmd`. `AGENTSHELL_SHELL` overrides the full-mode executable.
- **Bun**: `>= 1.5`.
- **git**: Optional at runtime, required for workspace checkpoints, diffs, and undo.
- **ripgrep (`rg`)**: Optional; `grep` uses `rg --json` when available and falls back to a JS recursive search.

## Quick Start

```bash
bun install
```

### Development (API + Vite HMR)

```bash
bun run dev
```

Starts the Bun API server on `AGENTSHELL_DEV_PORT` (default `7317`) and Vite on `AGENTSHELL_WEB_PORT` (default `5173`), proxying `/api` to the API process, and prints the authenticated URL to open. You can also run them separately with `bun run dev:api` and `bun run dev:web`.

### Production server

```bash
bun run build && bun run start
```

Prints a single `AGENTSHELL_READY {"url":"http://127.0.0.1:<port>/?token=<token>",...}` line to stdout and writes `$AGENTSHELL_HOME/server.json` (`0600`). Open the printed URL in your browser; the SPA stores the token in `localStorage` and removes it from the address bar.

To run detached and reuse an existing matching server for the same `$AGENTSHELL_HOME`:

```bash
bun run build && bun run start --background
```

The background server exits automatically after 30 minutes with no active HTTP requests, SSE connections, or running turns.

### Electron desktop app

```bash
bun run desktop
```

Builds the SPA and launches Electron backed by `bun src/server/main.ts --background`. Closing the window hides it to the Dock/tray so running tasks continue; normal quit leaves the daemon alive, while the menu/tray also offers **Restart Local Server** and **Quit AgentShell Completely**. The desktop UI supports instant switching between **English** and **简体中文** from Settings → Interface or **View → Language** (the browser UI stays English). `bun run desktop` is the development path and needs Bun plus the Electron dev dependency.

Packaged macOS and Windows clients also check GitHub Releases for newer stable versions, download and verify the ZIP in the background, and ask before restarting into the new version; checks are off in development and tests, and can be disabled with `AGENTSHELL_DISABLE_UPDATES=1`. See [docs/packaging.md](./docs/packaging.md#4-桌面客户端自动更新) for the release asset naming and digest requirements.

### macOS desktop client (standalone)

On a Mac with Xcode Command Line Tools and Bun installed, build and test a package for the current architecture.

```bash
bun install
bun run package:mac
bun run smoke:desktop:mac
```

For the current version on Apple Silicon, the build produces three outputs under `release/`.

- `AgentShell-<version>-mac-arm64/AgentShell.app` runs directly.
- `AgentShell-<version>-mac-arm64.dmg` lets you drag the app into Applications.
- `AgentShell-<version>-mac-arm64.zip` contains the same app.

Intel builds use `x64` in the filenames. The app includes its own runtime and works without Bun, Node or this repository.
The default build uses a local ad-hoc signature. **Use it for local testing only.** For public distribution, follow
the [Developer ID signing and notarization steps](./docs/packaging.md#23-公开分发).

### Windows desktop client (standalone)

On Windows, build the self-contained portable client (requires Bun and the repo on the build machine only):

```powershell
bun install
bun run package:win
```

Outputs:

- `release/AgentShell-win32-x64/AgentShell.exe` — double-click to run; the folder is portable.
- `release/AgentShell-0.1.0-win32-x64.zip` — the same folder zipped for copying to another Windows PC.

The package embeds Electron, the Bun runtime (`resources/runtime/bun.exe`), the bundled server (`resources/server/main.js`) and the built SPA (`resources/web/`). End users do not need Bun, Node, or this repository. The app starts its own loopback server, hides to the system tray on close, keeps background tasks running, and offers **Restart Local Server** and **Quit AgentShell Completely** in the menu/tray. State lives under `%USERPROFILE%\.agentshell`.

Git for Windows is optional but recommended: Git Bash gives the agent POSIX shell syntax and `git` enables checkpoints, diffs, and undo. Without Git Bash, commands fall back to PowerShell. The build is not code-signed, so Windows SmartScreen may warn on first launch.

Verify the packaged client with the offline smoke test:

```bash
bun run smoke:desktop:win
```

### CLI

Use `--bot NAME` for a shared bot folder. The CLI prints the workspace path to stderr.
Omit both options to use `Default`, or pass `--cwd .` to work in the current project.

```bash
bun run cli -- --bot Notes -p "Create a reading list in reading.md"
bun run cli -- --bot Notes -p "Summarize reading.md"
```

Headless single task (human-readable events on stderr, final answer on stdout; exit `0` done, `1` error, `130` interrupted):

```bash
bun run cli -- -p "Summarize this repository" --cwd /path/to/repo --model deepseek/deepseek-flash
```

Minimal interactive REPL (reuses one session; `Ctrl+C` interrupts the active turn):

```bash
bun run cli
```

Non-interactive approval defaults to denial unless `AGENTSHELL_APPROVAL=auto` or configured in `config.json`.

## Configuration

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `AGENTSHELL_HOME` | `~/.agentshell` | State directory for sessions, config, credentials, snapshots, and trash |
| `AGENTSHELL_PORT` | `0` | Listen port (`0` allocates a free port; `--port N` overrides) |
| `AGENTSHELL_HOST` | `127.0.0.1` | Must be loopback (`127.0.0.1`, `::1`, or `localhost`); non-loopback refuses to start |
| `AGENTSHELL_APPROVAL` | `ask` | Default tool approval mode (`ask` or `auto`) |
| `AGENTSHELL_TOKEN` | generated | Fixed bearer token (minimum 16 characters; auto-generated 256-bit hex if omitted) |
| `AGENTSHELL_DEV_PORT` | `7317` | API port used by `bun run dev` |
| `AGENTSHELL_WEB_PORT` | `5173` | Vite port used by `bun run dev` |
| `AGENTSHELL_EXTRA_ORIGINS` | empty | Comma-separated extra origins permitted on non-GET requests |
| `AGENTSHELL_STATIC_DIR` | `dist` | SPA directory (`-` disables static serving) |
| `AGENTSHELL_SHELL` | auto | Optional shell override for the `bash` tool (Git Bash path, PowerShell, or cmd); auto-detected on Windows |
| `AGENTSHELL_GIT` | auto | Optional `git` executable override; `-` disables Git discovery and snapshots |
| `DEEPSEEK_API_KEY` | — | Credential for built-in `deepseek` provider |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com/anthropic/v1` | Optional override for DeepSeek Anthropic-compatible root (trailing `/v1` optional) |
| `ANTHROPIC_API_KEY` | — | Credential for built-in `anthropic` provider |
| `ANTHROPIC_BASE_URL` | — | Optional override for Anthropic-compatible root (trailing `/v1` optional) |
| `ANTHROPIC_AUTH_TOKEN` | — | Optional Bearer token for Anthropic when no API key is set |
| `OPENAI_API_KEY` | — | Credential for built-in `openai` provider |
| `OPENAI_BASE_URL` | — | Optional override for OpenAI-compatible base URL |

### Connect a third-party model API

1. Open **Settings → Third-party model APIs → Add provider**. Pick a unique name such as `gateway`.
2. Select the protocol supported by the service. Enter its **Base URL** including any version prefix,
   for example `https://models.example.org/v1`. AgentShell appends the endpoint path.
3. Enter the exact **Model ID** accepted by the service, such as `team/chat`. Paste the API key into the masked
   field or enter the name of an environment variable available to the server.
4. Select **Use this model for new sessions** if desired, then **Save provider**. In an idle chat, use
   **Switch model** to select `gateway/team/chat`. The CLI uses the same configuration with `--model gateway/team/chat`.

| Protocol | `compatible` in config.json | Appended path | Authentication |
| --- | --- | --- | --- |
| OpenAI Chat Completions | `openai` | `/chat/completions` | Bearer |
| OpenAI Responses | `openai-responses` | `/responses` | Bearer |
| Anthropic Messages | `anthropic` | `/messages` | x-api-key |

Choose a trusted streaming endpoint with tool support. It receives conversation history and tool output.
Use HTTPS for remote services. URLs cannot contain credentials, query strings or fragments. Third-party requests
do not follow redirects. Saving settings makes no upstream request. The first message uses the new connection.

**Edit provider** lets you change the suggested model or replace a key. A blank key field keeps the saved key.
Use **Remove key** before changing the URL scheme, host or port. Key storage is separate from the other settings.
If storing the key fails, retry in the dialog. Environment variables take precedence over saved keys.

**Existing custom providers** now require their own base URL and credentials. If a provider previously relied on
the implicit `OPENAI_API_KEY`, explicitly set its `apiKeyEnv` to `OPENAI_API_KEY` only if that service should receive it.
Built-in provider defaults are unchanged.

### Default model, providers, and pricing (`$AGENTSHELL_HOME/config.json`)

The default model is `deepseek/deepseek-flash` (1,000,000-token context window) over DeepSeek's Anthropic-compatible Messages endpoint (`https://api.deepseek.com/anthropic/v1`). Built-in providers are `deepseek`, `anthropic`, and `openai`.
For custom providers, `modelId` adds a suggestion to the model picker. You can still enter other model IDs manually.

```json
{
  "defaultModel": { "provider": "deepseek", "id": "deepseek-flash" },
  "approvalMode": "ask",
  "contextWindow": { "default": 200000, "deepseek/deepseek-flash": 1000000 },
  "compactionThreshold": 0.7,
  "providers": {
    "gateway": {
      "apiKeyEnv": "GATEWAY_API_KEY",
      "baseURL": "https://models.example.org/v1",
      "modelId": "team/chat",
      "compatible": "openai"
    }
  },
  "pricing": {
    "my-provider/my-model": {
      "inputPerM": 1,
      "outputPerM": 2,
      "cachedPerM": 0.2,
      "cacheWritePerM": 1.25
    }
  }
}
```

- **Pricing**: Rates are USD per 1M tokens (`inputPerM`, `outputPerM`, `cachedPerM`, `cacheWritePerM`, all optional and validated with zod as non-negative finite numbers). Unconfigured models default to `$0.00`. `cachedPerM` and `cacheWritePerM` fall back to `inputPerM` when omitted and are subtracted from `inputTokens` (which includes cached reads and writes). Pricing is read from `config.json` only and is not echoed by `GET /api/settings`. Per-call `costUsd` is journaled on `model_call`, accumulated in session `usage.costUsd` / `.state/meta.json.totalCostUsd` (including crash recovery), and shown in the header `ContextMeter` when greater than `$0`.

### Agent run governance

Every turn has independent runtime safeguards, shared by the Web UI, desktop app and CLI. The default configuration
can be overridden in `$AGENTSHELL_HOME/config.json` (restart the server after manual edits):

```json
{
  "runLimits": {
    "maxDurationSec": 1800,
    "maxFailures": 10,
    "maxRepeatedToolCalls": 6
  }
}
```

- **Timeout**: 30 minutes from the engine's turn entry, including streamed responses, compaction, retries, tool execution and approval waits. Expiration cancels cooperative operations; cleanup and saving may take longer.
- **Failures**: 10 failed attempts in a turn (tool errors, denied/invalid calls, failed model attempts and summaries). The limit prevents additional tool/model calls, including within a multi-tool response.
- **Repeated calls**: Allow six identical name/argument calls in a rolling 20-call window, then stop before a seventh. Object keys are canonicalized; cosmetic Bash descriptions are ignored. The configurable window is the larger of 20 and twice the limit. This catches alternating loops, not every semantically similar call.
- Set any individual limit to `null` to disable it; omit fields to keep defaults. Valid positive integers are at most 86400 seconds, 10000 failures and 1000 repeats, respectively.
- Optional `maxCostUsd` stops before the next model request, including retries or the main request after a summary, based on the configured pricing and reported usage. It is not a hard provider spending cap. There is no fixed step limit.

A governed stop reports the reason as `error` / `stopped`. Completed tool results and the conversation are preserved,
unexecuted calls are paired with interrupted results, and queued messages remain available without auto-dispatch. A new
turn starts with fresh counters. User interruption remains distinct from a governance stop.

### Credentials (`$AGENTSHELL_HOME/auth.json`)

API keys can be provided via environment variables (which take precedence) or stored privately in `$AGENTSHELL_HOME/auth.json` (mode `0600`) through the onboarding wizard on `/`, Settings, or `POST /api/settings/credentials`. Keys are write-only and never echoed back to the browser or written to journals.

## Security & Limitations

**Workspace shell permissions (default: restricted).** The `bash` tool uses OS-level isolation with bubblewrap (`/usr/bin/bwrap`) on Linux and `sandbox-exec` on macOS. Commands can write only in the workspace and an isolated temporary directory, read configured system runtime directories, and cannot use the network or inherit arbitrary environment variables. If isolation is unavailable or cannot start (including Windows), the command fails closed. Native Windows sandboxing is not implemented. A workspace containing AgentShell's private state cannot be mounted.

For a deliberately trusted project, edit `$AGENTSHELL_HOME/config.json` and add the **absolute workspace path** to `workspaceShell` (keys are matched by string and then by real path, so a symlinked alias works too). Restart the server to apply manual configuration changes:

```json
{
  "workspaceShell": {
    "/absolute/path/to/project": "workspace",
    "/absolute/path/to/trusted-project": "full",
    "/absolute/path/to/notes": "disabled"
  }
}
```

`full` runs commands with the current OS user permissions, without OS isolation (legacy behavior, including networking and user-installed toolchains). Never enable it for untrusted repositories. `disabled` refuses all shell calls. Approval settings are separate; keep `approvalMode: "ask"` for trusted full-access workspaces. MCP extensions have their own trust boundary and are not sandboxed by this shell policy. The restricted shell uses system Bash and exposes the packaged Bun executable; other user-installed toolchains may not be visible. It does not fall back automatically.

**Cross-thread safety.** The local server and CLI share an on-disk workspace lease registry under the same AgentShell home. Identical and nested roots cannot run concurrently or undo while another turn is active. An older thread's Undo is rejected after another overlapping thread runs, even after restart. Creating a thread while its workspace is busy skips the baseline checkpoint and does not disturb the running turn; the first turn establishes it. Pre-upgrade checkpoints lack an ownership record and cannot be undone; the next turn creates a fresh checkpoint. A cancelled turn waits up to 30 seconds for its tools to unwind before releasing the lease, and journals `error`/`drain_timeout` if one ignores cancellation—such a tool may still be running afterwards. External editors, separate AgentShell homes, explicitly unrestricted commands, and processes deliberately detached from the shell process group are outside this guarantee.

- **Loopback only**: Server refuses non-loopback `AGENTSHELL_HOST` values.
- **Auth & origin checks**: Every `/api/*` route except `GET /api/ping` requires `Authorization: Bearer <token>` (compared with `timingSafeEqual`). `Host` must be loopback with the active port; non-GET requests carrying an `Origin` header must match the server (or `AGENTSHELL_EXTRA_ORIGINS`). No CORS headers are emitted.
- **Scoped file previews & tickets**: File tools are limited to the working directory and read-only session artifacts; private AgentShell state is excluded. `GET /api/sessions/:id/file` enforces `realpath`-based root boundaries (session `cwd`, session directory, `/tmp` on POSIX or the user's temp directory on Windows for previews) and size limits (2MB text / 4MB image). HTML and SVG are served as `text/plain; charset=utf-8` with `X-Content-Type-Options: nosniff`. Scoped HMAC tickets expire after 300 seconds.
- **Private storage & redaction**: On POSIX, `auth.json`, `server.json`, and state files use mode `0600` (directories `0700`). Windows has no POSIX owner/mode bits, so private JSON files are validated as regular non-symlink files there. Configured secrets, tokens, tickets, and nested auth keys are redacted from journals, metadata, and CLI output.
- **Git checkpoint isolation**: Checkpoints and undo operate exclusively on a private bare git directory under `$AGENTSHELL_HOME/snapshots/` and a per-session index, never mutating your repository's `.git` HEAD or index.

## Development & Verification

```bash
bun run lint           # Biome lint and format check
bun run build          # Vite production build + routeTree.gen.ts
bun run typecheck      # tsc --noEmit (strict)
bun test               # Unit and loopback HTTP integration tests (offline)
bun run eval           # 10 offline scripted-provider engine evals
bun run smoke             # Playwright Chromium E2E smoke test (offline)
bun run smoke:desktop     # Electron desktop shell smoke test (offline; ~4 min on Windows)
bun run smoke:desktop:win # Packaged Windows client smoke test (run after `bun run package:win`)
bun run smoke:desktop:mac # Packaged macOS client smoke test (run after `bun run package:mac`)
```

All tests use temporary `AGENTSHELL_HOME` directories and offline scripted providers; they never access the network, real models, or `~/.agentshell`.

## License

This project is licensed under the [MIT License](./LICENSE).
