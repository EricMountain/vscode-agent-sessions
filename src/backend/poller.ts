import * as vscode from "vscode";
import { getAgentDefinition, getAgentDefinitions } from "../agentRegistry";
import { computeDisplayName } from "../naming";
import { getSetting } from "../settings";
import { SessionState } from "../types";
import { applyDisplayName } from "../userLayer/hooks";
import { SessionBackend } from "./types";

export class SessionPoller implements vscode.Disposable {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly onDidChangeEmitter = new vscode.EventEmitter<SessionState[]>();
  readonly onDidChange = this.onDidChangeEmitter.event;
  private lastSerialized = "";
  private lastGoodStates: SessionState[] = [];
  private warnedForCurrentFailure = false;
  private lastPollErrored = false;

  constructor(private readonly backend: SessionBackend, private readonly workspaceKey: string) {}

  // True only for the most recent poll() call - lets callers that need to
  // know "did we actually learn anything this time" (SessionStore's initial
  // poll) tell a real empty session list apart from a poll that failed and
  // fell back to stale/cached data.
  get lastPollHadError(): boolean {
    return this.lastPollErrored;
  }

  start(intervalMs: number): void {
    this.stop();
    this.timer = setInterval(() => void this.poll(), intervalMs);
    void this.poll();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async poll(): Promise<SessionState[]> {
    const followTerminalTitle = getSetting<boolean>("followTerminalTitle", true);
    let infos;
    try {
      infos = await this.backend.listSessions(this.workspaceKey);
    } catch (error) {
      this.lastPollErrored = true;
      if (!this.warnedForCurrentFailure) {
        this.warnedForCurrentFailure = true;
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showWarningMessage(`Agent Sessions: failed to query ${this.backend.label} (${message}).`);
      }
      // Don't let a transient exec failure make live sessions vanish from the
      // UI - report the last known-good list instead, and skip onDidChange
      // since nothing has actually changed from the store's point of view.
      return this.lastGoodStates;
    }
    this.lastPollErrored = false;
    this.warnedForCurrentFailure = false;

    const ordinalByAgent = new Map<string, number>();
    const states: SessionState[] = infos.map((info) => {
      const ordinal = (ordinalByAgent.get(info.agentId) ?? 0) + 1;
      ordinalByAgent.set(info.agentId, ordinal);
      const agent = getAgentDefinition(info.agentId);
      const agentLabel = agent?.label ?? getAgentDefinitions()[0]?.label ?? "Agent";
      const state: SessionState = {
        id: info.id,
        name: info.name,
        backend: this.backend.kind,
        agentId: info.agentId,
        title: info.title,
        displayName: computeDisplayName(info.title, agentLabel, ordinal, followTerminalTitle),
        cwd: info.cwd,
        status: info.dead ? "exited" : "running",
        exitCode: info.exitCode,
        agentStatus: info.agentStatus,
        cols: 0,
        rows: 0,
      };
      state.displayName = applyDisplayName(state);
      return state;
    });

    this.lastGoodStates = states;
    const serialized = JSON.stringify(states);
    if (serialized !== this.lastSerialized) {
      this.lastSerialized = serialized;
      this.onDidChangeEmitter.fire(states);
    }
    return states;
  }

  dispose(): void {
    this.stop();
    this.onDidChangeEmitter.dispose();
  }
}
