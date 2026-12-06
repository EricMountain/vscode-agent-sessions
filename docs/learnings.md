# Learnings

Findings from actually building and testing this extension that weren't
obvious from [archive/PLAN.md](archive/PLAN.md) going in. Grouped by area.

## tmux backend

### tmux `remain-on-exit` is load-bearing

**Symptom:** `TmuxServer.createSession()` threw
`no server running on /private/tmp/tmux-501/agent-sessions` for any agent
command that exits quickly (a typo'd binary, `exit 0` right away, etc.).

**Cause:** by default a tmux session is destroyed the instant its sole
pane's process exits. `createSession` creates the session, then makes two
more `set-option -t <name> @agentId/@workspace` calls to tag it — if the
command has already finished by then, the session (and, if it was the only
one, the whole server) is already gone, and those calls fail. This isn't a
rare edge case: it's exactly the "agent command not found" scenario the plan
calls out in its edge-cases section, so it needs to work, not just avoid
crashing.

**Fix:** `set-option -g remain-on-exit on` in the bootstrap config
(`src/tmux/tmuxServer.ts`). A dead pane now stays attached to a live
session (`pane_dead=1`, `pane_dead_status=<exit code>`), so tagging always
succeeds and the exit becomes something `SessionStore` can observe and act
on (notify, then kill after a grace period) instead of a race.

### `tmux -f <config>` is safe to pass unconditionally

`-f` is only *applied* when the invocation is the one that boots the
server; for an already-running server it's silently ignored even if the
file doesn't exist. That means there's no need to special-case "first
call" — just always pass `-f <bootstrapConfigPath>` and write that file
once in the constructor.

Relatedly: `tmux set-option -g ...` does **not** start a server on its own
(unlike `new-session`) — confirmed empirically, not documented anywhere
obvious. Only session-creating commands boot the server.

### `list-sessions -F` needs a real delimiter

Pane titles routinely contain spaces, so a space-separated `-F` format
string is ambiguous to parse back. Using an actual `\x1f` (unit separator)
byte between fields — not the four-character string `\x1f`, the literal
byte, which just works as a normal argv element since these commands go
through `execFile` and never touch a shell — parses unambiguously.

### tmux exposes what you need without attaching

`#{pane_title}` (kept live by the agent's own OSC 0/2 sequences),
`#{pane_dead}` / `#{pane_dead_status}`, and `#{session_created}` (used to
derive a stable creation-order ordinal for the `"<label> N"` fallback name)
are all readable via `list-sessions -F` without ever attaching a client.
Only the *active* session needs a real `attach-pty`.

### Switching sessions flickered: drop the capture-pane prefill

**Symptom:** the terminal pane visibly flickered every time the active
session was switched.

**Cause:** `TerminalPanel.activate()` used to grab a `capture-pane -p -e`
snapshot and write it to the webview immediately (to avoid a blank screen
while the new attach-pty spun up), then spawn the attach-pty. But tmux
always sends a newly-attached client a full repaint of the pane's current
screen regardless — confirmed empirically (see the escape-sequence dump in
[testing.md](testing.md)'s standalone `attach-pty` technique: entering the
alt screen, clearing, and redrawing, sent unconditionally on attach, not
conditional on the underlying program using the alternate screen). So every
switch painted the screen twice in quick succession — the manual snapshot,
immediately followed by tmux's own redraw of the same content — which reads
as a flicker even though the final content is identical.

**Fix:** removed the `capture-pane` prefill entirely (and the now-dead
`TmuxServer.capturePane()` method along with it). `setActiveSession` now
just does `term.reset()` and waits for the attach-pty's own first data
burst to paint the screen — one paint instead of two. The gap is a brief
blank (dark, theme-colored) screen rather than a flash, and in practice
tmux's attach + first redraw completes in well under the time it takes to
notice.

## herdr-core backend

Probed against hc 0.1.23 before writing the backend; the docs at the time
didn't settle these.

### `hc run` doesn't take env, and blocks

The CLI `run` has no `--env` and does not pass the caller's environment to
the program (a probe's `$FOO` came out empty). RPC `terminal.run` takes
`env`, plus `size`, which is one reason the backend speaks RPC. The CLI also
waits for the program unless `--bg`; RPC doesn't wait unless `wait: true`.

### Use `no_parent`, or the agent dies with whoever launched it

A terminal started from inside another hc terminal becomes its child: it
ends with its parent and its parent gets notes typed into it. The extension
host may itself be running under an hc terminal (VS Code launched from one),
so every session is created with `no_parent` and `no_notify`, and the
bridge's env drops `HC_TERMINAL_ID` and `HC_SOCKET`.

### `hc ls --json` is a summary; `terminal.list` is the record

`hc ls` prints `status` as a bare word and omits `labels` and `title`. The
RPC result is full `Terminal` records with `status` as an object
(`state`, `app`, `msg`, `kind`, `progress`).

### The attach client ends on detach and on exit, both with code 0

`hc attach` exits 0 after ctrl+\ (`[detached from ag_…]`) and when the
program ends (`[ag_… finished: exited]`). It fails (exit 11) on a finished
terminal. So `TerminalPanel` decides whether to reattach from a fresh poll,
not from the client's exit code.

### No "type without Enter"

`terminal.send` always pastes then presses Enter, after a person's unsent
draft or ~3 s of quiet, and refuses a `blocked` program unless `force`;
`terminal.keys` presses named keys only. `sendText(..., enter: false)`
therefore rejects under herdr instead of approximating it.

## Packaging

### `.vscodeignore` almost shipped a broken extension

`@homebridge/node-pty-prebuilt-multiarch` ships prebuilt binaries under
`prebuilds/` for **Linux only**. On macOS, `npm install` falls through to
compiling `build/Release/pty.node` from source via `node-gyp`. The first
draft of `.vscodeignore` excluded `node_modules/.../build/**` on the
assumption it was just build-tool cruft — which would have silently
stripped the *only* working native binary for macOS out of the `.vsix`,
while `vsce package` reported success with no warning. Caught by grepping
`vsce ls` output for the package name and noticing `build/Release/pty.node`
wasn't in the list.

Fix: exclude specific junk (`build/*.*`, `build/node-addon-api/**`, `src/`,
`deps/`, `third_party/`) instead of the whole `build/` directory, and keep
`build/Release/pty.node` + `build/Release/spawn-helper` plus the bundled
Linux `prebuilds/`.

### node-pty has no darwin prebuild, but that's OK

The locally-compiled `build/Release/pty.node` is built against whatever
Node.js version ran `npm install` (e.g. system Node 26), not against VS
Code's actual Electron/Node runtime — normally a red flag for native
modules (`NODE_MODULE_VERSION` mismatch). This package uses
`node-addon-api` (N-API), which is ABI-stable across Node/Electron versions
by design, so a single compiled binary is expected to load correctly
regardless of which Node built it. This wasn't independently confirmed
inside actual Electron in this project (see
[testing.md](testing.md#not-yet-verified)) — it's the documented purpose of
N-API, applied here, not a verified fact for this exact binary.

## VS Code integration

### A view container id can collide with a built-in feature

The Activity Bar icon silently failed to render, with no error dialog —
only a console warning: `View container 'agentSessions' requires
'enabledApiProposals: ["chatSessionsProvider"]'`. The installed VS Code's
built-in Copilot extension had already claimed the view container id
`agentSessions` for its own native "chat sessions" feature. Renamed our
container id to `agentSessionsView` (the view id itself, `agentSessions.list`,
and the config namespace `agentSessions.*` were untouched — no collision
reported for either). Worth re-checking if VS Code ships more built-in
"agent"-flavored features in the future; picking a more distinctive
container id up front would have avoided this.

### CSP `style-src` needs `'unsafe-inline'` for xterm.js

A CSP of `style-src ${webview.cspSource}` (no `unsafe-inline`) caused a wall
of "Applying inline style violates the following Content Security Policy
directive" console errors after creating a session. xterm.js's DOM renderer
sets many styles via `element.style.x = y` (cursor, selection, etc.), which
CSP's `style-src` gates regardless of whether it's a `<style>` tag or a JS
`.style` write. Text still rendered in this case, but the blocked styles are
still a correctness bug (cursor/selection appearance), not just noise. Fixed
by adding `'unsafe-inline'` to `style-src` — the documented, standard
requirement for embedding xterm.js in a CSP'd webview.

### Claude Code's IDE integration needs a nudge through tmux

**Symptom:** Claude Code's native IDE integration (selection + active-file
context sent on every prompt, `mcp__ide__getDiagnostics`) never activates
for sessions launched by this extension, even with the official "Claude
Code" VS Code extension installed and its `~/.claude/ide/<port>.lock`
present.

**Cause:** the CLI's auto-connect only fires when it detects it was
launched inside VS Code's own integrated terminal (parent-process /
terminal-program detection). Sessions here are `tmux new-session`
children of the isolated `agent-sessions` tmux server, not of VS Code, so
auto-detect silently fails — confirmed by `lsof`-ing a live session's PID
and seeing no connection to the lock file's port.

**Fix:** set `CLAUDE_CODE_AUTO_CONNECT_IDE=true` in the `claude-code`
agent's `env` (`package.json`'s `agentSessions.agents` default). This
forces a connection attempt regardless of ancestry. Confirmed empirically:
a throwaway tmux session created with that env var opened a live
`127.0.0.1:<lockfile port>` WebSocket connection within seconds of
starting. Requires the lock file's `workspaceFolders` to include the
session's cwd, which holds naturally since `TmuxServer.createSession`
already launches with `-c <cwd>` matching the workspace. Other agent
definitions don't need this var — it's a Claude Code CLI–specific escape
hatch, not general tmux-launch behavior.

**Prerequisite, not just config:** the lock file (`~/.claude/ide/<port>.lock`)
and the WebSocket/MCP server behind it are created by the official
**Claude Code VS Code extension** (`anthropic.claude-code`) when *it*
activates inside a VS Code window — this is not a VS Code core feature,
and this repo's extension doesn't (and can't) provide it itself. Confirmed
by inspecting the lock file's `pid` field: it matched `VSCODE_PID`, i.e.
the extension host process, not anything spawned by tmux or this
extension. Without that extension installed and active in the window,
there is no lock file and nothing listening on any port —
`CLAUDE_CODE_AUTO_CONNECT_IDE=true` then has nothing to connect to and is
a silent no-op; the CLI just runs standalone with no IDE context, no
error. `TmuxServer` never talks to this server directly — it only shapes
the CLI's environment so the CLI's own client logic can find it.

### `onDidChangeWindowState` is not just a focus event

**Symptom:** while sitting on an ordinary editor tab, focus would jump back
to the agent terminal tab roughly 70 seconds later. Once that had happened,
clicking a different tab appeared to do nothing (or switched for one frame
and snapped back); a second click worked.

**Cause:** `WindowState` carries `active` as well as `focused`, and
`onDidChangeWindowState` fires for changes to *either*. VS Code's user
activity tracker flips `active` to false after roughly a minute of no
interaction (30s sampling intervals, hence "~70 seconds", not a round
number) and back to true on the next interaction — both delivered with
`focused: true`. `extension.ts` read those as "the window regained focus"
and ran its refocus branch, which calls `TerminalPanel.restoreFocus()`.
The trigger was `terminalWasActiveOnBlur` never being cleared: once the
user had alt-tabbed away while the terminal panel was the active tab, the
flag stayed true forever. The idle transition then stole focus, and the
click that was supposed to switch tabs was itself the interaction that
flipped `active` back to true, firing another event that immediately undid
the switch. The second click fired no event (the window was already
active), so it stuck — which is what made it look like a tab-switching bug
rather than a focus bug.

**Fix:** track the previous `focused` value and ignore any event where it
didn't change, so pure `active` transitions are no-ops; and make
`terminalWasActiveOnBlur` one-shot, cleared when the focus restore it
describes actually happens. Anything keying off this event that means
"window focus" specifically has to do the edge detection itself — the API
gives no way to subscribe to `focused` alone.

## Testing VS Code with Playwright

### The "temporarily disabled" banner is not workspace trust

A banner reading "All installed extensions are temporarily disabled" with a
"Reload and Enable Extensions" button appeared on every launch, even with
`--disable-workspace-trust` passed. This is VS Code's crash-safety
mechanism: a prior run's forced `app.close()` (via Playwright) counts as an
abnormal exit, so on the *next* launch of the *same* profile, VS Code
disables all extensions (including the one under
`--extensionDevelopmentPath`) pending explicit re-enable. Fix: wipe and
recreate `--user-data-dir` before every launch in a test script, not just
once.

### `app.close()` can hang with a live pty

Ending a driver script with Playwright's `app.close()` reliably hung
(observed running for minutes past a 45-60s `timeout` wrapper) once a
session with a live attach-pty existed. It's isolated to the automation's
graceful-shutdown negotiation, not the extension: everything up to that
call — activation, clicking, session creation, screenshots — completed
normally and the UI stayed responsive throughout, and the extension's own
`deactivate()` is an intentional no-op with no blocking teardown logic.
Treated as a test-harness quirk of driving a large real Electron app via
CDP, not something to "fix" in the extension. Workaround: end scripts with
`process.exit(0)` and clean up the spawned processes from outside (`pkill
-f <profile-dir>`, `tmux -L agent-sessions kill-server`) instead of relying
on `app.close()` to return.

### Command palette fuzzy-matching can select the wrong item on `Enter`

Typing `"Agent Sessions: Kill Session"` into the command palette and
pressing Enter actually ran `"Agent Sessions: Kill All Agent Sessions"` —
it fuzzy-matched and sorted above the literal, better match and was the
highlighted (default) entry. Confirmed both commands are registered
correctly by screenshotting the palette before pressing Enter. Lesson for
future automation: screenshot-verify the highlighted palette entry before
sending `Enter`, or type enough of the string to disambiguate, don't assume
the literal substring you typed wins.
