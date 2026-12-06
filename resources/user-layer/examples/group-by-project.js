// @ts-check
// Example: group sessions by project (the git repository containing each
// session's working directory), with a "New session here" action per
// project and the usual "new session" rows at the bottom.
// Copy to ../../extensions/group-by-project.js to enable.

const fs = require("fs");
const os = require("os");
const path = require("path");

// Layouts run on every change and must be fast: cache the repo lookups.
const rootCache = new Map();
/** @param {string} dir @returns {string} */
function projectRoot(dir) {
  if (!dir) {
    return "";
  }
  if (!rootCache.has(dir)) {
    let current = dir;
    let found = dir;
    while (true) {
      if (fs.existsSync(path.join(current, ".git"))) {
        found = current;
        break;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
    rootCache.set(dir, found);
  }
  return rootCache.get(dir) ?? dir;
}

const tilde = (/** @type {string} */ p) => (p.startsWith(os.homedir()) ? "~" + p.slice(os.homedir().length) : p);

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  api.views.setSessionLayout(({ sessions, agents }) => {
    /** @type {Map<string, import("../agent-sessions").SessionInfo[]>} */
    const byRoot = new Map();
    for (const s of sessions) {
      const root = projectRoot(s.cwd);
      byRoot.set(root, [...(byRoot.get(root) ?? []), s]);
    }
    /** @type {import("../agent-sessions").SessionTreeNode[]} */
    const groups = [...byRoot.entries()]
      .sort(([a], [b]) => path.basename(a).localeCompare(path.basename(b)))
      .map(([root, list]) => ({
        type: "group",
        id: root || "unknown",
        label: root ? path.basename(root) : "(unknown folder)",
        description: root ? tilde(root) : undefined,
        icon: "repo",
        children: list.map((s) => ({ type: "session", sessionId: s.id })),
        actions: root
          ? [{ label: "New session here", run: () => api.sessions.create(undefined, { cwd: root }) }]
          : undefined,
      }));
    const newRows = agents.map((a) => /** @type {const} */ ({ type: "newSession", agentId: a.id }));
    return groups.length ? [...groups, { type: "separator" }, ...newRows] : newRows;
  });
};

exports.apiVersion = 1;
