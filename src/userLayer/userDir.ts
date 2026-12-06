import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { VSCODE_ONLY_KEYS } from "../settings";

// The user dir is the user-owned half of the extension: config, user
// extension modules, notes. It lives outside the extension's install folder
// (which VS Code replaces wholesale on upgrade), so upgrades can't touch it.
//
// Ownership inside it is strict:
//   core-managed (rewritten on every activation; never edit):
//     AGENTS.md, .core/**
//   runtime state (written by the core; gitignored):
//     .state/**
//   user-owned (created once from a template if missing, never overwritten):
//     config.json, AGENTS.local.md, CLAUDE.md, .gitignore, jsconfig.json,
//     extensions/**, anything else

interface PackageJson {
  version: string;
  contributes?: { configuration?: { properties?: Record<string, unknown> } };
}

export const DEFAULT_USER_DIR = "~/.agent-sessions";

export interface UserDirPaths {
  root: string;
  config: string;
  extensions: string;
  core: string;
  state: string;
  status: string;
}

export function resolveUserDir(): string {
  const configured = vscode.workspace.getConfiguration("agentSessions").get<string>("userDir", "").trim() || DEFAULT_USER_DIR;
  if (configured === "~" || configured.startsWith("~/")) {
    return path.join(os.homedir(), configured.slice(1));
  }
  return path.resolve(configured);
}

export function pathsFor(root: string): UserDirPaths {
  return {
    root,
    config: path.join(root, "config.json"),
    extensions: path.join(root, "extensions"),
    core: path.join(root, ".core"),
    state: path.join(root, ".state"),
    status: path.join(root, ".state", "status.json"),
  };
}

const USER_OWNED_TEMPLATES: Record<string, string> = {
  "config.json": "config.json",
  "AGENTS.local.md": "AGENTS.local.md",
  "CLAUDE.md": "CLAUDE.md",
  ".gitignore": "gitignore",
  "jsconfig.json": "jsconfig.json",
};

function copyDir(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function writeIfChanged(file: string, content: string): void {
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === content) {
    return;
  }
  fs.writeFileSync(file, content, "utf8");
}

/** JSON schema for config.json, derived from the extension's own contributed settings. */
function buildConfigSchema(packageJson: PackageJson): object {
  const properties: Record<string, unknown> = { $schema: { type: "string" } };
  for (const [fullKey, schema] of Object.entries(packageJson.contributes?.configuration?.properties ?? {})) {
    const key = fullKey.replace(/^agentSessions\./, "");
    if (!VSCODE_ONLY_KEYS.has(key)) {
      properties[key] = schema;
    }
  }
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "Agent Sessions user config",
    description:
      "Overrides for agentSessions.* VS Code settings, key without the prefix. A key set here wins over VS Code settings.",
    type: "object",
    properties,
    additionalProperties: false,
  };
}

export function knownSettingKeys(packageJson: Pick<PackageJson, "contributes">): string[] {
  return Object.keys(packageJson.contributes?.configuration?.properties ?? {})
    .map((fullKey) => fullKey.replace(/^agentSessions\./, ""))
    .filter((key) => !VSCODE_ONLY_KEYS.has(key));
}

/**
 * Create the user dir if needed, refresh every core-managed file from the
 * installed extension, and create missing user-owned files from templates.
 */
export function scaffoldUserDir(extensionPath: string, packageJson: PackageJson, paths: UserDirPaths): void {
  const resources = path.join(extensionPath, "resources", "user-layer");
  fs.mkdirSync(paths.root, { recursive: true });
  fs.mkdirSync(paths.extensions, { recursive: true });
  fs.mkdirSync(paths.state, { recursive: true });

  // Core-managed: replace wholesale so files removed from the core disappear too.
  fs.rmSync(paths.core, { recursive: true, force: true });
  fs.mkdirSync(paths.core, { recursive: true });
  fs.copyFileSync(path.join(resources, "agent-sessions.d.ts"), path.join(paths.core, "agent-sessions.d.ts"));
  copyDir(path.join(resources, "examples"), path.join(paths.core, "examples"));
  fs.writeFileSync(path.join(paths.core, "VERSION"), packageJson.version + "\n", "utf8");
  fs.writeFileSync(
    path.join(paths.core, "config.schema.json"),
    JSON.stringify(buildConfigSchema(packageJson), null, 2) + "\n",
    "utf8"
  );
  writeIfChanged(path.join(paths.root, "AGENTS.md"), fs.readFileSync(path.join(resources, "AGENTS.md"), "utf8"));

  for (const [target, template] of Object.entries(USER_OWNED_TEMPLATES)) {
    const dest = path.join(paths.root, target);
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(path.join(resources, "templates", template), dest);
    }
  }
}

/** True if the dir holds nothing but what scaffoldUserDir would create on its own. */
export function isPristine(extensionPath: string, paths: UserDirPaths): boolean {
  if (!fs.existsSync(paths.root)) {
    return true;
  }
  if (fs.existsSync(path.join(paths.root, ".git"))) {
    return false;
  }
  const templates = path.join(extensionPath, "resources", "user-layer", "templates");
  const allowed = new Set(["AGENTS.md", ".core", ".state", "extensions", ".DS_Store", ...Object.keys(USER_OWNED_TEMPLATES)]);
  for (const entry of fs.readdirSync(paths.root)) {
    if (!allowed.has(entry)) {
      return false;
    }
  }
  if (fs.existsSync(paths.extensions) && fs.readdirSync(paths.extensions).some((name) => name !== ".DS_Store")) {
    return false;
  }
  for (const [target, template] of Object.entries(USER_OWNED_TEMPLATES)) {
    const file = path.join(paths.root, target);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") !== fs.readFileSync(path.join(templates, template), "utf8")) {
      return false;
    }
  }
  return true;
}
