// @ts-check
// Example: user actions (listed by "Agent Sessions: Run User Action..." and
// bindable as commands agentSessions.user.<id>). Copy to
// ../../extensions/broadcast.js to enable.

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  const vscode = api.vscode;

  api.actions.register({
    id: "broadcast",
    label: "Send a prompt to every running session",
    run: async () => {
      const text = await vscode.window.showInputBox({ prompt: "Prompt to send to every running agent" });
      if (!text) {
        return;
      }
      const running = api.sessions.list().filter((s) => s.status === "running");
      for (const s of running) {
        await api.sessions.sendText(s.id, text, { enter: true });
      }
      api.log(`broadcast to ${running.length} session(s)`);
    },
  });

  api.actions.register({
    id: "copyScreen",
    label: "Copy the active session's screen to the clipboard",
    run: async () => {
      const id = api.sessions.getActiveId();
      if (!id) {
        return;
      }
      await vscode.env.clipboard.writeText(await api.sessions.capture(id, { scrollback: 200 }));
    },
  });

  api.sessions.onDidExit((s) => {
    if (s.exitCode) {
      void vscode.window.showWarningMessage(`${s.displayName} exited with code ${s.exitCode}`);
    }
  });
};

exports.apiVersion = 1;
