import * as vscode from "vscode";
import type { SessionTreeNode } from "../resources/user-layer/agent-sessions";
import { getAgentDefinition, getAgentDefinitions, getDefaultAgentId, resolveAgentTreeIcon } from "./agentRegistry";
import { SessionStore } from "./sessionStore";
import { AgentDefinition, SessionState } from "./types";
import { applyDecorations, runSessionLayout, toInfo } from "./userLayer/hooks";
import { logLine } from "./userLayer/log";
import { UserNodeItem } from "./userLayer/nodes";

export class SessionTreeItem extends vscode.TreeItem {
  constructor(readonly session: SessionState, isActive: boolean) {
    super(session.displayName, vscode.TreeItemCollapsibleState.None);
    this.id = session.id;
    this.contextValue = "session";
    this.description = session.status === "exited" ? "exited" : isActive ? "•" : undefined;
    this.tooltip = session.title || session.displayName;
    const agent = getAgentDefinition(session.agentId);
    this.iconPath = agent ? resolveAgentTreeIcon(agent) : new vscode.ThemeIcon("terminal");
    this.command = {
      command: "agentSessions.selectSession",
      title: "Open Agent Session",
      arguments: [session.id],
    };
    applyDecorations(session, this);
  }
}

// Always-present rows (by default after the real sessions) so "start a new
// one" stays a single click without a separate view/section.
export class NewSessionTreeItem extends vscode.TreeItem {
  constructor(agent: AgentDefinition, isDefault: boolean, treeId: string) {
    super(agent.label, vscode.TreeItemCollapsibleState.None);
    this.id = treeId;
    this.contextValue = "newSessionButton";
    this.description = isDefault ? "New session (default)" : "New session";
    this.tooltip = `Start a new ${agent.label} session`;
    this.iconPath = resolveAgentTreeIcon(agent);
    this.command = {
      command: "agentSessions.newSession",
      title: "New Agent Session",
      arguments: [agent.id],
    };
  }
}

// TreeItem has no native separator widget (unlike QuickPickItemKind.Separator),
// so fake a thin dividing line with an inert, unlabeled row.
export class SeparatorTreeItem extends vscode.TreeItem {
  constructor(treeId: string) {
    super("──────────────────────────", vscode.TreeItemCollapsibleState.None);
    this.id = treeId;
    this.contextValue = "separator";
  }
}

export type AgentSessionsTreeItem = SessionTreeItem | NewSessionTreeItem | SeparatorTreeItem | UserNodeItem;

// The list is built from a SessionTreeNode[] layout: the built-in flat one
// (sessions, separator, one "new session" row per agent) or one set by a
// user module via api.views.setSessionLayout(). The whole tree is rebuilt on
// every root request and kept in parent/child maps, so nested layouts work
// with treeView.reveal() (which needs getParent).
export class SessionTreeProvider implements vscode.TreeDataProvider<AgentSessionsTreeItem> {
  private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
  private roots: AgentSessionsTreeItem[] = [];
  private readonly childrenOf = new Map<AgentSessionsTreeItem, AgentSessionsTreeItem[]>();
  private readonly parentOf = new Map<AgentSessionsTreeItem, AgentSessionsTreeItem | undefined>();
  private readonly sessionItems = new Map<string, SessionTreeItem>();

  constructor(private readonly store: SessionStore, private readonly tmuxAvailable: boolean) {
    this.store.onDidChangeSessions(() => this.refresh());
    this.store.onDidChangeActive(() => this.refresh());
  }

  getTreeItem(element: AgentSessionsTreeItem): vscode.TreeItem {
    return element;
  }

  getParent(element: AgentSessionsTreeItem): AgentSessionsTreeItem | undefined {
    return this.parentOf.get(element);
  }

  getChildren(element?: AgentSessionsTreeItem): AgentSessionsTreeItem[] {
    if (!element) {
      this.build();
      return this.roots;
    }
    return this.childrenOf.get(element) ?? [];
  }

