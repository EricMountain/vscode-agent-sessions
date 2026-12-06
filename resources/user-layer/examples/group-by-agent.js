// @ts-check
// Example: session list as a tree, one group per agent type, each group
// ending with that agent's "new session" row.
// Copy to ../../extensions/group-by-agent.js to enable.

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  api.views.setSessionLayout(({ sessions, agents, defaultAgentId }) =>
    agents.map((agent) => {
      const mine = sessions.filter((s) => s.agentId === agent.id);
      return {
        type: "group",
        id: agent.id,
        label: agent.label,
        description: mine.length ? `${mine.length} running` : agent.id === defaultAgentId ? "default" : undefined,
        icon: agent.icon || "terminal",
        collapsed: mine.length === 0,
        children: [
          ...mine.map((s) => /** @type {const} */ ({ type: "session", sessionId: s.id })),
          { type: "newSession", agentId: agent.id },
        ],
      };
    })
  );
  // Sessions whose agent was since removed from config aren't in any group:
  // the core appends them at the end rather than hiding them.
};

exports.apiVersion = 1;
