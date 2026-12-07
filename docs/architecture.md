# Architecture

Agent Sessions is a VS Code extension that manages independent terminal
sessions running interactive coding agents (Claude Code first, others
configurable). The full design rationale and decision log lives in
[archive/PLAN.md](archive/PLAN.md); this doc describes what was actually
built.

## Core idea

Every agent process lives **outside** the extension host, in a dedicated
[tmux](https://github.com/tmux/tmux) server. The extension host — the
TreeView, the webview terminal, the command handlers — is a disposable
*viewer* onto that server. Reloading the window, or even quitting VS Code
entirely, only tears down the viewer; the tmux server and every agent
session it hosts keep running and get reattached on next activation.

```
Activity Bar (TreeView)          Editor area (one reused webview tab)
┌────────────────────┐           ┌───────────────────────────────┐
│ Agent Sessions      │  select  │  xterm.js renders the ACTIVE   │
│  • hello-agent  🗑   │─────────►│  session's live tmux stream    │
│  • fix-auth *   🗑   │          │                                │
└────────────────────┘           └───────────────────────────────┘
   ▲ poll (title/state)  │ new/kill              ▲   │ input/resize
   │                     ▼                       │   ▼
┌──────────────────────────────────────────────────────────────┐
│ Extension host (disposable): SessionStore, SessionTreeProvider,│
│ TerminalPanel, commands — all rebuilt on every activation       │
└──────────────────────────────────────────────────────────────┘
                  │ tmux CLI (create/list/kill) + one attach-pty
                  ▼ survives reload & full VS Code quit
┌──────────────────────────────────────────────────────────────┐
│ tmux server `tmux -L agent-sessions` (persists independently)  │
│ one session `ag_<id>` per agent; metadata in @-options          │
└──────────────────────────────────────────────────────────────┘
```

## Components

| File | Responsibility |
|---|---|
| `src/extension.ts` | `activate()`: check tmux, build the store/tree/panel, reattach the previously-active session. `deactivate()` is an intentional no-op. |
| `src/agentRegistry.ts` | Reads/writes `agentSessions.agents` and `agentSessions.defaultAgentId`, resolves a session's working directory and icon (codicon or custom image, as a native `iconPath` or a webview data URI). |
| `src/agentsConfigPanel.ts` | The "Configure Agents" `WebviewPanel` (singleton) — form-based editor for the agent list and default agent, backed by the same config-update helpers in `agentRegistry.ts`. |
| `src/naming.ts` | Turns a raw tmux pane title into a sanitized display name, with an ordinal fallback. |
| `src/backend/types.ts` | `SessionBackend`: what the core needs from whatever hosts sessions (create/list/kill/send/capture, plus the command line of an interactive attach client). |
| `src/backend/createBackend.ts` | Picks the backend from `agentSessions.backend` once per activation. |
| `src/tmux/tmuxServer.ts` | The tmux backend: thin wrapper over the `tmux -L agent-sessions` CLI. Owns the bootstrap config file (see below). |
| `src/herdr/herdrBackend.ts`, `rpc.ts` | The herdr-core backend: JSON-RPC to the core through one long-lived `hc connect` bridge (see below). |
| `src/backend/poller.ts` | Polls the backend's session list on an interval (default 1.5s, plus on focus/visibility) and emits `SessionState[]` only when something actually changed. |
| `src/backend/attachPty.ts` | Wraps `node-pty` running the backend's attach client (`tmux attach-session`, `hc attach`) for whichever session is currently active. Disposable — killing it only detaches the client, the session keeps running. If the client ends while its session still runs (user detached it), `TerminalPanel` attaches again. |
| `src/sessionStore.ts` | In-host mirror of session state + the active-session pointer. Owns create/kill/killAll and the "exited session" grace-period auto-removal (see Lifecycle below). |
| `src/sessionTree.ts` | `TreeDataProvider` for the `agentSessions.list` view. Renders a `SessionTreeNode[]` layout: by default the real `SessionTreeItem`s followed by a `NewSessionTreeItem` per configured agent (see below), or one set by a user module (`api.views.setSessionLayout`). Keeps parent/child maps so nested layouts work with `reveal()`, and appends any session a layout omits. |
| `src/terminalPanel.ts` | The single reused `WebviewPanel` + its ext↔webview protocol. |
| `src/webview/main.ts` | Browser-side: xterm.js + fit addon, posts `input`/`resize`, renders `data`/`setActiveSession`/`clear`. |
| `src/settings.ts` | Effective `agentSessions.*` settings: the user dir's `config.json` overlays VS Code settings key by key. `getSetting` / `updateSetting` / `onDidChangeSetting` are the only way core code touches those settings. |
| `src/userLayer/userDir.ts` | Resolves and scaffolds the user dir: rewrites core-managed files (`AGENTS.md`, `.core/`), creates missing user-owned files from `resources/user-layer/templates/`. |
| `src/userLayer/loader.ts` | `UserLayer`: loads `config.json` into the overlay, loads/unloads modules in `extensions/` with a per-module api object, watches both for changes, writes `.state/status.json`. |
| `src/userLayer/hooks.ts` | Registries for user hooks (launch, display name, tree decoration), runtime agents and user actions, plus the try/catch wrappers the core calls them through. |
| `src/userLayer/views.ts`, `nodes.ts` | Custom view slots: `agentSessions.slot1..5` are declared in `package.json`, hidden by `agentSessions.slotN.active` context keys until `api.views.createView` claims one and supplies title/rows at runtime. Title-bar buttons work the same way: a command per (slot, catalogue icon), each gated by an `agentSessions.slotN.button.<icon>` context key, because a button's icon/tooltip is static and a view/title command isn't told which view it was clicked in. Slot count, button limit and icon catalogue live in `src/userLayer/viewSlots.json`; `scripts/view-slots.js` generates the `package.json` entries and the `ViewButtonIcon` type from it. The Sessions list's add/refresh/gear positions (`SessionsButtons`, `api.views.setSessionsButton`) are generated from the same file: each position has the core default command plus a generic `agentSessions.list.button.<icon>` command, and context key `agentSessions.list.button.<icon>` (`custom` / `hidden` / unset) selects which, if either, is shown. Configure Agents lives in the "..." menu. `nodes.ts` is the TreeItem for user-defined rows plus the `nodeClick` / `nodeActions` commands. |
| `src/userLayer/commands.ts`, `repo.ts` | Customize/open/reload/run-action/log/move-settings commands, and git/GitHub setup for the user dir. |
| `src/webview/configMain.ts` | Browser-side for the Configure Agents panel: renders/edits agent cards, posts `save`/`pickCwd`/`pickIcon`/`resetDefaults`. |

### New-session rows live in the same tree, not a separate view

`SessionTreeProvider.getChildren()` returns the real sessions followed by one
`NewSessionTreeItem` per agent from `agentRegistry.getAgentDefinitions()`
(each just a `command: "agentSessions.newSession"` with that agent's id as
the argument), plus a description marking the configured default. An earlier
version tried a second `WebviewViewProvider` stacked under the tree for
this, but that always cost a second collapsible section regardless of
session count; appending to the same flat list means the rows simply shift
down as sessions are added, and it's still a native `TreeItem` (icon,
command, tooltip) with no webview involved. Suppressed entirely when tmux
isn't available, so the existing "tmux not found" `viewsWelcome` still shows
instead.

