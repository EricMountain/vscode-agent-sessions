import * as fs from "fs";
import * as vscode from "vscode";

// Effective `agentSessions.*` settings: the user dir's config.json (see
// src/userLayer) overlays VS Code settings key by key. Every core read of an
// `agentSessions.*` value goes through getSetting(), and every reaction to a
// change goes through onDidChangeSetting(), so a value moved into config.json
// behaves exactly like one in settings.json.

const SECTION = "agentSessions";

// Settings that locate or bootstrap the user dir itself, so they can't come
// from a file inside it.
export const VSCODE_ONLY_KEYS = new Set(["userDir", "autoReloadUserExtensions"]);

let overlay: Record<string, unknown> = {};
let overlayPath: string | undefined;

type Affects = (key: string) => boolean;
const changeEmitter = new vscode.EventEmitter<Affects>();
export const onDidChangeSetting = changeEmitter.event;

export function registerSettingsListener(): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    const affects: Affects = (key) =>
      !Object.prototype.hasOwnProperty.call(overlay, key) && event.affectsConfiguration(`${SECTION}.${key}`);
    changeEmitter.fire(affects);
  });
}

export function getSetting<T>(key: string, fallback: T): T {
  if (Object.prototype.hasOwnProperty.call(overlay, key)) {
    return overlay[key] as T;
  }
  return vscode.workspace.getConfiguration(SECTION).get<T>(key, fallback);
}

export function settingSource(key: string): "userDir" | "vscode" {
  return Object.prototype.hasOwnProperty.call(overlay, key) ? "userDir" : "vscode";
}

/** Replace the overlay (from a freshly parsed config.json) and notify listeners of what changed. */
export function setOverlay(next: Record<string, unknown>, filePath: string): void {
  const previous = overlay;
  overlay = next;
  overlayPath = filePath;
  const changed = new Set<string>();
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) {
      changed.add(key);
    }
  }
  if (changed.size > 0) {
    changeEmitter.fire((key) => changed.has(key));
  }
}

function vscodeTargetFor(config: vscode.WorkspaceConfiguration, key: string): vscode.ConfigurationTarget {
  const inspected = config.inspect(key);
  if (inspected?.workspaceValue !== undefined) {
    return vscode.ConfigurationTarget.Workspace;
  }
  if (inspected?.workspaceFolderValue !== undefined) {
    return vscode.ConfigurationTarget.WorkspaceFolder;
  }
  return vscode.ConfigurationTarget.Global;
}

/**
 * Persist a value where it currently lives: config.json if that file sets the
 * key, VS Code settings otherwise. Updates the in-memory overlay immediately
 * so callers read their own write before the file watcher catches up.
 */
export async function updateSetting(key: string, value: unknown): Promise<void> {
  if (overlayPath && Object.prototype.hasOwnProperty.call(overlay, key)) {
    const raw = readJsonObject(overlayPath);
    raw[key] = value;
    fs.writeFileSync(overlayPath, JSON.stringify(raw, null, 2) + "\n", "utf8");
    setOverlay({ ...overlay, [key]: value }, overlayPath);
    return;
  }
  const config = vscode.workspace.getConfiguration(SECTION);
  await config.update(key, value, vscodeTargetFor(config, key));
}

export function readJsonObject(filePath: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("config.json must contain a JSON object");
  }
  return parsed as Record<string, unknown>;
}
