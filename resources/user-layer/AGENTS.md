<!--
  Managed by the Agent Sessions VS Code extension. Rewritten on every
  activation and replaced on upgrade: do not edit. Put notes in
  AGENTS.local.md instead.
-->

# Customizing Agent Sessions (instructions for coding agents)

You are in the **user dir** of the *Agent Sessions* VS Code extension (by
default `~/.agent-sessions`; the path is also in `$AGENT_SESSIONS_USER_DIR`
inside every session the extension starts). The extension runs coding agents
(maybe you) in sessions shown in a VS Code side bar and terminal tab. The
sessions live outside VS Code in a *backend*: a private tmux server by
default, or a herdr-core core (`backend: "herdr"`).

This folder is how the extension is reconfigured and extended **live, while
VS Code is running**, without touching the extension's own code. Everything
you change here survives extension upgrades: upgrades replace the core, never
this folder.

Read `AGENTS.local.md` first: it holds notes about this particular user's
setup left by the user or earlier agents.

## What you may edit

| Path | Owner | Notes |
| --- | --- | --- |
| `config.json` | user | Settings. Re-read automatically on save. |
| `extensions/` | user | JavaScript modules that extend the extension. Reloaded automatically on save. |
| `AGENTS.local.md` | user | Notes for future agents. Keep it current. |
| `CLAUDE.md`, `.gitignore`, `jsconfig.json`, anything else you add | user | Created once if missing, never overwritten. |
| `AGENTS.md` (this file) | core | Rewritten by the extension. **Don't edit.** |
| `.core/` | core | API typings, config schema, examples, `VERSION`. Rewritten by the extension. **Don't edit.** |
| `.state/` | core | `status.json` and `log.txt`: read them to check your work. |

**Never edit the installed extension** (`~/.vscode/extensions/eric-mountain.agent-terminal-sessions-*`
or similar): VS Code deletes that folder on every upgrade. If something truly
can't be done from here, see "Changing the core" below.

## Checking your work

You can't see VS Code's UI, so the extension reports to files:

1. Save your change.
2. Wait about a second (changes are debounced by 300ms).
3. Read `.state/status.json`. Check `writtenAt` is newer than your save, then:
   - `config.ok`, `config.error`, `config.warnings`, `config.keys` (what config.json is applying);
   - `extensions[]`: one entry per module with `status` `active`, `error` (with the stack in `error`) or `skipped`;
   - `actions[]`: user actions currently registered.
4. Read the end of `.state/log.txt` for `api.log()` output and hook errors (a
   hook that throws is logged and skipped, never fatal).

If `status.json` didn't update, auto-reload may be off
(`agentSessions.autoReloadUserExtensions`): ask the user to run **Agent
Sessions: Reload User Config and Extensions** from the Command Palette.

## Reconfiguring: `config.json`

A JSON object whose keys are the extension's `agentSessions.*` settings
without the prefix. A key here **wins over** the same setting in VS Code's
settings, so this file is the portable, version-controlled source of truth.
Full schema with descriptions and defaults: `.core/config.schema.json`.
Strict JSON: no comments, no trailing commas. Unknown keys are ignored with a
warning in `status.json`.

| Key | What it does | Takes effect |
| --- | --- | --- |
| `agents` | Launchable agents: `[{ id, label, command, args?, icon?, iconPath?, cwd?, env? }]`. `icon` is a codicon id. | immediately |
| `defaultAgentId` | Agent started by the Sessions "+" button (unless a module overrides it) and by **New Agent Session**. | immediately |
| `followTerminalTitle` | Label sessions from the agent's terminal title. | next poll |
| `confirmKill` | Ask before killing a session. | immediately |
| `pollIntervalMs` | How often the backend is polled. | immediately |
| `fontFamily`, `fontSize` | Terminal tab font; empty/0 inherit VS Code's terminal font. | immediately |
| `coalesceCursorRedraws` | Smooth cursor flicker from animated status lines. | immediately |
| `tmuxConfig` | Contents of the extension's private tmux.conf. **Keep `remain-on-exit on`.** | only when the tmux server restarts, which kills every session: tell the user rather than forcing it |
| `tmuxPath` | tmux binary. | window reload |
| `backend` | `"tmux"` or `"herdr"` (herdr-core). Sessions in the other backend keep running but aren't shown. | window reload |
| `herdrPath` | herdr-core client `hc`. | window reload |
| `herdrSession` | herdr-core session (`HC_SESSION`) hosting the sessions; `"default"` shares the user's own core. | window reload |

Example:

