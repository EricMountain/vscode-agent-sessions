// Type definitions for the Agent Sessions user-extension API.
//
// This file is managed by the Agent Sessions VS Code extension: it is copied
// into <user dir>/.core/ on every activation and overwritten on upgrade. Do
// not edit the copy in your user dir; it is the reference for what the core
// supports. It is also the source of truth the core itself compiles against.
//
// Reference it from a user extension with JSDoc:
//
//   // @ts-check
//   /** @param {import("../.core/agent-sessions").AgentSessionsApi} api */
//   exports.activate = (api) => { ... };
//
// `vscode` types resolve only if @types/vscode is installed somewhere the
// editor can see; without it they degrade to `any`, which is harmless.

import type * as vscode from "vscode";

/**
 * The API version. Bumped only for breaking changes to this file. Additive
 * changes (new optional members) keep the same number. A user extension may
 * export `apiVersion` to declare which version it was written for: the core
 * refuses to load a module that targets a newer version than it provides.
 */
export type ApiVersion = 1;

export interface Disposable {
  dispose(): void;
}

export interface AgentDefinition {
  /** Stable identifier. */
  id: string;
  /** Display name, used as a fallback session label. */
  label: string;
  /** Executable to launch. Run through the user's $SHELL, whichever backend hosts it. */
  command: string;
  args?: string[];
  /** Codicon id, e.g. "terminal", "rocket". Ignored when iconPath is set. */
  icon?: string;
  /** Path to an svg/png/etc. Absolute, "~/..." or workspace-relative. */
  iconPath?: string;
  /** Working directory. Defaults to the first workspace folder, else $HOME. */
  cwd?: string;
  env?: Record<string, string>;
}

/** Which program hosts the sessions (setting `backend`). */
export type BackendKind = "tmux" | "herdr";

/**
 * What a program says about itself through OSC 7501, the herdr Program
 * Status Protocol. Words are the program's own; nothing is inferred from
 * the screen, so a program that never reports has no status.
 */
export interface AgentStatus {
  /** "idle", "working", "done", "blocked" or "error". */
  state: string;
  /** The reporting program, e.g. "claude". */
  app?: string;
  /** Free text, e.g. what it is waiting for. */
  msg?: string;
  /** When blocked: "permission", "question" or "auth", if the program said. */
  kind?: string;
  /** 0..100, when working or blocked, if the program said. */
  progress?: number;
}

export interface SessionInfo {
  /** 12 hex chars; also the suffix of the session name. */
  id: string;
  /**
   * The session's name in its backend, `ag_<id>`: a tmux session on socket
   * `tmux -L agent-sessions`, or a herdr-core terminal name (see `backend`).
   * Named for tmux, which came first.
   */
  tmuxName: string;
  /** Which backend hosts it. Absent from cores older than this field: assume "tmux". */
  backend?: BackendKind;
  /** Which AgentDefinition launched it. */
  agentId: string;
  /** Raw terminal title the agent set (OSC 0/2). */
  title: string;
  /** Label shown in the session list (after displayName hooks). */
  displayName: string;
  /** Directory the session was started in. */
  cwd: string;
  status: "running" | "exited";
  exitCode: number | undefined;
  /**
   * The agent's own report of what it is doing, while running. Only the
   * herdr backend carries it, and only for programs that report (OSC 7501).
   */
  agentStatus?: AgentStatus;
}

/**
 * Mutable launch parameters handed to `hooks.onWillCreateSession`. Change
 * them in place; the session is created with whatever they hold once every
 * hook has run.
 */
export interface SessionLaunchContext {
  /** A copy of the agent definition; editing it does not change config. */
  readonly agent: AgentDefinition;
  cwd: string;
  args: string[];
  env: Record<string, string>;
}

export interface UserAction {
  /** Unique within your module; also exposed as command `agentSessions.user.<id>`. */
  id: string;
  /** Shown in "Agent Sessions: Run User Action...". */
  label: string;
  description?: string;
  run(): unknown | Promise<unknown>;
}

/** An extra action on a tree row: shown in its context menu and via its inline "..." button. */
export interface NodeAction {
  label: string;
  run(): unknown | Promise<unknown>;
}

/** Fields shared by rows you define yourself. */
export interface NodeCommon {
  /** Stable, unique within the view. Keeps expansion/selection across refreshes. */
  id: string;
  label: string;
  description?: string;
  tooltip?: string;
  /** Codicon id ("git-pull-request", "folder", ...), or an absolute image path. */
  icon?: string;
  /** Extra actions, from the row's context menu or its inline "..." button. */
  actions?: NodeAction[];
}

/**
 * A row of the session list as returned by a session layout. Sessions,
 * "new session" rows and separators are rendered by the core; groups and
 * items are yours.
 */
