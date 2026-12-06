import * as vscode from "vscode";
import type { CustomView, CustomViewOptions, ViewNode } from "../../resources/user-layer/agent-sessions";
import { logLine } from "./log";
import { UserNodeItem } from "./nodes";

// VS Code only shows views declared in an extension's package.json, so a
// fixed number of generic views (`agentSessions.slot1..N`) are declared up
// front, each hidden by a `when` context key until a user module claims it
// with api.views.createView(). The module supplies title and rows at
// runtime; releasing the slot (unload/reload) hides it again.

export const SLOT_COUNT = 5;

class SlotProvider implements vscode.TreeDataProvider<UserNodeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  options: CustomViewOptions | undefined;
  owner = "";
  onError: (message: string) => void = () => undefined;

  constructor(private readonly slotId: string) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: UserNodeItem): vscode.TreeItem {
    return element;
  }

  private toItem(node: ViewNode, path: string): UserNodeItem {
    const hasChildren = (node.children && node.children.length > 0) || node.hasChildren;
    const state = !hasChildren
      ? vscode.TreeItemCollapsibleState.None
      : (node.collapsed ?? !node.children)
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.Expanded;
    // Ids are scoped by parent path so a module only needs them unique among siblings.
    return new UserNodeItem(node, `${this.slotId}:${path}/${node.id}`, state);
  }

  async getChildren(element?: UserNodeItem): Promise<UserNodeItem[]> {
    const options = this.options;
    if (!options) {
      return [];
    }
    const parentPath = element ? String(element.id).slice(this.slotId.length + 1) : "";
    try {
      const parentNode = element?.node as ViewNode | undefined;
      const nodes = parentNode?.children ?? (await options.getChildren(parentNode));
      if (!Array.isArray(nodes)) {
        throw new Error("getChildren must return an array of rows");
      }
      return nodes.filter((node) => node && node.id && node.label !== undefined).map((node) => this.toItem(node, parentPath));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logLine(`[${this.owner}] view "${options.title}" getChildren failed: ${error instanceof Error ? error.stack ?? message : message}`);
      this.onError(`Error: ${message}`);
      return [];
    }
  }
}

interface Slot {
  viewId: string;
  provider: SlotProvider;
  treeView: vscode.TreeView<UserNodeItem>;
  claimed: boolean;
}

export class ViewSlots implements vscode.Disposable {
  private readonly slots: Slot[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private readonly onDidChangeClaimsEmitter = new vscode.EventEmitter<number>();
  /** Fires with the number of claimed slots whenever it changes. */
  readonly onDidChangeClaims = this.onDidChangeClaimsEmitter.event;

  constructor() {
    for (let i = 1; i <= SLOT_COUNT; i++) {
      const viewId = `agentSessions.slot${i}`;
      const provider = new SlotProvider(viewId);
      const treeView = vscode.window.createTreeView(viewId, { treeDataProvider: provider });
      this.slots.push({ viewId, provider, treeView, claimed: false });
      this.disposables.push(treeView);
      void vscode.commands.executeCommand("setContext", `${viewId}.active`, false);
    }
    this.disposables.push(this.onDidChangeClaimsEmitter);
  }

  get claimedCount(): number {
    return this.slots.filter((slot) => slot.claimed).length;
  }

  claim(owner: string, options: CustomViewOptions): CustomView {
    const slot = this.slots.find((s) => !s.claimed);
    if (!slot) {
      throw new Error(`all ${SLOT_COUNT} custom view slots are in use`);
    }
    slot.claimed = true;
    const { provider, treeView, viewId } = slot;
    provider.options = options;
    provider.owner = owner;
    provider.onError = (message) => {
      treeView.message = message;
    };
    treeView.title = options.title;
    treeView.message = options.message;
    treeView.badge = undefined;
    provider.refresh();
    void vscode.commands.executeCommand("setContext", `${viewId}.active`, true);
    this.onDidChangeClaimsEmitter.fire(this.claimedCount);

    const refresh = () => {
      // A previous error message clears on the next attempt, unless the module set one.
      if (treeView.message?.startsWith("Error: ")) {
        treeView.message = options.message;
      }
      provider.refresh();
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    if (options.refreshIntervalSeconds && options.refreshIntervalSeconds > 0) {
      timer = setInterval(() => {
        if (treeView.visible) {
          refresh();
        }
      }, Math.max(5, options.refreshIntervalSeconds) * 1000);
    }

    let released = false;
    return {
      viewId,
      get title() {
        return treeView.title ?? "";
      },
      set title(value: string) {
        treeView.title = value;
      },
      get message() {
        return treeView.message;
      },
      set message(value: string | undefined) {
        options.message = value;
        treeView.message = value;
      },
      get badge() {
        return treeView.badge ? { value: treeView.badge.value, tooltip: treeView.badge.tooltip } : undefined;
      },
      set badge(value) {
        treeView.badge = value;
      },
      get visible() {
        return treeView.visible;
      },
      refresh,
      dispose: () => {
        if (released) {
          return;
        }
        released = true;
        clearInterval(timer);
        provider.options = undefined;
        provider.onError = () => undefined;
        treeView.message = undefined;
        treeView.badge = undefined;
        provider.refresh();
        slot.claimed = false;
        void vscode.commands.executeCommand("setContext", `${viewId}.active`, false);
        this.onDidChangeClaimsEmitter.fire(this.claimedCount);
      },
    };
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
