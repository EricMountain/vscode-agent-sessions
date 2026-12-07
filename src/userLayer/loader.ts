import * as fs from "fs";
import { createRequire } from "module";
import * as path from "path";
import * as vscode from "vscode";
import type {
  AgentSessionsApi,
  Disposable as ApiDisposable,
  SessionInfo,
  UserExtensionModule,
} from "../../resources/user-layer/agent-sessions";
import { getAgentDefinitions, getDefaultAgentId } from "../agentRegistry";
import { VSCODE_ONLY_KEYS, getSetting, onDidChangeSetting, readJsonObject, setOverlay, updateSetting } from "../settings";
import { SessionStore } from "../sessionStore";
import { SessionState } from "../types";
import { getActions, registry, toInfo } from "./hooks";
import { formatArgs, logLine } from "./log";
import { UserDirPaths, knownSettingKeys } from "./userDir";
import { SessionsButtons, ViewSlots } from "./views";

// Loads config.json and every module under extensions/, hands each module
// its own api object, and tears everything down again on reload. Results go
// to .state/status.json so an agent that just edited a file can check whether
// it took effect without seeing VS Code's UI.

export const API_VERSION = 1;
const ACTIVATE_TIMEOUT_MS = 10_000;
const WATCH_DEBOUNCE_MS = 300;

export interface CoreServices {
  store: SessionStore;
  selectSession(id: string): void;
  createSession(agentId: string, options?: { cwd?: string }): Promise<string>;
  sendText(id: string, text: string, enter: boolean): Promise<void>;
  capture(id: string, scrollback: number): Promise<string>;
  views: ViewSlots;
  sessionsButtons: SessionsButtons;
}

interface ModuleStatus {
  name: string;
  path: string;
  status: "active" | "error" | "skipped";
  error?: string;
  loadedAt?: string;
}

interface LoadedModule {
  name: string;
  exports: UserExtensionModule;
  subscriptions: ApiDisposable[];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.stack ?? error.message : String(error);
}

export class UserLayer implements vscode.Disposable {
  private loaded: LoadedModule[] = [];
  private moduleStatuses: ModuleStatus[] = [];
  private configStatus: { ok: boolean; error?: string; warnings: string[]; keys: string[] } = {
    ok: true,
    warnings: [],
    keys: [],
  };
  private queue: Promise<void> = Promise.resolve();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly createEmitter = new vscode.EventEmitter<SessionInfo>();
  private readonly exitEmitter = new vscode.EventEmitter<SessionInfo>();
  private knownIds: Set<string> | undefined;
  private readonly exitedIds = new Set<string>();
  private extensionsTimer: ReturnType<typeof setTimeout> | undefined;
  private configTimer: ReturnType<typeof setTimeout> | undefined;

  private coreServices: CoreServices | undefined;

