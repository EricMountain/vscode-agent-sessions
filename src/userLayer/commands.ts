import * as fs from "fs";
import * as vscode from "vscode";
import { getAgentDefinitions, getDefaultAgentId } from "../agentRegistry";
import { readJsonObject, VSCODE_ONLY_KEYS } from "../settings";
import { SessionStore } from "../sessionStore";
import { UserLayer } from "./loader";
import { getOutputChannel } from "./log";
import { setUpConfigRepo } from "./repo";
import { knownSettingKeys } from "./userDir";

export function registerUserLayerCommands(
  context: vscode.ExtensionContext,
  userLayer: UserLayer,
  store: SessionStore
): void {
  const paths = userLayer.paths;
  const packageJson = context.extension.packageJSON as { version: string };

  context.subscriptions.push(
    // Start an agent whose working directory is the user dir: it picks up
    // AGENTS.md there and can reconfigure/extend the extension live.
    vscode.commands.registerCommand("agentSessions.customize", async (arg?: string) => {
      let agentId = typeof arg === "string" ? arg : undefined;
      if (!agentId) {
        const agents = getAgentDefinitions();
        const defaultId = getDefaultAgentId();
        if (agents.length > 1) {
          const picked = await vscode.window.showQuickPick(
            agents.map((agent) => ({
              label: agent.label,
              description: agent.id === defaultId ? "default" : undefined,
              id: agent.id,
            })),
            { placeHolder: "Which agent should customize Agent Sessions?" }
          );
          if (!picked) {
            return;
          }
          agentId = picked.id;
        } else {
          agentId = defaultId;
        }
      }
      if (!agentId) {
        void vscode.window.showErrorMessage("No agents are configured.");
        return;
      }
      try {
        await store.createSession(agentId, { cwd: paths.root });
      } catch (error) {
        void vscode.window.showErrorMessage(`Failed to start agent session: ${(error as Error).message}`);
      }
    }),

    vscode.commands.registerCommand("agentSessions.openUserDir", async () => {
      const choice = await vscode.window.showQuickPick(
        [
          { label: "$(window) Open in New Window", value: "window" },
          { label: "$(folder-opened) Reveal in File Manager", value: "reveal" },
          { label: "$(json) Edit config.json", value: "config" },
        ],
        { placeHolder: paths.root }
      );
      if (!choice) {
        return;
      }
      if (choice.value === "window") {
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(paths.root), { forceNewWindow: true });
      } else if (choice.value === "reveal") {
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(paths.config));
      } else {
        await vscode.window.showTextDocument(vscode.Uri.file(paths.config));
      }
    }),

    vscode.commands.registerCommand("agentSessions.reloadUserExtensions", async () => {
      await userLayer.reloadConfig();
      await userLayer.reloadExtensions("command");
      void vscode.window.showInformationMessage("Agent Sessions: user config and extensions reloaded.");
    }),

    vscode.commands.registerCommand("agentSessions.runUserAction", () => userLayer.pickAndRunAction()),

    vscode.commands.registerCommand("agentSessions.showUserLog", () => getOutputChannel()?.show(true)),

    vscode.commands.registerCommand("agentSessions.setUpConfigRepo", () =>
      setUpConfigRepo(context.extensionPath, packageJson, paths, async () => {
        await userLayer.reloadConfig();
        await userLayer.reloadExtensions("config repo cloned");
      })
    ),

    // Copy agentSessions.* values from VS Code *user* settings into
    // config.json (so they travel with the config repo) and remove them from
    // settings.json. Workspace-level values stay: they're per-project.
    vscode.commands.registerCommand("agentSessions.moveSettingsToUserDir", async () => {
      const config = vscode.workspace.getConfiguration("agentSessions");
      let existing: Record<string, unknown> = {};
      try {
        existing = fs.existsSync(paths.config) ? readJsonObject(paths.config) : {};
      } catch (error) {
        void vscode.window.showErrorMessage(`Fix config.json first: ${(error as Error).message}`);
        return;
      }
      const toMove: Record<string, unknown> = {};
      for (const key of knownSettingKeys(context.extension.packageJSON)) {
        if (VSCODE_ONLY_KEYS.has(key) || Object.prototype.hasOwnProperty.call(existing, key)) {
          continue;
        }
        const value = config.inspect(key)?.globalValue;
        if (value !== undefined) {
          toMove[key] = value;
        }
      }
      const keys = Object.keys(toMove);
      if (keys.length === 0) {
        void vscode.window.showInformationMessage("No agentSessions.* user settings to move (they're all defaults or already in config.json).");
        return;
      }
      const confirm = await vscode.window.showInformationMessage(
        `Move ${keys.join(", ")} from VS Code user settings to ${paths.config}?`,
        { modal: true },
        "Move"
      );
      if (confirm !== "Move") {
        return;
      }
      fs.writeFileSync(paths.config, JSON.stringify({ ...existing, ...toMove }, null, 2) + "\n", "utf8");
      await userLayer.reloadConfig();
      for (const key of keys) {
        await config.update(key, undefined, vscode.ConfigurationTarget.Global);
      }
      void vscode.window.showInformationMessage(`Moved ${keys.length} setting(s) to config.json.`);
    })
  );
}
