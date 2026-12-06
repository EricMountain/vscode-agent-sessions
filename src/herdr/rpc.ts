import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { logLine } from "../userLayer/log";

// JSON-RPC 2.0 to a herdr-core core, one message per line, through
// `hc connect` (the CLI's stdin/stdout bridge to the core's socket). Going
// through the CLI rather than the socket keeps socket discovery (XDG runtime
// dir, Windows pipes, HC_SOCKET) and starting the core on demand in hc's
// hands. One long-lived bridge serves every call; it is respawned on the next
// call if it dies. Killing the bridge never touches the core or its terminals.

export class HerdrRpcError extends Error {
  constructor(message: string, readonly code: number, readonly kind: string | undefined) {
    super(message);
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export class HerdrRpc {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";
  private lastStderr = "";
  private disposed = false;

  constructor(private readonly hcPath: string, private readonly env: Record<string, string>) {}

  request<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error("herdr-core connection closed"));
    }
    const proc = this.ensureProcess();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`herdr-core: ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.proc) {
      return this.proc;
    }
    const proc = spawn(this.hcPath, ["connect"], { env: this.env, stdio: "pipe" });
    this.proc = proc;
    this.buffer = "";
    this.lastStderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      this.lastStderr = (this.lastStderr + chunk).slice(-2000);
    });
    // stdin errors (EPIPE after the bridge died) surface through 'close'.
    proc.stdin.on("error", () => undefined);
    const onGone = (reason: string) => {
      if (this.proc !== proc) {
        return;
      }
      this.proc = undefined;
      const detail = this.lastStderr.trim() || reason;
      if (!this.disposed) {
        logLine(`herdr-core bridge (hc connect) ended: ${detail}`);
      }
      this.failAll(new Error(`herdr-core: ${detail}`));
    };
    proc.on("error", (error) => onGone(error.message));
    proc.on("close", (code, signal) => onGone(`hc connect exited (${signal ?? code})`));
    return proc;
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        this.onMessage(line);
      }
    }
  }

  private onMessage(line: string): void {
    let message: { id?: number; result?: unknown; error?: { code: number; message: string; data?: { kind?: string; hint?: string } } };
    try {
      message = JSON.parse(line);
    } catch {
      logLine(`herdr-core: unparseable line from hc connect: ${line.slice(0, 200)}`);
      return;
    }
    // Notifications (events, heartbeats) carry no id; nothing subscribes yet.
    if (typeof message.id !== "number") {
      return;
    }
    const entry = this.pending.get(message.id);
    if (!entry) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      const { code, message: text, data } = message.error;
      const hint = data?.hint ? ` (${data.hint})` : "";
      entry.reject(new HerdrRpcError(`${text}${hint}`, code, data?.kind));
    } else {
      entry.resolve(message.result);
    }
  }

  private failAll(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.failAll(new Error("herdr-core connection closed"));
    const proc = this.proc;
    this.proc = undefined;
    proc?.kill();
  }
}
