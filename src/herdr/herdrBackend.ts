import { execFile } from "child_process";
import { AgentStatus, AttachCommand, BackendSessionInfo, SESSION_PREFIX, SessionBackend, SessionLaunch, sessionName } from "../backend/types";
import { HerdrRpc, HerdrRpcError } from "./rpc";

// Sessions as herdr-core terminals (https://herdr.dev/core/). The core runs
// detached from VS Code (launchd/systemd) and keeps terminals alive the way
// the tmux server does. Each extension-made terminal is named `ag_<id>` and
// labelled `agentSessions=1`, `agentId`, `workspace`; finished terminals are
// kept by the core until `terminal.rm`, which plays the role of tmux's
// remain-on-exit. HC_SESSION isolates our core from the user's own unless
// they point agentSessions.herdrSession at it on purpose.

const OWNER_LABEL = "agentSessions";

// Fields of the core's `Terminal` record that we read (see `hc schema`).
interface HcStatus {
  state: string;
  app?: string;
  msg?: string;
  kind?: string | null;
  progress?: number | null;
  title?: string;
}

interface HcTerminal {
  name: string | null;
  state: string;
  labels?: Record<string, string>;
  title?: string;
  cwd?: string;
  created_ms?: number;
  finished_ms?: number | null;
  exit_code?: number | null;
  status?: HcStatus | null;
}

// Must outlast hc's own escalation (hangup, then terminate, then kill).
const KILL_TIMEOUT_MS = 30_000;
// terminal.send waits for a person's unsent draft (config draft_wait, 60 s
// by default) or ~3 s of quiet before typing.
const SEND_TIMEOUT_MS = 90_000;
const RM_RETRIES = 15;
const RM_RETRY_DELAY_MS = 200;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function toAgentStatus(status: HcStatus | null | undefined): AgentStatus | undefined {
  if (!status?.state) {
    return undefined;
  }
  const result: AgentStatus = { state: status.state };
  if (status.app) {
    result.app = status.app;
  }
  if (status.msg) {
    result.msg = status.msg;
  }
  if (status.kind) {
    result.kind = status.kind;
  }
  if (typeof status.progress === "number") {
    result.progress = status.progress;
  }
  return result;
}

export class HerdrBackend implements SessionBackend {
  readonly kind = "herdr" as const;
  readonly label = "herdr-core";
  private readonly env: Record<string, string>;
  private readonly rpc: HerdrRpc;

  constructor(private readonly hcPath: string, session: string) {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), HC_SESSION: session };
    // Both would aim hc somewhere other than the core HC_SESSION names, and
    // HC_TERMINAL_ID would make the extension host pose as a terminal's
    // program (it's set when VS Code itself was started from an hc terminal).
    delete env.HC_SOCKET;
    delete env.HC_TERMINAL_ID;
    this.env = env;
    this.rpc = new HerdrRpc(hcPath, env);
  }

  isAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile(this.hcPath, ["--version"], { env: this.env }, (error) => resolve(!error));
    });
  }

  async createSession(launch: SessionLaunch, cwd: string, workspaceKey: string, cols: number, rows: number): Promise<void> {
    // Same as tmux: the command line goes through the user's shell, so
    // `command` resolves the way it would in their terminal. `exec` keeps the
    // agent as the terminal's program, so its exit code is the session's.
    const shell = process.env.SHELL || "/bin/sh";
    const commandLine = [launch.command, ...launch.args].map(shellQuote).join(" ");
    await this.rpc.request("terminal.run", {
      argv: [shell, "-c", `exec ${commandLine}`],
      name: sessionName(launch.id),
      cwd,
      env: launch.env,
      labels: { [OWNER_LABEL]: "1", agentId: launch.agentId, workspace: workspaceKey },
      size: { cols: Math.max(1, cols), rows: Math.max(1, rows) },
      // Not a child of whatever terminal VS Code may have been started from:
      // children end with their parent, and parents get notes typed at them.
      no_parent: true,
      no_notify: true,
    });
  }

  async listSessions(workspaceKey?: string): Promise<BackendSessionInfo[]> {
    const labels: Record<string, string> = { [OWNER_LABEL]: "1" };
    if (workspaceKey) {
      labels.workspace = workspaceKey;
    }
    const result = await this.rpc.request<{ terminals: HcTerminal[] }>("terminal.list", { all: true, labels });
    const sessions: BackendSessionInfo[] = [];
    for (const terminal of result.terminals ?? []) {
      const name = terminal.name ?? "";
      if (!name.startsWith(SESSION_PREFIX)) {
        continue;
      }
      const dead = terminal.state === "finished";
      sessions.push({
        name,
        id: name.slice(SESSION_PREFIX.length),
        agentId: terminal.labels?.agentId ?? "",
        workspace: terminal.labels?.workspace ?? "",
        dead,
        exitCode: dead && typeof terminal.exit_code === "number" ? terminal.exit_code : undefined,
        title: terminal.title ?? "",
        created: (terminal.created_ms ?? 0) / 1000,
        deadAt: dead && terminal.finished_ms ? terminal.finished_ms / 1000 : undefined,
        cwd: terminal.cwd ?? "",
        agentStatus: dead ? undefined : toAgentStatus(terminal.status),
      });
    }
    sessions.sort((a, b) => a.created - b.created);
    return sessions;
  }

  async sendText(name: string, text: string, enter: boolean): Promise<void> {
    if (!enter) {
      // hc only offers "paste, then press Enter" (terminal.send) and named
      // keys (terminal.keys); there is no way to type text and stop there.
      throw new Error("the herdr-core backend can only send text followed by Enter: pass { enter: true }");
    }
    if (!text) {
      await this.rpc.request("terminal.keys", { terminal: name, keys: ["enter"] });
      return;
    }
    // force: type even when the program reports `blocked`, like tmux would.
    await this.rpc.request("terminal.send", { terminal: name, text, force: true }, SEND_TIMEOUT_MS);
  }

  async capture(name: string, scrollback: number): Promise<string> {
    const result = await this.rpc.request<{ text: string }>("terminal.read", {
      terminal: name,
      lines: Math.max(0, Math.floor(scrollback)),
    });
    return result.text ?? "";
  }

  async killSession(name: string): Promise<void> {
    try {
      await this.rpc.request("terminal.kill", { terminal: name }, KILL_TIMEOUT_MS);
    } catch {
      // Already finished or gone; rm below settles it either way.
    }
    for (let attempt = 0; attempt < RM_RETRIES; attempt++) {
      try {
        await this.rpc.request("terminal.rm", { terminal: name });
        return;
      } catch (error) {
        if (error instanceof HerdrRpcError && error.kind === "not_found") {
          return;
        }
        // Most likely still finishing after the kill.
        await new Promise((resolve) => setTimeout(resolve, RM_RETRY_DELAY_MS));
      }
    }
  }

  attachCommand(name: string): AttachCommand {
    return { file: this.hcPath, args: ["attach", name], env: this.env };
  }

  dispose(): void {
    this.rpc.dispose();
  }
}