export type SessionTreeNode =
  | { type: "session"; sessionId: string }
  | { type: "newSession"; agentId: string }
  | { type: "separator" }
  | (NodeCommon & { type: "group"; children: SessionTreeNode[]; collapsed?: boolean })
  | (NodeCommon & { type: "item"; onClick?: () => unknown; url?: string });

export interface SessionLayoutInput {
  sessions: SessionInfo[];
  activeId: string | undefined;
  /** Launchable agents (for "newSession" rows). */
  agents: AgentDefinition[];
  defaultAgentId: string;
  /** The built-in flat layout: sessions, a separator, then a "new session" row per agent. */
  defaultLayout(): SessionTreeNode[];
}

/**
 * Builds the session list. Synchronous and cheap: it runs whenever sessions
 * change. A session the layout leaves out is still shown, appended at the
 * end, so a bug can't hide a running agent; if the layout throws, the
 * default layout is used.
 */
export type SessionLayout = (input: SessionLayoutInput) => SessionTreeNode[];

/** A row of a custom view. */
export interface ViewNode extends NodeCommon {
  /** Child rows known up front. */
  children?: ViewNode[];
  /** Children loaded on expand through the view's getChildren(node). */
  hasChildren?: boolean;
  collapsed?: boolean;
  /** Runs when the row is clicked. */
  onClick?: () => unknown;
  /** Opened in the browser when the row is clicked (if no onClick). */
  url?: string;
}

// BEGIN GENERATED ViewButtonIcon (scripts/view-slots.js)
/**
 * Icons a view title-bar button can use, each with the fixed tooltip VS Code shows for it:
 * - "refresh": Refresh
 * - "add": Add
 * - "search": Search
 * - "filter": Filter
 * - "sort-precedence": Sort
 * - "list-tree": Change Grouping
 * - "edit": Edit
 * - "play": Run
 * - "sync": Sync
 * - "copy": Copy
 * - "link-external": Open in Browser
 * - "github": Open on GitHub
 * - "eye": Toggle Visibility
 * - "clear-all": Clear
 * - "gear": Settings
 * - "info": Info
 */
export type ViewButtonIcon =
  | "refresh"
  | "add"
  | "search"
  | "filter"
  | "sort-precedence"
  | "list-tree"
  | "edit"
  | "play"
  | "sync"
  | "copy"
  | "link-external"
  | "github"
  | "eye"
  | "clear-all"
  | "gear"
  | "info";
/** Most buttons one custom view can show. */
export type MaxButtonsPerView = 5;
/**
 * Title-bar buttons of the Sessions list a module can take over, with the
 * tooltip shown while overridden and what they do by default:
 * - "add": Add. Default: New Agent Session (default agent).
 * - "refresh": Refresh. Default: Refresh the session list.
 * - "gear": Settings. Default: none (hidden); Configure Agents is in the "..." menu.
 */
export type SessionsButtonIcon =
  | "add"
  | "refresh"
  | "gear";
// END GENERATED ViewButtonIcon

/**
 * A button in a custom view's title bar, next to its title. VS Code fixes
 * each button's icon and tooltip at install time, so `icon` picks from a
 * catalogue, and the tooltip is the one listed for that icon above.
 */
export interface ViewButton {
  icon: ViewButtonIcon;
  run(): unknown | Promise<unknown>;
}

export interface CustomViewOptions {
  /** Section title in the Agent Sessions side bar. */
  title: string;
  /**
   * Root rows when `node` is undefined; else children of a row with
   * `hasChildren`. May be async (e.g. calling `gh`).
   */
  getChildren(node?: ViewNode): ViewNode[] | Promise<ViewNode[]>;
  /** Shown above the rows (e.g. "Loading...", an error). */
  message?: string;
  /** Re-fetch every N seconds while the view is visible. */
  refreshIntervalSeconds?: number;
  /**
   * Title-bar buttons, at most MaxButtonsPerView, each icon at most once.
   * They appear in catalogue order (the order of ViewButtonIcon), not
   * array order.
   */
  buttons?: ViewButton[];
}

export interface CustomView extends Disposable {
  /** The VS Code view id this occupies (`agentSessions.slotN`). */
  readonly viewId: string;
  title: string;
  message: string | undefined;
  /** Number badge on the Agent Sessions activity-bar icon; undefined clears it. */
  badge: { value: number; tooltip: string } | undefined;
  /** Re-run getChildren. */
  refresh(): void;
  readonly visible: boolean;
  /**
   * Add a title-bar button; dispose the result to remove it. Throws if the
   * icon is already used in this view or the view has MaxButtonsPerView.
   */
  addButton(button: ViewButton): Disposable;
}

export interface AgentSessionsApi {
  readonly apiVersion: ApiVersion;
  /** Version of the installed extension core, e.g. "0.2.0". */
  readonly extensionVersion: string;
  /** Absolute path of the user dir (the folder holding config.json, extensions/, ...). */
  readonly userDir: string;
  /** Name of the module this api object was created for (file or folder name). */
  readonly moduleName: string;