  /** The current tree item for a session (building the tree if needed), for reveal(). */
  findSessionItem(id: string): SessionTreeItem | undefined {
    if (!this.sessionItems.has(id)) {
      this.build();
    }
    return this.sessionItems.get(id);
  }

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  private defaultLayout(): SessionTreeNode[] {
    const sessions: SessionTreeNode[] = this.store.getSessions().map((s) => ({ type: "session", sessionId: s.id }));
    const newRows: SessionTreeNode[] = this.tmuxAvailable
      ? getAgentDefinitions().map((agent) => ({ type: "newSession", agentId: agent.id }))
      : [];
    if (sessions.length === 0 || newRows.length === 0) {
      return [...sessions, ...newRows];
    }
    return [...sessions, { type: "separator" }, ...newRows];
  }

  private build(): void {
    this.roots = [];
    this.childrenOf.clear();
    this.parentOf.clear();
    this.sessionItems.clear();

    const activeId = this.store.getActiveId();
    const sessions = new Map(this.store.getSessions().map((s) => [s.id, s]));
    const defaultAgentId = getDefaultAgentId();
    const layout =
      runSessionLayout({
        sessions: this.store.getSessions().map(toInfo),
        activeId,
        agents: getAgentDefinitions(),
        defaultAgentId,
        defaultLayout: () => this.defaultLayout(),
      }) ?? this.defaultLayout();

    const usedIds = new Set<string>();
    let separators = 0;
    const claimId = (id: string): boolean => {
      if (usedIds.has(id)) {
        logLine(`session layout: duplicate row id "${id}" skipped`);
        return false;
      }
      usedIds.add(id);
      return true;
    };

    const convert = (node: SessionTreeNode, parent: AgentSessionsTreeItem | undefined): AgentSessionsTreeItem | undefined => {
      let item: AgentSessionsTreeItem | undefined;
      switch (node?.type) {
        case "session": {
          const session = sessions.get(node.sessionId);
          if (session && claimId(session.id)) {
            const sessionItem = new SessionTreeItem(session, session.id === activeId);
            this.sessionItems.set(session.id, sessionItem);
            item = sessionItem;
          }
          break;
        }
        case "newSession": {
          const agent = this.tmuxAvailable ? getAgentDefinition(node.agentId) : undefined;
          if (agent && claimId(`new-session:${agent.id}`)) {
            item = new NewSessionTreeItem(agent, agent.id === defaultAgentId, `new-session:${agent.id}`);
          }
          break;
        }
        case "separator":
          item = new SeparatorTreeItem(`separator:${separators++}`);
          break;
        case "group": {
          const treeId = `group:${node.id}`;
          if (claimId(treeId)) {
            const state = node.collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded;
            item = new UserNodeItem(node, treeId, state);
            const children = (node.children ?? [])
              .map((child) => convert(child, item))
              .filter((child): child is AgentSessionsTreeItem => !!child);
            this.childrenOf.set(item, children);
          }
          break;
        }
        case "item": {
          const treeId = `item:${node.id}`;
          if (claimId(treeId)) {
            item = new UserNodeItem(node, treeId, vscode.TreeItemCollapsibleState.None);
          }
          break;
        }
      }
      if (item) {
        this.parentOf.set(item, parent);
      }
      return item;
    };

    this.roots = layout.map((node) => convert(node, undefined)).filter((item): item is AgentSessionsTreeItem => !!item);

    // A layout must not be able to hide a running agent: anything it left
    // out goes at the end of the root.
    for (const session of sessions.values()) {
      if (!this.sessionItems.has(session.id)) {
        const item = new SessionTreeItem(session, session.id === activeId);
        this.sessionItems.set(session.id, item);
        this.parentOf.set(item, undefined);
        this.roots.push(item);
      }
    }
  }
}
