import * as vscode from "vscode";
import type {
  SessionInfo,
  SessionLaunchContext,
  SessionLayout,
  SessionLayoutInput,
  SessionTreeNode,
  UserAction,
} from "../../resources/user-layer/agent-sessions";
import { AgentDefinition, SessionState } from "../types";
import { logLine } from "./log";

// Extension points the core consults. User extension modules fill these via
// the api object (see loader.ts); the core calls the run*/apply* helpers.
// Every hook runs inside a try/catch: a broken user module must never break
// the session list or session creation.

type DisplayNameHook = (session: SessionState, current: string) => string | undefined;
type DecorateHook = (session: SessionState, item: vscode.TreeItem) => void;
type WillCreateHook = (ctx: SessionLaunchContext) => void | Promise<void>;

interface Entry<T> {
  owner: string;
  fn: T;
}

const displayNameHooks: Entry<DisplayNameHook>[] = [];
const decorateHooks: Entry<DecorateHook>[] = [];
const willCreateHooks: Entry<WillCreateHook>[] = [];
const runtimeAgents: Entry<AgentDefinition>[] = [];
const actions: Entry<UserAction>[] = [];
const sessionLayouts: Entry<SessionLayout>[] = [];

const changeEmitter = new vscode.EventEmitter<void>();
/** Fires when hooks affecting how sessions/agents are displayed change. */
export const onDidChangeHooks = changeEmitter.event;

function add<T>(list: Entry<T>[], owner: string, fn: T, notify = true): vscode.Disposable {
  const entry = { owner, fn };
  list.push(entry);
  if (notify) {
    changeEmitter.fire();
  }
  return new vscode.Disposable(() => {
    const index = list.indexOf(entry);
    if (index >= 0) {
      list.splice(index, 1);
      if (notify) {
        changeEmitter.fire();
      }
    }
  });
}

function report(owner: string, what: string, error: unknown): void {
  logLine(`[${owner}] ${what} hook failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

export const registry = {
  addDisplayName: (owner: string, fn: DisplayNameHook) => add(displayNameHooks, owner, fn),
  addDecorate: (owner: string, fn: DecorateHook) => add(decorateHooks, owner, fn),
  addWillCreate: (owner: string, fn: WillCreateHook) => add(willCreateHooks, owner, fn, false),
  addAgent: (owner: string, agent: AgentDefinition) => add(runtimeAgents, owner, agent),
  addAction: (owner: string, action: UserAction) => add(actions, owner, action, false),
  addSessionLayout: (owner: string, layout: SessionLayout) => {
    if (sessionLayouts.length > 0) {
      logLine(`[${owner}] session layout replaces the one set by ${sessionLayouts[sessionLayouts.length - 1].owner}`);
    }
    return add(sessionLayouts, owner, layout);
  },
  /** Ask the core to rebuild anything derived from hooks (labels, session list). */
  notifyChanged: () => changeEmitter.fire(),
};

export function toInfo(session: SessionState): SessionInfo {
  return {
    id: session.id,
    tmuxName: session.name,
    backend: session.backend,
    agentId: session.agentId,
    title: session.title,
    displayName: session.displayName,
    cwd: session.cwd,
    status: session.status,
    exitCode: session.exitCode,
    agentStatus: session.agentStatus ? { ...session.agentStatus } : undefined,
  };
}

/** The active user layout's nodes, or undefined to use the default (none set, or it threw). */
export function runSessionLayout(input: SessionLayoutInput): SessionTreeNode[] | undefined {
  const entry = sessionLayouts[sessionLayouts.length - 1];
  if (!entry) {
    return undefined;
  }
  try {
    const nodes = entry.fn(input);
    if (!Array.isArray(nodes)) {
      throw new Error("layout must return an array of nodes");
    }
    return nodes;
  } catch (error) {
    report(entry.owner, "session layout", error);
    return undefined;
  }
}

export function getRuntimeAgents(): AgentDefinition[] {
  return runtimeAgents.map((entry) => entry.fn);
}

export function getActions(): { owner: string; action: UserAction }[] {
  return actions.map((entry) => ({ owner: entry.owner, action: entry.fn }));
}

export function applyDisplayName(session: SessionState): string {
  let name = session.displayName;
  for (const { owner, fn } of displayNameHooks) {
    try {
      const next = fn({ ...session, displayName: name }, name);
      if (typeof next === "string" && next.trim()) {
        name = next;
      }
    } catch (error) {
      report(owner, "displayName", error);
    }
  }
  return name;
}

export function applyDecorations(session: SessionState, item: vscode.TreeItem): void {
  const { id, command, contextValue } = item;
  for (const { owner, fn } of decorateHooks) {
    try {
      fn(session, item);
    } catch (error) {
      report(owner, "decorateSessionItem", error);
    }
  }
  // These drive selection and the kill button; keep them core-owned.
  item.id = id;
  item.command = command;
  item.contextValue = contextValue;
}

export async function runWillCreate(ctx: SessionLaunchContext): Promise<void> {
  for (const { owner, fn } of [...willCreateHooks]) {
    try {
      await fn(ctx);
    } catch (error) {
      report(owner, "onWillCreateSession", error);
    }
  }
}
