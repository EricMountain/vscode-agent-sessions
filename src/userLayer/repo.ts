import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { logLine } from "./log";
import { UserDirPaths, isPristine, scaffoldUserDir } from "./userDir";

// "Set Up Config Repo": put the user dir under git, either backed by a new
// private GitHub repo or by cloning an existing one (e.g. on a second
// machine). Nothing here runs without the user picking it from the UI.

function run(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      logLine(`$ ${command} ${args.join(" ")}${stderr ? `\n${stderr.trim()}` : ""}`);
      if (error) {
        reject(new Error(`${command} ${args[0]} failed: ${(stderr || error.message).trim()}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

async function initAndCommit(root: string): Promise<void> {
  await run("git", ["init", "-b", "main"], root);
  await run("git", ["add", "-A"], root);
  await run("git", ["commit", "-m", "Initial Agent Sessions config"], root);
}

export async function setUpConfigRepo(
  extensionPath: string,
  packageJson: { version: string },
  paths: UserDirPaths,
  reload: () => Promise<void>
): Promise<void> {
  const isRepo = fs.existsSync(path.join(paths.root, ".git"));
  if (isRepo) {
    let remote = "";
    try {
      remote = await run("git", ["remote", "get-url", "origin"], paths.root);
    } catch {
      // no origin
    }
    void vscode.window.showInformationMessage(
      `The user config folder is already a git repository${remote ? ` (origin: ${remote})` : " with no origin remote"}. Commit and push from it as usual.`
    );
    return;
  }

  const choice = await vscode.window.showQuickPick(
    [
      {
        label: "$(github) Create a new private GitHub repository",
        detail: "git init, commit, then `gh repo create --private --push` (needs the GitHub CLI, signed in)",
        value: "gh" as const,
      },
      {
        label: "$(repo-clone) Clone an existing repository",
        detail: "Use config you already keep in a repo, e.g. from another machine",
        value: "clone" as const,
      },
      {
        label: "$(git-commit) Local git repository only",
        detail: "git init and commit; add a remote yourself later",
        value: "local" as const,
      },
    ],
    { placeHolder: `Put ${paths.root} under version control` }
  );
  if (!choice) {
    return;
  }

  try {
    if (choice.value === "clone") {
      const url = await vscode.window.showInputBox({
        prompt: "Repository to clone (URL, or owner/name for GitHub)",
        placeHolder: "git@github.com:you/agent-sessions-config.git",
      });
      if (!url) {
        return;
      }
      if (!isPristine(extensionPath, paths)) {
        const backup = `${paths.root}.backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
        const confirm = await vscode.window.showWarningMessage(
          `${paths.root} already holds your own changes. Move it to ${backup} and clone into its place?`,
          { modal: true },
          "Move and Clone"
        );
        if (confirm !== "Move and Clone") {
          return;
        }
        fs.renameSync(paths.root, backup);
      } else {
        fs.rmSync(paths.root, { recursive: true, force: true });
      }
      const parent = path.dirname(paths.root);
      fs.mkdirSync(parent, { recursive: true });
      const isGitHubShorthand = /^[\w.-]+\/[\w.-]+$/.test(url);
      if (isGitHubShorthand) {
        await run("gh", ["repo", "clone", url, paths.root], parent);
      } else {
        await run("git", ["clone", url, paths.root], parent);
      }
      // Fill in anything the repo doesn't track (AGENTS.md, .core/, templates).
      scaffoldUserDir(extensionPath, packageJson, paths);
      await reload();
      void vscode.window.showInformationMessage(`Cloned ${url} into ${paths.root}.`);
      return;
    }

    await initAndCommit(paths.root);
    if (choice.value === "local") {
      void vscode.window.showInformationMessage(`Initialized a git repository in ${paths.root}.`);
      return;
    }
    const name = await vscode.window.showInputBox({
      prompt: "Name for the new private GitHub repository",
      value: "agent-sessions-config",
    });
    if (!name) {
      void vscode.window.showInformationMessage(`Initialized a local git repository in ${paths.root}; no GitHub repo created.`);
      return;
    }
    const output = await run("gh", ["repo", "create", name, "--private", "--source", paths.root, "--push"], paths.root);
    void vscode.window.showInformationMessage(`Created and pushed ${output.split("\n").pop() || name}.`);
  } catch (error) {
    void vscode.window.showErrorMessage(`Agent Sessions: ${(error as Error).message}`);
  }
}
