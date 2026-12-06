import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

// One log for the user layer, visible both to people (the "Agent Sessions"
// output channel) and to agents running in a terminal, which can't see VS
// Code's UI (<user dir>/.state/log.txt).

const MAX_LOG_BYTES = 256 * 1024;

let channel: vscode.OutputChannel | undefined;
let logFile: string | undefined;

export function initLog(outputChannel: vscode.OutputChannel, stateDir: string): void {
  channel = outputChannel;
  logFile = path.join(stateDir, "log.txt");
}

export function getOutputChannel(): vscode.OutputChannel | undefined {
  return channel;
}

export function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") {
        return arg;
      }
      if (arg instanceof Error) {
        return arg.stack ?? arg.message;
      }
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

export function logLine(message: string): void {
  const line = `${new Date().toISOString()} ${message}`;
  channel?.appendLine(line);
  if (!logFile) {
    return;
  }
  try {
    const size = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
    if (size > MAX_LOG_BYTES) {
      // Keep the newest half rather than growing forever.
      const text = fs.readFileSync(logFile, "utf8");
      fs.writeFileSync(logFile, text.slice(text.length / 2), "utf8");
    }
    fs.appendFileSync(logFile, line + "\n", "utf8");
  } catch {
    // Logging must never throw into callers.
  }
}
