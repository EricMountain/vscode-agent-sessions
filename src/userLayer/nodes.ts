import * as path from "path";
import * as vscode from "vscode";
import type { NodeAction, NodeCommon } from "../../resources/user-layer/agent-sessions";
import { logLine } from "./log";

// Tree rows defined by user modules (session-layout groups/items and the
// rows of custom views) share one TreeItem class, so clicks and the "..."
// actions menu work the same everywhere through two core commands.

export const NODE_CLICK_COMMAND = "agentSessions.nodeClick";
export const NODE_ACTIONS_COMMAND = "agentSessions.nodeActions";

type ClickableNode = NodeCommon & { onClick?: () => unknown; url?: string };

export function iconFor(icon: string | undefined): vscode.ThemeIcon | vscode.Uri | undefined {
  const raw = icon?.trim();
  if (!raw) {
    return undefined;
  }
  return path.isAbsolute(raw) ? vscode.Uri.file(raw) : new vscode.ThemeIcon(raw);
}

export class UserNodeItem extends vscode.TreeItem {
  constructor(
    readonly node: ClickableNode,
    treeId: string,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(node.label, collapsibleState);
    this.id = treeId;
    this.description = node.description;
    this.tooltip = node.tooltip;
    this.iconPath = iconFor(node.icon);
    this.contextValue = node.actions && node.actions.length > 0 ? "userNodeWithActions" : "userNode";
    if (node.onClick || node.url) {
      this.command = { command: NODE_CLICK_COMMAND, title: node.label, arguments: [this] };
    }
  }
}

export async function runSafely(what: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (error) {
    logLine(`${what} failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    void vscode.window.showErrorMessage(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function registerNodeCommands(): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.commands.registerCommand(NODE_CLICK_COMMAND, (item?: UserNodeItem) => {
      const node = item?.node;
      if (!node) {
        return;
      }
      if (node.onClick) {
        return runSafely(`"${node.label}"`, node.onClick);
      }
      if (node.url) {
        return vscode.env.openExternal(vscode.Uri.parse(node.url));
      }
    }),
    vscode.commands.registerCommand(NODE_ACTIONS_COMMAND, async (item?: UserNodeItem) => {
      const actions: NodeAction[] = item?.node.actions ?? [];
      if (actions.length === 0) {
        return;
      }
      const picked =
        actions.length === 1
          ? actions[0]
          : (await vscode.window.showQuickPick(
              actions.map((action) => ({ label: action.label, action })),
              { placeHolder: item?.node.label }
            ))?.action;
      if (picked) {
        await runSafely(`"${picked.label}"`, picked.run);
      }
    })
  );
}
