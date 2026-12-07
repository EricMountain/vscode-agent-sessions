# AGENTS.md

Instructions for coding agents working in **this repository**, the source of
the Agent Sessions VS Code extension.

> Customizing an installed copy for a user instead? Don't change this repo.
> Work in their user dir (`$AGENT_SESSIONS_USER_DIR`, default
> `~/.agent-sessions`) following the `AGENTS.md` there, whose source is
> [resources/user-layer/AGENTS.md](resources/user-layer/AGENTS.md).

## Layout

- `src/`: the extension (TypeScript, bundled by esbuild). Start with
  [docs/architecture.md](docs/architecture.md).
- `src/userLayer/`: loads the user dir: `config.json` overlay, user extension
  modules, hooks, status reporting, config-repo setup.
- `src/settings.ts`: the only way core code should read or write an
  `agentSessions.*` setting (`getSetting`, `updateSetting`,
  `onDidChangeSetting`), so values from `config.json` work everywhere.
- `resources/user-layer/`: shipped into the user dir at runtime.
  `agent-sessions.d.ts` is the public user-extension API **and** the types
  the core compiles against; `AGENTS.md` is the guide for agents
  customizing a user's install; `examples/` and `templates/`.
- `docs/`: architecture, building, testing, learnings.

## Build and check

```sh
npm ci
npm run compile   # type-check (CI runs this)
npm run build     # bundle to out/ and media/*/main.js
```

Manual testing: [docs/testing.md](docs/testing.md). Never run tmux tests
against the real `agent-sessions` socket: you are probably running inside
it. Use `tmux -L <throwaway>`.

## Rules for changes

- Read settings via `getSetting()` and react via `onDidChangeSetting()`,
  never `vscode.workspace.getConfiguration("agentSessions")` directly
  (exceptions: `userDir` and `autoReloadUserExtensions`, which locate the
  user dir and are listed in `VSCODE_ONLY_KEYS`).
- The user dir is the user's. The core may only rewrite `AGENTS.md`,
  `.core/` and `.state/` there; everything else is created once from
  `resources/user-layer/templates/` and never overwritten.
- `resources/user-layer/agent-sessions.d.ts` is a public contract.
  Additive, optional changes are fine; anything that could break an existing
  user module needs `ApiVersion` / `API_VERSION` (`src/userLayer/loader.ts`)
  bumped and a note in the user-facing `AGENTS.md`. Keep
  `resources/user-layer/AGENTS.md` and the examples in sync with the API.
- Custom views and their title-bar buttons are fixed slots declared in
  `package.json`, generated from `src/userLayer/viewSlots.json`. Edit that
  file, never the generated `agentSessions.slotN*` entries, then run
  `npm run generate:view-slots`; `npm run compile` fails if they're stale.
  Removing an icon from the catalogue breaks user modules using it, so treat
  that as an API change.
- User hooks must never be able to break core behaviour: call them through
  the helpers in `src/userLayer/hooks.ts`, which catch and log.
- Record non-obvious findings in [docs/learnings.md](docs/learnings.md).
