import type { AgentStatus, BackendKind } from "../../resources/user-layer/agent-sessions";

export type { AgentStatus, BackendKind };

// What the core asks of whatever hosts the agent processes. Every session
// lives outside the extension host in the backend's own server (a tmux
// server, or a herdr-core core) and is found again by name on activation.
// Session names are always `ag_<id>`.

export interface SessionLaunch {
  id: string;
  agentId: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface BackendSessionInfo {
  /** Backend-side name, `ag_<id>`. */
  name: string;
  id: string;
  agentId: string;
  workspace: string;
  dead: boolean;
  exitCode: number | undefined;
  title: string;
  /** Unix seconds. */
  created: number;
  /** Unix seconds the program ended; undefined if alive or not reported. */
  deadAt: number | undefined;
  cwd: string;
  /** What the program reports about itself (herdr: OSC 7501). */
  agentStatus: AgentStatus | undefined;
}

/** How to spawn an interactive client for a session under a PTY. */
export interface AttachCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
}

export interface SessionBackend {
  readonly kind: BackendKind;
  /** For messages: "tmux", "herdr-core". */
  readonly label: string;
  isAvailable(): Promise<boolean>;
  createSession(launch: SessionLaunch, cwd: string, workspaceKey: string, cols: number, rows: number): Promise<void>;
  /** Every session this extension made, or only one workspace's. Sorted oldest first. */
  listSessions(workspaceKey?: string): Promise<BackendSessionInfo[]>;
  /** End the program if still running and forget the session. Never throws for a session that's already gone. */
  killSession(name: string): Promise<void>;
  sendText(name: string, text: string, enter: boolean): Promise<void>;
  capture(name: string, scrollback: number): Promise<string>;
  attachCommand(name: string): AttachCommand;
  dispose(): void;
}

export const SESSION_PREFIX = "ag_";

export function sessionName(id: string): string {
  return `${SESSION_PREFIX}${id}`;
}