```json
{
  "$schema": "./.core/config.schema.json",
  "defaultAgentId": "claude-code",
  "agents": [
    { "id": "claude-code", "label": "Claude Code", "command": "claude", "icon": "claude",
      "env": { "CLAUDE_CODE_AUTO_CONNECT_IDE": "true" } },
    { "id": "codex", "label": "Codex", "command": "codex", "icon": "agent" }
  ]
}
```

Setting `agents` here replaces the whole list (it doesn't merge with VS
Code's). `userDir` and `autoReloadUserExtensions` can only be set in VS Code
settings, since they locate and control this folder.

## Coding: `extensions/`

Each entry in `extensions/` is a CommonJS module loaded into VS Code's
extension host:

- `extensions/<name>.js` (or `.cjs`), or
- `extensions/<name>/` with an `index.js` or a `package.json` `main`. Use a
  folder when a module needs several files or npm dependencies (`npm install`
  inside that folder; `node_modules/` is gitignored).

A name starting with `_` or `.` is skipped: rename `foo.js` to `_foo.js` to
disable a module without deleting it. Modules load in name order.

Minimal module:

```js
// @ts-check
/** @param {import("../.core/agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  api.log("hello from", api.moduleName);
};
exports.apiVersion = 1; // the API version this module was written for
```

(From a folder module, the typings path is `../../.core/agent-sessions`.)

`activate(api)` may be async and may return a disposable. Everything you
register through `api` is undone automatically when the module unloads; for
anything you create with the raw VS Code API (`api.vscode`), push the
disposable onto `api.subscriptions`. An optional `deactivate()` export runs on
unload.

On any change under `extensions/`, **all** modules are unloaded and loaded
again from scratch (Node's require cache is cleared for this folder), so
module-level state does not survive a reload. Persist anything that must
survive in a file of your own in this folder, or in `api.vscode` storage.

### The API

The authoritative reference is `.core/agent-sessions.d.ts`: read it before
writing code. Overview:

| Member | Use |
| --- | --- |
| `api.vscode` | The full VS Code extension API (`window`, `commands`, `workspace`, `env`, ...). |
| `api.log(...)` | Write to `.state/log.txt` and the "Agent Sessions" output channel. |
| `api.settings.get/update/onDidChange` | Effective settings (config.json over VS Code). `update` writes where the key already lives. |
| `api.agents.list()` / `register(def)` | Launchable agents; register extra ones at runtime (not persisted). |
| `api.sessions.list/get/getActiveId` | Sessions in the current VS Code window. |
| `api.sessions.create(agentId?, {cwd?})` / `select` / `kill` | Drive sessions. |
| `api.sessions.sendText(id, text, {enter?})` | Type into a session (literal text). |
| `api.sessions.capture(id, {scrollback?})` | Read a session's screen as plain text. |
| `api.sessions.onDidChange/onDidCreate/onDidExit` | Lifecycle events. |
| `api.hooks.onWillCreateSession(ctx => ...)` | Edit `ctx.cwd`, `ctx.args`, `ctx.env` before a session launches. May be async. |
| `api.hooks.displayName((session, current) => string?)` | Rename sessions in the list. Synchronous, runs every poll. |
| `api.hooks.decorateSessionItem((session, item) => ...)` | Set `description`, `tooltip`, `iconPath` on a session's row. Synchronous. |
| `api.views.setSessionLayout(input => nodes)` | Restructure the session list: groups, nesting, ordering, your own rows. See below. |
| `api.views.createView({ title, getChildren })` | Add a section of your own to the Agent Sessions side bar. See below. |
| `api.views.setSessionsButton(icon, { run } \| null)` | Repurpose or hide the Sessions list's "+" / refresh buttons, or add a gear button. See below. |
| `api.actions.register({ id, label, run })` | Add an action to **Agent Sessions: Run User Action...**, also runnable as command `agentSessions.user.<id>`. |

Worked examples you can copy into `extensions/`: `.core/examples/`
(`session-age.js`: label hooks; `launch-env.js`: launch hook and a runtime
agent; `broadcast.js`: actions, sendText, capture, exit events;
`group-by-agent.js`, `group-by-project.js`: session layouts;
`github-prs.js`: a custom view of the user's open pull requests).

### Restructuring the session list

`api.views.setSessionLayout(layout)` replaces how the Agent Sessions list is
built. `layout` receives `{ sessions, activeId, agents, defaultAgentId,
defaultLayout() }` and returns an array of nodes:

| Node | Rendered as |
| --- | --- |
| `{ type: "session", sessionId }` | A session row (click to open, bin to kill), as usual. |
| `{ type: "newSession", agentId }` | A "New session" row for that agent. |
| `{ type: "separator" }` | A divider line. |
| `{ type: "group", id, label, children, collapsed?, description?, tooltip?, icon?, actions? }` | A collapsible group; nest as deep as you like. |
| `{ type: "item", id, label, onClick?, url?, description?, tooltip?, icon?, actions? }` | A row of your own. |

- Group by anything you can compute from `SessionInfo` (`agentId`, `cwd`,
  `title`, `status`...) or from your own state. Call the returned handle's
  `refresh()` when that state changes.
- `id`s must be unique within the list and stable across calls (VS Code
  remembers which groups are expanded by id).
- The layout runs synchronously on every change. Keep it cheap: cache any
  file system lookups, never call a process from it.
- Safety nets: a session the layout leaves out is appended at the end (an
  agent can never disappear from the list), and if the layout throws, the
  default flat layout is used and the error is logged. Only one layout is
  active: the last one set wins.
- `defaultLayout()` returns the built-in nodes, handy for small tweaks
  (e.g. moving the "new session" rows to the top).

### Adding views to the side bar

`api.views.createView({ title, getChildren, message?, refreshIntervalSeconds?, buttons? })`
adds a section of your own to the Agent Sessions side bar, below the
session list: a list of PRs, CI runs, tickets, notes, whatever the user
wants. It returns a handle with settable `title`, `message` (text above the
rows) and `badge` (number on the activity-bar icon), plus `refresh()`.

- `getChildren(node?)` returns the root rows when `node` is undefined. It may
  be async, so this is where you call `gh`, `curl`, read files...
- A row (`ViewNode`) has `id` (unique among its siblings), `label`, and
  optionally `description`, `tooltip`, `icon` (codicon id), `children`
  (rows known up front, shown expanded) or `hasChildren: true` (fetched by
  calling `getChildren(row)` when expanded), `collapsed`, `onClick` or `url`
  (opened in the browser on click), and `actions: [{ label, run }]`, shown
  through the row's inline "..." button and context menu.
- If `getChildren` throws, the error is shown as the view's message and
  logged; the next refresh clears it.
- With `refreshIntervalSeconds` (minimum 5), rows refresh periodically, but
  only while the view is visible. Keep intervals polite to APIs (300s is a
  good default for GitHub).
- There are **5 slots** (VS Code needs every view declared in advance).
  `createView` throws when all are in use. A slot is freed when its module
  unloads.
- The user can drag sections to reorder them and collapse or hide them
  from the side bar's "..." menu; you can't set the order from code.

#### Title-bar buttons

Each custom view can show up to **5 buttons** next to its title: pass
`buttons: [{ icon, run }]` to `createView`, or call `view.addButton({ icon,
run })` later (dispose the result to remove the button).

VS Code fixes a title-bar button's icon and tooltip at install time, so
`icon` must come from this catalogue, and the tooltip is always the one
listed next to it:

| `icon` | Tooltip | | `icon` | Tooltip |
| --- | --- | --- | --- | --- |
| `refresh` | Refresh | | `sync` | Sync |
| `add` | Add | | `copy` | Copy |
| `search` | Search | | `link-external` | Open in Browser |
| `filter` | Filter | | `github` | Open on GitHub |
| `sort-precedence` | Sort | | `eye` | Toggle Visibility |
| `list-tree` | Change Grouping | | `clear-all` | Clear |
| `edit` | Edit | | `gear` | Settings |
| `play` | Run | | `info` | Info |

(`ViewButtonIcon` in `.core/agent-sessions.d.ts` is the authoritative list.)

- Pick the icon whose tooltip describes what your button does; if none
  fits, use a row `action` or a user action instead of a misleading button.
- Each icon at most once per view. Buttons appear in the catalogue order
  above, whatever order you add them in.
- `run` may be async. If it throws, the user sees an error and it's logged.
- Buttons go away with their view (module unload/reload).

#### The Sessions list's own buttons

The Sessions list's title bar has three button positions a module can take
over with `api.views.setSessionsButton(icon, button)`:

| `icon` | Default | Tooltip while overridden |
| --- | --- | --- |
| `add` | New Agent Session with the default agent | Add |
| `refresh` | Refresh the session list | Refresh |
| `gear` | hidden | Settings |

- `setSessionsButton("add", { run: () => ... })` changes what the button
  does, e.g. creating a project instead of a session. While overridden, the
  tooltip is the generic one above (VS Code fixes tooltips at install time).
- `setSessionsButton("add", null)` hides the button.
- Dispose the returned handle, or unload the module, to restore the
  default. If several modules set the same button, the last one wins (and
  the replacement is logged).
- **Configure Agents** is always in the Sessions "..." menu, as are the
  user-dir commands; those can't be removed. Neither can the "New session"
  rows' behaviour or `agentSessions.newSession` itself: a module can hide
  the rows with a session layout and repoint the `add` button instead.

### Rules for modules

- **Never block the event loop.** Modules run in VS Code's shared extension
  host: an infinite loop or long synchronous work freezes every extension in
  the window. Use async I/O; keep `displayName`/`decorateSessionItem` hooks
  trivially cheap.
- `activate` must settle within 10 seconds or the module is marked failed.
- Don't kill the session you're running in (`$AGENT_SESSIONS_SESSION_ID`), and
  don't run `tmux -L agent-sessions kill-server` (or `hc server stop` on
  the extension's herdr-core session): that ends every agent, including you.
- With the herdr backend, `api.sessions.sendText` only works with
  `{ enter: true }`, and `session.agentStatus` carries what the agent reports
  about itself (working, blocked, done...). Under tmux it is always absent.
- Don't change `item.id`, `item.command` or `item.contextValue` in
  `decorateSessionItem` (they're reset anyway).
- Ask the user before adding anything that sends data off the machine or
  types into other agents' sessions on its own.

### Keybindings

A user action is a real command, so the user can bind it in their VS Code
`keybindings.json` (which lives outside this folder):

```json
{ "key": "ctrl+alt+b", "command": "agentSessions.user.broadcast" }
```

Tell the user the snippet rather than editing their keybindings yourself,
unless they asked you to.

## What can't be done from here

VS Code reads some things only from an extension's `package.json` at
install time: Command Palette entries with their own titles, menu items on
arbitrary views, new setting keys, views beyond the 5 slots or outside the
Agent Sessions side bar. User modules can't add those. The usual
substitutes: a user action (palette via **Run User Action...**, keybinding
via `agentSessions.user.<id>`), row `actions` for per-row menus,
`api.vscode.window.createWebviewPanel` / `createStatusBarItem` /
`showQuickPick` for other UI, and a JSON file of your own in this folder for
extra settings.

## Changing the core

If the request needs a change to the extension itself (a bug, a missing API,
something `package.json` must declare), don't patch the installed copy. Tell
the user, and suggest a change to the source at
<https://github.com/EricMountain/vscode-agent-sessions>: its own `AGENTS.md`
covers building it. Where a small workaround in `extensions/` is possible,
offer that in the meantime and note it in `AGENTS.local.md`.

## Keeping this folder in git

This folder is designed to be a git repository, ideally a private GitHub
repo, so the user's setup is versioned and portable across machines. The
**Agent Sessions: Set Up Config Repository...** command does it in one step
(new private repo via `gh`, or clone an existing one on a new machine). By
hand:

```sh
cd "$AGENT_SESSIONS_USER_DIR"
git init -b main && git add -A && git commit -m "Agent Sessions config"
gh repo create agent-sessions-config --private --source . --push
```

`.gitignore` already excludes `.core/`, `AGENTS.md` and `.state/`, which the
extension regenerates. When the folder is a repo:

- Commit each coherent change with a descriptive message after you've
  checked `status.json`.
- Don't push, force-push, or rewrite history unless the user asked you to.
- Never commit secrets (API keys in `env`, tokens). If an agent needs one,
  reference an environment variable the user sets elsewhere, or a file
  that's gitignored.

## Upgrades and compatibility

- `.core/VERSION` is the installed core version; `.core/agent-sessions.d.ts`
  is the API it provides; `api.apiVersion` is the API version number.
- New API members are added without changing `apiVersion`. A breaking change
  bumps it; a module exporting a higher `apiVersion` than the core provides
  is skipped with a clear error, rather than half-working.
- After an upgrade, re-read `.core/agent-sessions.d.ts` before relying on
  your memory of the API, and check `status.json` for modules that stopped
  loading.

## Environment

Every session started by the extension has:

- `AGENT_SESSIONS_USER_DIR`: absolute path of this folder.
- `AGENT_SESSIONS_SESSION_ID`: this session's id. The backend names the
  session `ag_<id>`: a tmux session on socket `agent-sessions`, or a
  herdr-core terminal (`HC_SESSION=agent-sessions hc get ag_<id>`, or the
  `herdrSession` setting's value).

The **Customize with an Agent...** command (sparkle icon in the Agent
Sessions view) starts an agent with this folder as its working directory:
that's probably how you got here.
