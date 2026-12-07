# Customizing Agent Sessions (and letting agents do it)

Agent Sessions can be reconfigured and extended **live**, by you or by a
coding agent, through a folder you own: the **user dir** (`~/.agent-sessions`
unless `agentSessions.userDir` says otherwise).

```
~/.agent-sessions/
├── config.json        yours: overrides for agentSessions.* settings
├── extensions/        yours: JavaScript modules extending the extension
├── AGENTS.local.md    yours: notes for agents about your setup
├── CLAUDE.md          yours: imports AGENTS.md + AGENTS.local.md for Claude Code
├── .gitignore, jsconfig.json
├── AGENTS.md          core: how agents should customize things (rewritten on activation)
├── .core/             core: API typings, config schema, examples, VERSION
└── .state/            core: status.json + log.txt (what loaded, what failed)
```

## Why upgrades don't lose your changes

VS Code installs each extension version into a fresh folder and deletes the
old one, so anything edited there is lost on upgrade. The user dir is
outside it. On each activation the extension refreshes only the files it
owns there (`AGENTS.md`, `.core/`, `.state/`) and creates any of *your*
files that are missing from templates, without ever overwriting one.

## Letting an agent do it

Click the sparkle icon in the Agent Sessions view (**Agent Sessions:
Customize with an Agent...**). It starts an agent with the user dir as its
working directory, where it finds `AGENTS.md` explaining what it may edit,
the API, and how to verify its work. Then just ask, e.g.:

- "Add a Gemini CLI agent and make it the default."
- "Show how long each session has been running in the list."
- "Add an action that sends the same prompt to every running session, and
  give me a keybinding for it."
- "Set `IS_SANDBOX=1` for every Claude session started in ~/sandbox."
- "Group my sessions by project, with a 'new session here' action on each."
- "Add a view listing PRs where my review is requested, grouped by repo."

Agents in ordinary sessions can find the folder too: every session gets
`AGENT_SESSIONS_USER_DIR` (and `AGENT_SESSIONS_SESSION_ID`) in its
environment.

## `config.json`

Any `agentSessions.*` setting, minus the prefix. A key set here wins over VS
Code settings; keys not set here fall through to them. Edits apply on save,
and the Configure Agents UI writes back to `config.json` for keys that live
there. `.core/config.schema.json` gives completion and validation in VS
Code.

To move what you've already set in VS Code user settings into this file, run
**Agent Sessions: Move Settings to User Config Folder**.

## `extensions/`

Each `*.js` file, or folder with an `index.js`, is a CommonJS module with an
`activate(api)` export, loaded into the extension host at startup and
reloaded whenever anything under `extensions/` changes. The API lets a
module restructure the session list into any tree (by agent, by project,
your own groups and rows), add up to five side-bar sections of its own
(e.g. open pull requests via `gh`), each with up to five title-bar
buttons, repurpose or hide the Sessions list's own "+" and refresh buttons
(or add a gear button), react to session lifecycle events,
rename and decorate sessions in the list, adjust how sessions launch, register agents, type into and read
sessions, and add actions (run via **Agent Sessions: Run User Action...** or
bound to keys as `agentSessions.user.<id>`). The full VS Code API is
available as `api.vscode`. Reference: `.core/agent-sessions.d.ts` and the
user dir's `AGENTS.md`; examples in `.core/examples/`.

User modules are ordinary code running with your privileges inside VS Code,
like any extension you install. Review what an agent writes there.

## Keeping it in a GitHub repo

Run **Agent Sessions: Set Up Config Repository...**:

- **Create a new private GitHub repository**: `git init`, first commit, then
  `gh repo create --private --source . --push` (needs the
  [GitHub CLI](https://cli.github.com), signed in).
- **Clone an existing repository**: on a second machine, replaces a fresh
  user dir with a clone of your repo (an already-customized dir is moved
  aside to a `.backup-<timestamp>` folder first, after asking).
- **Local git repository only**.

Alternatively clone anywhere you like and point `agentSessions.userDir` at
it. The generated `.gitignore` leaves out the core-managed files, so the
repo only ever holds your own changes; after an upgrade it shows no diff.

## Commands

| Command | |
| --- | --- |
| Customize with an Agent... | Start an agent in the user dir. |
| Open User Config Folder | Open it in a new window, reveal it, or edit `config.json`. |
| Reload User Config and Extensions | Force a reload (normally automatic). |
| Run User Action... | Pick from actions registered by user modules. |
| Show User Extensions Log | The "Agent Sessions" output channel (same as `.state/log.txt`). |
| Set Up Config Repository... | See above. |
| Move Settings to User Config Folder | See above. |

Settings that only VS Code settings can hold: `agentSessions.userDir`
(machine-scoped; reload the window after changing it) and
`agentSessions.autoReloadUserExtensions`.