## User layer

Everything user-specific that must survive upgrades lives in the **user
dir** (default `~/.agent-sessions`, setting `agentSessions.userDir`),
outside the extension's install folder, which VS Code replaces on upgrade.
User-facing details: [customizing.md](customizing.md); the agent-facing
contract: [resources/user-layer/AGENTS.md](../resources/user-layer/AGENTS.md).

Activation order matters: the user dir is scaffolded and `config.json` is
loaded into the settings overlay **before** anything reads a setting (tmux
path and config included); user extension modules load **after** the store
has done its first poll, so `api.sessions.list()` is populated from the
start. Hook changes (`onDidChangeHooks`) trigger a re-poll and tree refresh.

Isolation: every user hook runs inside a try/catch (`hooks.ts`), a module
whose `activate` throws or doesn't settle in 10s is unloaded and reported,
and a broken `config.json` keeps the last good overlay. Hot reload clears
`require.cache` for paths under the user dir only, then loads every module
again.

The public API is `resources/user-layer/agent-sessions.d.ts`, which the core
imports types from directly so the two can't drift. It's copied into
`<user dir>/.core/` at runtime, and `.vscodeignore` re-includes it despite
the blanket `**/*.ts` exclusion.

## tmux session model

- Isolated server: every command runs as `tmux -L agent-sessions …`, so this
  never touches a user's own tmux server.
- One tmux session per agent, named `ag_<12-hex-id>`.
- Every session's environment gets `AGENT_SESSIONS_USER_DIR` and
  `AGENT_SESSIONS_SESSION_ID`, plus whatever `onWillCreateSession` hooks add.
- Metadata lives in tmux user options, not a side-channel file:
  `@agentId` (which `AgentDefinition` launched it) and `@workspace` (a hash
  of the workspace folder paths, used to scope the session list per window).
- The live label comes straight from tmux's own `#{pane_title}`, which tmux
  populates from the agent's OSC 0/2 terminal-title escape sequences — no
  in-host ANSI parsing needed.
