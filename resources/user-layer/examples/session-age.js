// @ts-check
// Example: label hooks. Appends how long each session has been running to
// its name, and puts the agent id and tmux session in the row's tooltip.
// Copy to ../../extensions/session-age.js to enable.

const started = new Map();

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  // Sessions that already existed count from when this module loaded.
  for (const s of api.sessions.list()) {
    started.set(s.id, Date.now());
  }
  api.sessions.onDidCreate((s) => started.set(s.id, Date.now()));

  // Runs on every poll, so the age stays current. Keep it cheap.
  api.hooks.displayName((session, current) => {
    const since = started.get(session.id);
    if (since === undefined) {
      return undefined;
    }
    const minutes = Math.floor((Date.now() - since) / 60000);
    const age = minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`;
    return `${current} · ${age}`;
  });

  api.hooks.decorateSessionItem((session, item) => {
    item.tooltip = `${session.title || session.displayName}\nagent: ${session.agentId}\n${session.backend ?? "tmux"}: ${session.tmuxName}`;
  });
};

exports.apiVersion = 1;