  // Constructed before the session store exists, so config.json can be
  // applied before anything reads a setting; attach() supplies the rest.
  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly paths: UserDirPaths
  ) {
    this.disposables.push(this.createEmitter, this.exitEmitter);
  }

  attach(core: CoreServices): void {
    this.coreServices = core;
    this.disposables.push(core.store.onDidChangeSessions((sessions) => this.trackLifecycle(sessions)));
  }

  private get core(): CoreServices {
    if (!this.coreServices) {
      throw new Error("Agent Sessions core is not ready yet");
    }
    return this.coreServices;
  }

  private get version(): string {
    return String(this.context.extension.packageJSON.version ?? "0.0.0");
  }

  /** Watch config.json and extensions/** for changes made by people or agents. */
  startWatching(): void {
    const base = vscode.Uri.file(this.paths.root);
    const configWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, "config.json"));
    const extWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, "extensions/**"));
    const onConfig = () => {
      clearTimeout(this.configTimer);
      this.configTimer = setTimeout(() => void this.reloadConfig(), WATCH_DEBOUNCE_MS);
    };
    const onExtensions = () => {
      if (!vscode.workspace.getConfiguration("agentSessions").get<boolean>("autoReloadUserExtensions", true)) {
        return;
      }
      clearTimeout(this.extensionsTimer);
      this.extensionsTimer = setTimeout(() => void this.reloadExtensions("file change"), WATCH_DEBOUNCE_MS);
    };
    for (const event of [configWatcher.onDidChange, configWatcher.onDidCreate, configWatcher.onDidDelete]) {
      this.disposables.push(event(onConfig));
    }
    for (const event of [extWatcher.onDidChange, extWatcher.onDidCreate, extWatcher.onDidDelete]) {
      this.disposables.push(event(onExtensions));
    }
    this.disposables.push(configWatcher, extWatcher);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  // --- config.json -------------------------------------------------------

  /** Synchronous so activation can read the overlay before building anything else. */
  loadConfigSync(): void {
    const warnings: string[] = [];
    if (!fs.existsSync(this.paths.config)) {
      setOverlay({}, this.paths.config);
      this.configStatus = { ok: true, warnings, keys: [] };
      return;
    }
    let raw: Record<string, unknown>;
    try {
      raw = readJsonObject(this.paths.config);
    } catch (error) {
      // Keep whatever overlay was last good: a half-written file mid-edit
      // shouldn't flip every setting back to VS Code's values.
      const message = error instanceof Error ? error.message : String(error);
      this.configStatus = { ok: false, error: message, warnings, keys: this.configStatus.keys };
      logLine(`config.json not applied: ${message}`);
      return;
    }
    const known = new Set(knownSettingKeys(this.context.extension.packageJSON));
    const overlay: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === "$schema") {
        continue;
      }
      if (VSCODE_ONLY_KEYS.has(key)) {
        warnings.push(`"${key}" can only be set in VS Code settings (agentSessions.${key}); ignored here.`);
        continue;
      }
      if (!known.has(key)) {
        warnings.push(`Unknown key "${key}" ignored.`);
        continue;
      }
      overlay[key] = value;
    }
    setOverlay(overlay, this.paths.config);
    this.configStatus = { ok: true, warnings, keys: Object.keys(overlay) };
    for (const warning of warnings) {
      logLine(`config.json: ${warning}`);
    }
  }

  reloadConfig(): Promise<void> {
    return this.enqueue(async () => {
      this.loadConfigSync();
      logLine(`config.json ${this.configStatus.ok ? "applied" : "rejected"}`);
      this.writeStatus();
    });
  }

  // --- extensions/ -------------------------------------------------------

  private discoverModules(): { name: string; entry: string }[] {
    if (!fs.existsSync(this.paths.extensions)) {
      return [];
    }
    const found: { name: string; entry: string }[] = [];
    for (const dirent of fs.readdirSync(this.paths.extensions, { withFileTypes: true })) {
      const name = dirent.name;
      // Leading "_" or "." disables a module without deleting it.
      if (name.startsWith("_") || name.startsWith(".") || name === "node_modules") {
        continue;
      }
      const full = path.join(this.paths.extensions, name);
      if (dirent.isFile() && /\.c?js$/.test(name)) {
        found.push({ name: name.replace(/\.c?js$/, ""), entry: full });
      } else if (dirent.isDirectory()) {
        const hasEntry =
          fs.existsSync(path.join(full, "package.json")) ||
          fs.existsSync(path.join(full, "index.js")) ||
          fs.existsSync(path.join(full, "index.cjs"));
        if (hasEntry) {
          found.push({ name, entry: full });
        }
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  reloadExtensions(reason: string): Promise<void> {
    return this.enqueue(async () => {
      logLine(`Reloading user extensions (${reason})`);
      await this.unloadAll();
      this.clearRequireCache();
      const statuses: ModuleStatus[] = [];
      for (const { name, entry } of this.discoverModules()) {
        statuses.push(await this.loadModule(name, entry));
      }
      this.moduleStatuses = statuses;
      this.writeStatus();
      const failed = statuses.filter((s) => s.status === "error");
      if (failed.length > 0) {
        void vscode.window
          .showWarningMessage(
            `Agent Sessions: ${failed.length} user extension(s) failed to load: ${failed.map((s) => s.name).join(", ")}`,
            "Show Log"
          )
          .then((choice) => {
            if (choice) {
              void vscode.commands.executeCommand("agentSessions.showUserLog");
            }
          });
      }
    });
  }

  private clearRequireCache(): void {
    // require.cache is keyed by real paths, so a symlinked user dir (e.g.
    // pointing into a cloned repo) needs its resolved form too.
    const prefixes = [this.paths.root + path.sep];
    try {
      prefixes.push(fs.realpathSync(this.paths.root) + path.sep);
    } catch {
      // Missing dir: nothing cached from it anyway.
    }
    for (const key of Object.keys(require.cache)) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        delete require.cache[key];
      }
    }
  }

  private async loadModule(name: string, entry: string): Promise<ModuleStatus> {
    const status: ModuleStatus = { name, path: entry, status: "error" };
    const subscriptions: ApiDisposable[] = [];
    let loaded: LoadedModule | undefined;
    try {
      const requireFromUserDir = createRequire(path.join(this.paths.root, "noop.js"));
      const exports = requireFromUserDir(entry) as UserExtensionModule;
      if (!exports || typeof exports.activate !== "function") {
        throw new Error("module does not export an activate(api) function");
      }
      if (typeof exports.apiVersion === "number" && exports.apiVersion > API_VERSION) {
        status.status = "skipped";
        status.error = `targets apiVersion ${exports.apiVersion}, this core provides ${API_VERSION}; upgrade the extension`;
        logLine(`[${name}] skipped: ${status.error}`);
        return status;
      }
      loaded = { name, exports, subscriptions };
      this.loaded.push(loaded);
      const api = this.createApi(name, subscriptions);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        Promise.resolve(exports.activate(api)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`activate() did not settle within ${ACTIVATE_TIMEOUT_MS}ms`)), ACTIVATE_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
      if (result && typeof (result as ApiDisposable).dispose === "function") {
        subscriptions.push(result as ApiDisposable);
      }
      status.status = "active";
      status.loadedAt = new Date().toISOString();
      logLine(`[${name}] loaded`);
    } catch (error) {
      status.error = errorText(error);
      logLine(`[${name}] failed to load: ${status.error}`);
      // Undo whatever it registered before failing.
      if (loaded) {
        this.loaded = this.loaded.filter((m) => m !== loaded);
        await this.unloadOne(loaded);
      }
    }
    return status;
  }

  private async unloadOne(module: LoadedModule): Promise<void> {
    try {
      await module.exports.deactivate?.();
    } catch (error) {
      logLine(`[${module.name}] deactivate failed: ${errorText(error)}`);
    }
    for (const disposable of module.subscriptions.splice(0).reverse()) {
      try {
        disposable.dispose();
      } catch (error) {
        logLine(`[${module.name}] dispose failed: ${errorText(error)}`);
      }
    }
  }

  private async unloadAll(): Promise<void> {
    for (const module of this.loaded.splice(0).reverse()) {
      await this.unloadOne(module);
    }
  }

  // --- api ---------------------------------------------------------------

  private createApi(name: string, subscriptions: ApiDisposable[]): AgentSessionsApi {
    const track = <T extends ApiDisposable>(disposable: T): T => {
      subscriptions.push(disposable);
      return disposable;
    };
    const core = this.core;
    const log = (...args: unknown[]) => logLine(`[${name}] ${formatArgs(args)}`);
    const sessionOrThrow = (id: string) => {
      const session = core.store.getSession(id);
      if (!session) {
        throw new Error(`No session with id ${id} in this window`);
      }
      return session;
    };

    return {
      apiVersion: API_VERSION as 1,
      extensionVersion: this.version,
      userDir: this.paths.root,
      moduleName: name,
      vscode,
      subscriptions,
      log,
      settings: {
        get: (key, fallback) => getSetting(key, fallback),
        update: (key, value) => updateSetting(key, value),
        onDidChange: (listener) => track(onDidChangeSetting(listener)),
      },
      agents: {
        list: () => getAgentDefinitions(),
        register: (agent) => track(registry.addAgent(name, { ...agent })),
      },
      sessions: {
        list: () => core.store.getSessions().map(toInfo),
        get: (id) => {
          const session = core.store.getSession(id);
          return session ? toInfo(session) : undefined;
        },
        getActiveId: () => core.store.getActiveId(),
        create: (agentId, options) => core.createSession(agentId ?? getDefaultAgentId(), options),
        select: (id) => {
          sessionOrThrow(id);
          core.selectSession(id);
        },
        kill: (id) => core.store.killSession(id),
        sendText: async (id, text, options) => {
          sessionOrThrow(id);
          await core.sendText(id, text, options?.enter ?? false);
        },
        capture: async (id, options) => {
          sessionOrThrow(id);
          return core.capture(id, options?.scrollback ?? 0);
        },
        onDidChange: (listener) => track(core.store.onDidChangeSessions((sessions) => listener(sessions.map(toInfo)))),
        onDidCreate: (listener) => track(this.createEmitter.event(listener)),
        onDidExit: (listener) => track(this.exitEmitter.event(listener)),
      },
      hooks: {
        onWillCreateSession: (hook) => track(registry.addWillCreate(name, hook)),
        displayName: (hook) => track(registry.addDisplayName(name, (session, current) => hook(toInfo(session), current))),
        decorateSessionItem: (hook) =>
          track(registry.addDecorate(name, (session, item) => hook(toInfo(session), item))),
      },
      views: {
        setSessionLayout: (layout) => {
          const disposable = track(registry.addSessionLayout(name, layout));
          return { dispose: () => disposable.dispose(), refresh: () => registry.notifyChanged() };
        },
        createView: (options) => track(core.views.claim(name, options)),
        setSessionsButton: (icon, button) => track(core.sessionsButtons.set(name, icon, button)),
      },
      actions: {
        register: (action) => {
          const disposables: vscode.Disposable[] = [registry.addAction(name, action)];
          try {
            disposables.push(vscode.commands.registerCommand(`agentSessions.user.${action.id}`, () => action.run()));
          } catch (error) {
            log(`could not register command agentSessions.user.${action.id}: ${errorText(error)}`);
          }
          return track(vscode.Disposable.from(...disposables));
        },
      },
    };
  }

  private trackLifecycle(sessions: SessionState[]): void {
    if (!this.knownIds) {
      // First list after activation: these sessions pre-date us, not "created".
      this.knownIds = new Set(sessions.map((s) => s.id));
    }
    for (const session of sessions) {
      if (!this.knownIds.has(session.id)) {
        this.knownIds.add(session.id);
        this.createEmitter.fire(toInfo(session));
      }
      if (session.status === "exited" && !this.exitedIds.has(session.id)) {
        this.exitedIds.add(session.id);
        this.exitEmitter.fire(toInfo(session));
      }
    }
    const live = new Set(sessions.map((s) => s.id));
    for (const id of [...this.knownIds]) {
      if (!live.has(id)) {
        this.knownIds.delete(id);
        this.exitedIds.delete(id);
      }
    }
  }

  // --- user actions & status ---------------------------------------------

  async pickAndRunAction(): Promise<void> {
    const actions = getActions();
    if (actions.length === 0) {
      void vscode.window.showInformationMessage(
        "No user actions registered. User extensions add them with api.actions.register(); see AGENTS.md in the user config folder."
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      actions.map(({ owner, action }) => ({
        label: action.label,
        description: action.description,
        detail: `${owner} · agentSessions.user.${action.id}`,
        action,
      })),
      { placeHolder: "Run a user action" }
    );
    if (!picked) {
      return;
    }
    try {
      await picked.action.run();
    } catch (error) {
      logLine(`action ${picked.action.id} failed: ${errorText(error)}`);
      void vscode.window.showErrorMessage(`User action "${picked.label}" failed: ${(error as Error).message ?? error}`);
    }
  }

  private writeStatus(): void {
    const status = {
      writtenAt: new Date().toISOString(),
      extensionVersion: this.version,
      apiVersion: API_VERSION,
      userDir: this.paths.root,
      config: this.configStatus,
      extensions: this.moduleStatuses,
      actions: getActions().map(({ owner, action }) => ({ owner, id: action.id, command: `agentSessions.user.${action.id}` })),
    };
    try {
      fs.mkdirSync(this.paths.state, { recursive: true });
      fs.writeFileSync(this.paths.status, JSON.stringify(status, null, 2) + "\n", "utf8");
    } catch (error) {
      logLine(`could not write status.json: ${errorText(error)}`);
    }
  }

  dispose(): void {
    clearTimeout(this.extensionsTimer);
    clearTimeout(this.configTimer);
    void this.unloadAll();
    this.disposables.forEach((d) => d.dispose());
  }
}