- `list-sessions -F` uses `\x1f` (unit separator) as the field delimiter,
  not a space, because pane titles routinely contain spaces.

### Bootstrap config (`build/Release`-style gotcha avoidance)

`TmuxServer`'s constructor writes a small tmux config file into the
extension's `globalStorageUri` and passes it via `-f` on every invocation.
tmux only *applies* `-f` when that invocation is the one that boots the
server — for an already-running server it's silently ignored, which makes
it safe to pass unconditionally instead of special-casing "first call".

The file's contents come verbatim from the user-editable
`agentSessions.tmuxConfig` setting (its default lives in `package.json`) and
are rewritten on every change, but only take effect when tmux next boots its
server. The default sets `status`, `history-limit`, `remain-on-exit`,
`focus-events`, `mouse`, `set-clipboard` and `allow-passthrough`.

`remain-on-exit on` is load-bearing, not cosmetic — see
[learnings.md](learnings.md#tmux-remain-on-exit-is-load-bearing).

## herdr-core session model

With `agentSessions.backend: "herdr"`, sessions are terminals of a
[herdr-core](https://herdr.dev/core/) core instead. The mapping:

| tmux | herdr-core |
|---|---|
| `tmux -L agent-sessions` | `HC_SESSION=agent-sessions` (setting `herdrSession`): a separate core, launched detached (launchd/systemd) by the first `hc` call |
| `new-session -c -e -x -y` | `terminal.run` with `cwd`, `env`, `size`, `no_parent`, `no_notify`; argv is `$SHELL -c "exec <command line>"`, as tmux runs it through the shell |
| `@agentId` / `@workspace` options | labels `agentSessions=1`, `agentId`, `workspace`; `terminal.list` filters by them |
| `remain-on-exit` + `pane_dead_status` | finished terminals stay listed (`state: "finished"`, `exit_code`, `finished_ms`) until `terminal.rm` |
| `pane_title` | `title` (OSC 0/2) |
| — | `status`: the program's own OSC 7501 report, surfaced as `SessionState.agentStatus` |
| `send-keys` / `capture-pane` | `terminal.send` (paste + Enter only) / `terminal.read` |
| `attach-session` | `hc attach ag_<id>` under node-pty (ctrl+\ detaches) |

Calls go through **`hc connect`**, hc's stdin/stdout bridge to the core's
JSON-RPC socket, rather than the socket itself: socket discovery (XDG
runtime dir, Windows pipes) and starting the core stay hc's business, and
the CLI's `hc ls --json` leaves out the labels and status that RPC
`terminal.list` returns. `hc schema` prints the full API.

## Lifecycle

- **Exit detection**: the poller reads `pane_dead` / `pane_dead_status` from
  `list-sessions`. Because of `remain-on-exit`, a dead pane's session stays
  listed (it doesn't vanish the instant the process exits), so `SessionStore`
  can show it as `exited`, notify once, then kill it after a ~2.5s grace
  period (`SessionStore.EXIT_GRACE_MS`).
- **Active-session promotion**: if the active session disappears (killed
  elsewhere, or auto-removed after exiting), `SessionStore` promotes the
  next session in the list, or clears the panel if none remain.
- **Reattach on activate**: the previously-active session id is persisted in
  `workspaceState`; on activation, if it still exists in `list-sessions`,
  `TerminalPanel.show()` is called immediately, spawning a fresh attach-pty.
- **Workspace scoping**: sessions are tagged with `@workspace <hash of the
  sorted workspace-folder paths>` and `list-sessions` is filtered by it, so
  multiple VS Code windows don't show each other's sessions.

## Webview protocol

```
ext → webview:  { type: "setActiveSession" }               // term.reset(), then wait for live data
                { type: "data", chunk }                    // live output
                { type: "clear" }                           // no active session
                { type: "config", fontFamily }              // font changed, live update
ext ← webview:  { type: "ready" }
                { type: "input", data }
                { type: "resize", cols, rows }
```

`config` is sent once right after `ready` (so a freshly opened panel starts
with the correct font before any content is shown) and again whenever
`agentSessions.fontFamily`, `terminal.integrated.fontFamily`, or
`editor.fontFamily` changes while the panel is open — see
`resolveFontFamily()` in `src/terminalPanel.ts` for the inheritance chain.

`TerminalPanel.activate()` deliberately does **not** prefill a
`capture-pane` snapshot before spawning the new attach-pty. tmux always
fully repaints a newly attached client itself, so painting a manual
snapshot first just means the screen is drawn twice in quick succession —
visible as a brief flicker on every session switch. See
[learnings.md](learnings.md#switching-sessions-flickered-drop-the-capture-pane-prefill).
