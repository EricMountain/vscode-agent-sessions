# Agent Sessions

Manage independent terminal sessions running interactive coding agents
(Claude Code and others) from a dedicated view in VS Code — sessions survive
window reloads, and even quitting VS Code entirely, by living in a
persistent [tmux](https://github.com/tmux/tmux) server outside the editor.

## Why

Long-running coding-agent sessions (Claude Code, etc.) don't like being tied
to VS Code's own terminal lifecycle: a window reload or an accidental
restart kills the process and loses your in-progress conversation. Agent
Sessions launches each agent inside an isolated tmux server instead, and the
extension host is just a disposable viewer onto it — reload the window as
often as you like, the agents keep running and reattach automatically.

## Features

- **New Agent Session** — launch one of several configured agent CLIs
  (defaults: Claude Code, Codex, opencode, pi), each in its own tmux session.
- **Pick the agent type per session** — a "New session" row per configured
  agent sits at the bottom of the session list (shifting down as more
  sessions are added); the toolbar "+" launches the configured default
  agent (user extensions can repurpose the "+" and refresh buttons, or add
  a gear button, see [docs/customizing.md](docs/customizing.md)).
- **Persistent across reloads** — sessions live in a tmux server independent
  of the extension host; the previously active session reattaches
  automatically on activation.
- **Live session list** — a tree view in the Activity Bar showing every
  running session, labeled from the agent's own terminal title, with a
  per-agent icon, exit detection, and one-click kill.
- **Integrated terminal panel** — a reused webview tab (via `xterm.js`)
  renders the active session's live output and forwards your input/resize
  back to tmux.
- **Configurable agents, with a UI** — **Configure Agents** (in the
  Agent Sessions view's "..." menu) opens an editor for the agent list: id, label, command, args, working
  directory, environment variables, an icon (built-in codicon or a custom
  image), and which one is the default — no hand-editing `settings.json`
  required, though that still works too.
- **Customizable by agents, live** — a folder you own (`~/.agent-sessions`)
  holds `config.json` (overrides for every setting) and `extensions/`
  (JavaScript modules using a small API to restructure the session list,
  e.g. grouped by project or agent; add side-bar views of your own, e.g.
  your open GitHub PRs; add actions; hook session launches; drive
  sessions...). Both reload on save. It
  ships an `AGENTS.md` that tells coding agents how to change all of it, so
  you can just ask: the sparkle icon starts an agent right there. Upgrades
  never touch the folder, and one command puts it in a private GitHub repo.
  See [docs/customizing.md](docs/customizing.md).

## Requirements

- macOS or Linux (Windows is out of scope — tmux isn't available there).
- [tmux](https://github.com/tmux/tmux) reachable on `PATH` (or point
  `agentSessions.tmuxPath` at it). The extension checks `tmux -V` on
  activation and disables "New Agent Session" with an error if it's missing.
  Or, instead of tmux, [herdr-core](https://herdr.dev/core/) with
  `agentSessions.backend` set to `"herdr"` (see below).
- At least one agent CLI installed and on `PATH` — defaults include `claude`
  (Claude Code), `codex`, `opencode`, and `pi`; only the ones you actually
  have installed matter, and unwanted defaults can be removed via Configure
  Agents.

## Getting started

1. Install the extension and make sure `tmux` is on `PATH`.
2. Open the **Agent Sessions** icon in the Activity Bar.
3. Click one of the "New session" rows at the bottom of the list for the
   agent type you want (or the toolbar "+", which launches the configured
   default agent; or run `Agent Sessions: New Agent Session`
   from the Command Palette).
4. The session opens in the terminal panel and appears in the list. Switch
   between sessions by selecting them in the tree; kill one with the trash
   icon, or all of them via `Agent Sessions: Kill All Agent Sessions`.

Sessions keep running in their tmux server even if you close the panel,
reload the window, or quit VS Code — reopen the workspace and they're still
there.

## Configuration

The friendliest way to edit these is the **Configure Agents** command (in
the Agent Sessions view's "..." menu, or `Agent Sessions: Configure Agents`
from the Command Palette) — an in-editor form for the agent list and the default
agent, instead of hand-editing JSON. Everything is still backed by regular
settings under `agentSessions.*` (Settings UI → search "Agent Sessions", or
edit `settings.json` directly). Any of them can instead be set in
`config.json` in your user config folder, where it wins over `settings.json`
and can be kept in git; see [docs/customizing.md](docs/customizing.md):

| Setting | Default | Notes |
| --- | --- | --- |
| `agentSessions.agents` | Claude Code, Codex, opencode, pi | Array of `{ id, label, command, args?, icon?, iconPath?, cwd?, env? }`. `icon` is a codicon id (e.g. `"terminal"`, `"rocket"`); `iconPath` (absolute, `~`-relative, or workspace-relative path to an svg/png/etc.) overrides it with a custom image. |
| `agentSessions.defaultAgentId` | `"claude-code"` | Id of the agent launched by the toolbar "+" and by `New Agent Session` when invoked with no explicit agent. Pick a specific type instead via the "New session" rows at the bottom of the session list. |
| `agentSessions.followTerminalTitle` | `true` | Derive the session label from the agent's own terminal title (OSC 0/2) instead of a static `"<label> N"` name. |
| `agentSessions.confirmKill` | `false` | Ask before killing a single session. `Kill All Agent Sessions` always confirms via a modal, regardless of this setting. |
| `agentSessions.backend` | `"tmux"` | What hosts the sessions: `"tmux"`, or `"herdr"` for a [herdr-core](https://herdr.dev/core/) core (see below). Window reload. |
| `agentSessions.tmuxPath` | `"tmux"` | Path to the tmux binary, if not on `PATH`. |
| `agentSessions.herdrPath` | `"hc"` | Path to herdr-core's `hc`, if not on `PATH`. |
| `agentSessions.herdrSession` | `"agent-sessions"` | herdr-core session (`HC_SESSION`) for the sessions. `"default"` shares the core your shell's `hc` and the herdr apps use. |
| `agentSessions.pollIntervalMs` | `1500` | Background poll interval for session state/title updates (also polls on window focus and when the view becomes visible). |
| `agentSessions.fontFamily` | `""` | Terminal pane font. Empty inherits `terminal.integrated.fontFamily`, then `editor.fontFamily`, then falls back to `\"CaskaydiaCove Nerd Font Mono\"`. Applies live — no reload needed. |
| `agentSessions.userDir` | `""` (= `~/.agent-sessions`) | Your customization folder; see [docs/customizing.md](docs/customizing.md). Only settable here. |
| `agentSessions.autoReloadUserExtensions` | `true` | Reload user extension modules when files under `extensions/` change. |
| `agentSessions.coalesceCursorRedraws` | `true` | Collapse rapid cursor show/hide escape sequences (e.g. Claude Code's animated status line redrawing several times a second while processing) into a single change after a brief pause, instead of flashing the cursor on every redraw. Disable to forward every cursor visibility change unmodified. |

## herdr-core backend

With `"agentSessions.backend": "herdr"`, sessions are
[herdr-core](https://herdr.dev/core/) terminals instead of tmux sessions:
`hc` must be installed (`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`).
The core runs detached from VS Code, so sessions survive reloads and quits
just as with tmux. In addition:

- Agents that report their state with OSC 7501 (the herdr Program Status
  Protocol) show it in the session list: `working`, `blocked: permission`,
  `done`... Nothing is guessed from the screen; an agent that doesn't
  report shows no status.
- Inspect or drive sessions from a shell with
  `HC_SESSION=agent-sessions hc ls` / `hc attach ag_<id>`, or set
  `agentSessions.herdrSession` to `"default"` to share the core the herdr
  apps use.
- In the terminal tab, `ctrl+\` is hc's detach key: the tab reattaches by
  itself.

Switching backends doesn't move running sessions: they keep running in the
backend they started in and reappear when you switch back.

## Uninstalling / cleaning up

Sessions live in a dedicated tmux server, independent of the extension.
Uninstalling the extension does **not** stop running agents. To kill
everything:

```bash
tmux -L agent-sessions kill-server
```

(or run `Agent Sessions: Kill All Agent Sessions` before uninstalling). The
tmux server also exits on its own once its last session ends. With the
herdr backend: `HC_SESSION=agent-sessions hc server stop`.

## Troubleshooting

### Bottom panel pops open randomly

**The bottom Panel keeps popping open with a terminal while an agent is
working, stealing focus from the Agent Sessions tab.**

This extension only ever renders sessions in its own webview tab and never
creates or reveals a native VS Code terminal.

If you also have the official
[Claude Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)
extension installed, check its `claudeCode.useTerminal` setting. When set to
`true`, that extension runs the `claude` CLI in a real integrated terminal
instead of its own native UI, and VS Code reveals the Panel group each time
that terminal needs to run or update. For some reason (IDE integration?), that seems to interfere
with processing of a prompt in a session run by this extension. Set
`"claudeCode.useTerminal": false` in `settings.json` to have it use its native UI
instead, which doesn't touch the Panel.

## Building and testing locally

Needs Node.js 24+, npm, tmux, and on macOS the Xcode command line tools
(`node-pty` is compiled from source there).

```bash
npm ci               # install dependencies (compiles node-pty on macOS)
npm run compile      # type-check; this is what CI runs
npm run build        # production bundle into out/ and media/*/main.js
npm run watch        # rebuild on every save while developing
```

### Run it in VS Code

Open this folder in VS Code and press **F5** (the "Run Extension" launch
configuration). It builds with source maps and opens an **Extension
Development Host** window running your copy of the extension instead of any
installed one. After changing code, rebuild (or keep `npm run watch`
running) and run **Developer: Reload Window** in that window.

From a terminal, the equivalent is:

```bash
npm run build:dev
code --extensionDevelopmentPath="$PWD" --user-data-dir=/tmp/agent-sessions-dev /path/to/some/project
```

`--user-data-dir` gives the test window its own settings, so nothing you
change there touches your real VS Code profile. To keep your real user
config folder out of it too, set `agentSessions.userDir` in that window to
a scratch folder such as `/tmp/agent-sessions-userdir`.

### What to check

There's no automated test suite yet; [docs/testing.md](docs/testing.md) has
the methodology (including driving tmux without VS Code). A quick smoke
test in the development window:

1. Start a session from a "New session" row; it shows live output in the
   terminal tab and appears in the list.
2. Run **Developer: Reload Window**; the session is still there and
   reattaches.
3. Kill it with the bin icon.
4. User layer: copy an example from `<userDir>/.core/examples/` into
   `<userDir>/extensions/` (e.g. `group-by-agent.js`). The list
   restructures within a second, and `<userDir>/.state/status.json` reports
   the module `active`. Delete it, and the list goes back to normal.

The development window uses the same tmux server (`tmux -L agent-sessions`)
as an installed copy. Sessions are scoped per workspace folder, so open a
different folder in the test window from the ones your real agents are
working in.

### Package and install

```bash
npm run package                                     # builds a .vsix
code --install-extension agent-terminal-sessions-*.vsix
```

More detail: [docs/building.md](docs/building.md).

## More documentation

- [docs/customizing.md](docs/customizing.md) — the user config folder,
  user extensions, letting agents customize the extension, keeping it in a
  GitHub repo.
- [AGENTS.md](AGENTS.md) — for coding agents working on this repository.

- [docs/architecture.md](docs/architecture.md) — how sessions, tmux, and the
  webview terminal fit together.
- [docs/building.md](docs/building.md) — build from source, package a
  `.vsix`.
- [docs/installing.md](docs/installing.md) — installation options and
  requirements in more detail.
- [docs/testing.md](docs/testing.md) — manual/automated testing notes.
- [docs/learnings.md](docs/learnings.md) — non-obvious findings from
  building and testing this extension.

## License

MIT — see [LICENSE](LICENSE).
