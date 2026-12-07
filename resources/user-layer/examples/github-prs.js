// @ts-check
// Example: a "My Pull Requests" section in the Agent Sessions side bar,
// listing your open GitHub PRs grouped by repository. Click a PR to open it;
// its "..." menu can hand it to the active agent session.
// Needs the GitHub CLI (`gh`), signed in.
// Copy to ../../extensions/github-prs.js to enable.

const { execFile } = require("child_process");

// What the view shows: any `gh search prs` filters. Examples:
//   ["--review-requested=@me"]          PRs waiting for your review
//   ["--author=@me", "--owner=my-org"]  only one organization
const SEARCH = ["--author=@me", "--state=open"];

/** @param {string[]} args @returns {Promise<string>} */
function gh(args) {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error((stderr || error.message).trim())) : resolve(stdout)
    );
  });
}

/** @param {import("../agent-sessions").AgentSessionsApi} api */
exports.activate = (api) => {
  const vscode = api.vscode;

  const view = api.views.createView({
    title: "My Pull Requests",
    refreshIntervalSeconds: 300,
    // Title-bar buttons next to "My Pull Requests". Icons come from a fixed
    // catalogue (see ViewButtonIcon in .core/agent-sessions.d.ts), each with
    // its own tooltip.
    buttons: [
      { icon: "refresh", run: () => view.refresh() },
      { icon: "github", run: () => vscode.env.openExternal(vscode.Uri.parse("https://github.com/pulls")) },
    ],
    async getChildren() {
      const prs = JSON.parse(
        await gh(["search", "prs", ...SEARCH, "--limit", "100", "--json", "number,title,url,repository,isDraft,updatedAt"])
      );
      view.badge = prs.length ? { value: prs.length, tooltip: `${prs.length} open pull requests` } : undefined;
      view.message = prs.length ? undefined : "No open pull requests.";

      /** @type {Map<string, any[]>} */
      const byRepo = new Map();
      for (const pr of prs) {
        const repo = pr.repository.nameWithOwner;
        byRepo.set(repo, [...(byRepo.get(repo) ?? []), pr]);
      }
      return [...byRepo.entries()].map(([repo, list]) => ({
        id: repo,
        label: repo,
        description: String(list.length),
        icon: "repo",
        url: `https://github.com/${repo}/pulls`,
        children: list.map((pr) => ({
          id: String(pr.number),
          label: pr.title,
          description: `#${pr.number}${pr.isDraft ? " · draft" : ""}`,
          tooltip: `${pr.url}\nupdated ${pr.updatedAt}`,
          icon: pr.isDraft ? "git-pull-request-draft" : "git-pull-request",
          url: pr.url,
          actions: [
            { label: "Open in browser", run: () => vscode.env.openExternal(vscode.Uri.parse(pr.url)) },
            { label: "Copy URL", run: () => vscode.env.clipboard.writeText(pr.url) },
            {
              label: "Ask the active agent session to look at it",
              run: async () => {
                const id = api.sessions.getActiveId();
                if (!id) {
                  throw new Error("no active agent session");
                }
                await api.sessions.sendText(id, `Take a look at this pull request: ${pr.url}`);
              },
            },
          ],
        })),
      }));
    },
  });
};

exports.apiVersion = 1;