  /** The full VS Code extension API, for anything this API doesn't wrap. */
  readonly vscode: typeof vscode;

  /**
   * Disposables registered here are disposed when this module is unloaded
   * (reload, file change, deactivate). Everything created through this api
   * object is tracked automatically; push anything you create with the raw
   * `vscode` API here yourself.
   */
  readonly subscriptions: Disposable[];

  /** Writes to the "Agent Sessions" output channel and <user dir>/.state/log.txt. */
  log(...args: unknown[]): void;

  readonly settings: {
    /**
     * Effective value of an `agentSessions.*` setting (key without the
     * prefix): config.json in the user dir wins over VS Code settings.
     */
    get<T>(key: string, fallback: T): T;
    /**
     * Persist a setting. Written to config.json if that file already sets
     * the key, otherwise to VS Code settings.
     */
    update(key: string, value: unknown): Promise<void>;
    onDidChange(listener: (affects: (key: string) => boolean) => void): Disposable;
  };

  readonly agents: {
    /** Every launchable agent: configured ones, then ones registered by modules. */
    list(): AgentDefinition[];
    /**
     * Add an agent at runtime (not persisted; gone when your module unloads).
     * An id that is already configured is ignored.
     */
    register(agent: AgentDefinition): Disposable;
  };

  readonly sessions: {
    /** Sessions of the current VS Code window's workspace. */
    list(): SessionInfo[];
    get(id: string): SessionInfo | undefined;
    getActiveId(): string | undefined;
    /** Start a session; returns its id. Defaults to the default agent. */
    create(agentId?: string, options?: { cwd?: string }): Promise<string>;
    /** Show a session in the terminal panel. */
    select(id: string): void;
    kill(id: string): Promise<void>;
    /**
     * Type text into a session, literally. `enter: true` presses Enter
     * afterwards. With the herdr backend, `enter` must be true (it rejects
     * otherwise), and text waits for a person's unsent draft or a short
     * quiet spell before it is typed.
     */
    sendText(id: string, text: string, options?: { enter?: boolean }): Promise<void>;
    /** Plain-text contents of the visible screen plus `scrollback` lines of history. */
    capture(id: string, options?: { scrollback?: number }): Promise<string>;
    onDidChange(listener: (sessions: SessionInfo[]) => void): Disposable;
    /** Fires once for each session seen for the first time after your module loaded. */
    onDidCreate(listener: (session: SessionInfo) => void): Disposable;
    /** Fires once when a session's agent process exits. */
    onDidExit(listener: (session: SessionInfo) => void): Disposable;
  };

  readonly hooks: {
    /** Adjust cwd/args/env just before a session is created. Runs in registration order. */
    onWillCreateSession(hook: (ctx: SessionLaunchContext) => void | Promise<void>): Disposable;
    /**
     * Override the label shown for a session. Return a string to replace
     * `current`, or undefined to keep it. Must be fast and synchronous: it
     * runs on every poll (default every 1.5s).
     */
    displayName(hook: (session: SessionInfo, current: string) => string | undefined): Disposable;
    /**
     * Decorate a session row in the list (description, tooltip, iconPath,
     * ...). Do not change `id`, `command` or `contextValue`. Synchronous.
     */
    decorateSessionItem(hook: (session: SessionInfo, item: vscode.TreeItem) => void): Disposable;
  };

  readonly views: {
    /**
     * Replace how the session list is structured (grouped by agent, by
     * project, nested, with your own rows...). The last layout set wins.
     * Returns a handle whose refresh() rebuilds the list, for layouts that
     * depend on more than the sessions.
     */
    setSessionLayout(layout: SessionLayout): Disposable & { refresh(): void };
    /**
     * Add a section to the Agent Sessions side bar with rows you define.
     * There are a fixed number of slots (VS Code needs every view declared
     * up front); throws when all are taken.
     */
    createView(options: CustomViewOptions): CustomView;
    /**
     * Take over a title-bar button of the Sessions list: `{ run }` replaces
     * what it does (its tooltip becomes the generic one listed for
     * SessionsButtonIcon), `null` hides it. Dispose to restore the default.
     * If several modules set the same button, the last one wins.
     */
    setSessionsButton(icon: SessionsButtonIcon, button: { run(): unknown | Promise<unknown> } | null): Disposable;
  };

  readonly actions: {
    /**
     * Register an action listed by "Agent Sessions: Run User Action..." and
     * runnable as command `agentSessions.user.<id>` (bindable to a key in
     * keybindings.json).
     */
    register(action: UserAction): Disposable;
  };
}

/** The shape a user extension module must export (CommonJS). */
export interface UserExtensionModule {
  /** API version the module was written for. Optional. */
  apiVersion?: number;
  activate(api: AgentSessionsApi): void | Disposable | Promise<void | Disposable>;
  deactivate?(): void | Promise<void>;
}
