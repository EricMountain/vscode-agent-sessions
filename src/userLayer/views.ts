import * as vscode from "vscode";
import type { CustomView, CustomViewOptions, ViewButton, ViewNode } from "../../resources/user-layer/agent-sessions";
import type { SessionsButtonIcon } from "../../resources/user-layer/agent-sessions";
import { logLine } from "./log";
import { UserNodeItem, runSafely } from "./nodes";
import slotConfig from "./viewSlots.json";

// VS Code only shows views declared in an extension's package.json, so a
// fixed number of generic views (`agentSessions.slot1..N`) are declared up
// front, each hidden by a `when` context key until a user module claims it
// with api.views.createView(). The module supplies title and rows at
// runtime; releasing the slot (unload/reload) hides it again.
//
// Title-bar buttons work the same way: package.json declares a command per
// (slot, catalogue icon), each shown only while its context key
// `agentSessions.slotN.button.<icon>` is true. See scripts/view-slots.js,
// which generates those entries from viewSlots.json.

export const SLOT_COUNT: number = slotConfig.slotCount;
export const MAX_BUTTONS_PER_VIEW: number = slotConfig.maxButtonsPerView;
const BUTTON_ICONS = new Set(slotConfig.buttonIcons.map((entry) => entry.icon));
const SESSIONS_BUTTON_ICONS = new Set(slotConfig.sessionsButtons.map((entry) => entry.icon));

type SessionsButtonOverride = { run(): unknown | Promise<unknown> } | null;

/**
 * Overrides for the Sessions list's own title-bar buttons. Each position has
 * a core default command and a generic `agentSessions.list.button.<icon>`
 * command; context key `agentSessions.list.button.<icon>` ("custom",
 * "hidden" or unset) picks which one package.json shows.
 */
export class SessionsButtons implements vscode.Disposable {
  private readonly overrides = new Map<string, { owner: string; button: SessionsButtonOverride }[]>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    for (const icon of SESSIONS_BUTTON_ICONS) {
      this.overrides.set(icon, []);
      void vscode.commands.executeCommand("setContext", `agentSessions.list.button.${icon}`, undefined);
      this.disposables.push(
        vscode.commands.registerCommand(`agentSessions.list.button.${icon}`, () => {
          const button = this.current(icon);
          return button ? runSafely(`Sessions ${icon} button`, () => button.run()) : undefined;
        })
      );
    }
  }

  private current(icon: string): SessionsButtonOverride | undefined {
    const stack = this.overrides.get(icon) ?? [];
    return stack.length > 0 ? stack[stack.length - 1].button : undefined;
  }

  private sync(icon: string): void {
    const current = this.current(icon);
    const state = current === undefined ? undefined : current === null ? "hidden" : "custom";
    void vscode.commands.executeCommand("setContext", `agentSessions.list.button.${icon}`, state);
  }

  set(owner: string, icon: SessionsButtonIcon, button: SessionsButtonOverride): vscode.Disposable {
    const stack = this.overrides.get(icon);
    if (!stack) {
      throw new Error(`"${icon}" is not a Sessions button; use one of: ${[...SESSIONS_BUTTON_ICONS].join(", ")}`);
    }
    if (button !== null && (typeof button !== "object" || typeof button.run !== "function")) {
      throw new Error("setSessionsButton needs { run() } or null");
    }
    if (stack.length > 0) {
      logLine(`[${owner}] Sessions ${icon} button replaces the one set by ${stack[stack.length - 1].owner}`);
    }
    const entry = { owner, button };
    stack.push(entry);
    this.sync(icon);
    return new vscode.Disposable(() => {
      const index = stack.indexOf(entry);
      if (index >= 0) {
        stack.splice(index, 1);
        this.sync(icon);
      }
    });
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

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
  /** Claimed title-bar buttons, by icon. */
  buttons: Map<string, ViewButton>;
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
      const slot: Slot = { viewId, provider, treeView, claimed: false, buttons: new Map() };
      this.slots.push(slot);
      this.disposables.push(treeView);
      void vscode.commands.executeCommand("setContext", `${viewId}.active`, false);
      for (const icon of BUTTON_ICONS) {
        const command = `${viewId}.button.${icon}`;
        void vscode.commands.executeCommand("setContext", command, false);
        this.disposables.push(
          vscode.commands.registerCommand(command, () => {
            const button = slot.buttons.get(icon);
            return button ? runSafely(`"${treeView.title}" ${icon} button`, () => button.run()) : undefined;
          })
        );
      }
    }
    this.disposables.push(this.onDidChangeClaimsEmitter);
  }

  get claimedCount(): number {
    return this.slots.filter((slot) => slot.claimed).length;
  }

  private static validateButton(button: ViewButton, existing: Map<string, ViewButton>): void {
    if (!button || typeof button.run !== "function") {
      throw new Error("a view button needs an icon and a run() function");
    }
    if (!BUTTON_ICONS.has(button.icon)) {
      throw new Error(`"${button.icon}" is not an available button icon; use one of: ${[...BUTTON_ICONS].join(", ")}`);
    }
    if (existing.has(button.icon)) {
      throw new Error(`this view already has a "${button.icon}" button`);
    }
    if (existing.size >= MAX_BUTTONS_PER_VIEW) {
      throw new Error(`a view can have at most ${MAX_BUTTONS_PER_VIEW} buttons`);
    }
  }

  private setButton(slot: Slot, icon: string, button: ViewButton | undefined): void {
    if (button) {
      slot.buttons.set(icon, button);
    } else {
      slot.buttons.delete(icon);
    }
    void vscode.commands.executeCommand("setContext", `${slot.viewId}.button.${icon}`, !!button);
  }

  claim(owner: string, options: CustomViewOptions): CustomView {
    const slot = this.slots.find((s) => !s.claimed);
    if (!slot) {
      throw new Error(`all ${SLOT_COUNT} custom view slots are in use`);
    }
    // Validate up front so a bad button list doesn't leave a half-claimed slot.
    const initial = new Map<string, ViewButton>();
    for (const button of options.buttons ?? []) {
      ViewSlots.validateButton(button, initial);
      initial.set(button.icon, button);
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
    for (const [icon, button] of initial) {
      this.setButton(slot, icon, button);
    }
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
      addButton: (button) => {
        if (released) {
          throw new Error("this view has been disposed");
        }
        ViewSlots.validateButton(button, slot.buttons);
        this.setButton(slot, button.icon, button);
        return new vscode.Disposable(() => {
          if (!released && slot.buttons.get(button.icon) === button) {
            this.setButton(slot, button.icon, undefined);
          }
        });
      },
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
        for (const icon of [...slot.buttons.keys()]) {
          this.setButton(slot, icon, undefined);
        }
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
