// @ts-check
// Example: adjust how sessions are launched, and register an extra agent at
// runtime. Copy to ../../extensions/launch-env.js to enable.

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  api.hooks.onWillCreateSession((ctx) => {
    // Every session gets this variable; tweak per agent via ctx.agent.id.
    ctx.env.AGENT_SESSIONS_EXAMPLE = "1";
    if (ctx.agent.id === "claude-code") {
      // e.g. ctx.args.push("--model", "opus");
    }
  });

  // Not persisted to config; gone when this module is removed or disabled.
  api.agents.register({ id: "shell", label: "Shell", command: process.env.SHELL || "bash", icon: "terminal" });
};

exports.apiVersion = 1;
