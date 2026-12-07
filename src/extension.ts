import * as vscode from "vscode";
import { registerCommands } from "./commands";
import { SessionStore } from "./sessionStore";
import { SessionTreeProvider } from "./sessionTree";
import { getSetting, onDidChangeSetting, registerSettingsListener } from "./settings";
import { BACKEND_SETTING_KEYS, backendPathSetting, createBackend } from "./backend/createBackend";
import { sessionName } from "./backend/types";
import { TerminalPanel, VIEW_TYPE } from "./terminalPanel";
import { TmuxServer } from "./tmux/tmuxServer";
import { registerUserLayerCommands } from "./userLayer/commands";
import { onDidChangeHooks } from "./userLayer/hooks";
import { UserLayer } from "./userLayer/loader";
import { initLog, logLine } from "./userLayer/log";
import { registerNodeCommands } from "./userLayer/nodes";
import { SessionsButtons, ViewSlots } from "./userLayer/views";
import { pathsFor, resolveUserDir, scaffoldUserDir } from "./userLayer/userDir";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // The user layer (config.json + extensions/ in a user-owned folder outside
  // the install dir) is set up first so config.json applies before anything
  // reads a setting. See src/userLayer/ and resources/user-layer/AGENTS.md.
  const output = vscode.window.createOutputChannel("Agent Sessions");
  context.subscriptions.push(output, registerSettingsListener());
  const userPaths = pathsFor(resolveUserDir());
  let userDirReady = true;
  try {
    scaffoldUserDir(context.extensionPath, context.extension.packageJSON, userPaths);
  } catch (error) {
    userDirReady = false;
    void vscode.window.showErrorMessage(
      `Agent Sessions: could not set up the user config folder ${userPaths.root}: ${(error as Error).message}`
    );
  }
  initLog(output, userPaths.state);
  logLine(`Agent Sessions ${context.extension.packageJSON.version} activating; user dir ${userPaths.root}`);
  const userLayer = new UserLayer(context, userPaths);
  context.subscriptions.push(userLayer);
  if (userDirReady) {
    userLayer.loadConfigSync();
  }

  // Where sessions live: a private tmux server, or a herdr-core core.
  const backend = createBackend(context.globalStorageUri.fsPath);
  context.subscriptions.push(backend);
  logLine(`Session backend: ${backend.label}`);

  const available = await backend.isAvailable();
  await vscode.commands.executeCommand("setContext", "agentSessions.backend", backend.kind);
  await vscode.commands.executeCommand("setContext", "agentSessions.backendAvailable", available);
  if (!available) {
    const binary = backendPathSetting(backend);
    void vscode.window.showErrorMessage(
      `Agent Sessions: ${backend.label} was not found at "${binary.value}" (setting agentSessions.${binary.key}). Sessions cannot be created or restored until it is installed and reachable.`
    );
  }

  const store = new SessionStore(backend, context);
  store.sessionEnv = { AGENT_SESSIONS_USER_DIR: userPaths.root };
  context.subscriptions.push(store);

  const treeProvider = new SessionTreeProvider(store, available);
  const treeView = vscode.window.createTreeView("agentSessions.list", {
    treeDataProvider: treeProvider,
  });
  context.subscriptions.push(treeView);

  const terminalPanel = new TerminalPanel(context, backend, store);
  context.subscriptions.push(terminalPanel);
  context.subscriptions.push(
    terminalPanel.onDidBecomeActive(() => {
      if (!treeView.visible) {
        void vscode.commands.executeCommand("workbench.view.extension.agentSessionsView", { preserveFocus: true });
      }
    })
  );

  // If a panel from this extension was still open when the extension host
  // restarted (crash, "Restart Extension Host", etc.), VS Code hands it back
  // here instead of leaving it orphaned while a fresh activation spins up a
  // second tab. `storeReady` lets us wait for the session list to finish
  // loading before deciding which session (if any) that panel should show.
  let markStoreReady: () => void;
  const storeReady = new Promise<void>((resolve) => {
    markStoreReady = resolve;
  });
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      deserializeWebviewPanel: async (panel) => {
        terminalPanel.adoptPanel(panel);
        await storeReady;
        const activeId = store.getActiveId();
        if (activeId && store.getSession(activeId)) {
          terminalPanel.show(activeId);
        } else {
          panel.dispose();
        }
      },
    })
  );

  // The tree's own "active" marker (SessionTreeItem's description) updates
  // whenever the model changes, but VS Code's selection highlight does not
  // follow it automatically (e.g. right after creating a session). Keep the
  // visible selection in sync with the active session.
  context.subscriptions.push(
    store.onDidChangeActive(({ id, reveal }) => {
      if (!id) {
        return;
      }
      // treeView.reveal() force-SHOWS the Agent Sessions sidebar if it's
      // currently hidden (documented behaviour) - and that visibility change
      // then fires onDidChangeVisibility below, which reveals the terminal
      // panel into the editor area. On a background active-change (a session
      // exiting and auto-promoting the next one, reveal:false) that chain
      // steals whatever editor tab the user is on, defeating the reveal:false
      // we passed to terminalPanel.show(). Only sync the tree selection when
      // the view is already visible, or when this is a user-driven reveal.
      // The active "•" marker still updates regardless via the tree's own
      // onDidChangeActive -> onDidChangeTreeData refresh.
      if (!reveal && !treeView.visible) {
        return;
      }
      const item = treeProvider.findSessionItem(id);
      if (item) {
        void treeView.reveal(item, { select: true, focus: false }).then(undefined, () => undefined);
      }
    })
  );

  // The webview loses DOM focus whenever the OS window itself loses focus,
  // and VS Code does not restore it on refocus. Remember whether the
  // terminal panel was the active one so we can re-reveal it with focus.
  let terminalWasActiveOnBlur = false;
  // onDidChangeWindowState also fires when WindowState.active flips - VS Code
  // marks a window "inactive" after ~a minute of no user interaction and
  // active again on the next click, both with focused:true. Reacting to those
  // would restore focus to the terminal panel while the user is sitting on
  // (or just clicked) an unrelated editor tab, so only act on real focus
  // transitions.
  let windowFocused = vscode.window.state.focused;
  context.subscriptions.push(
    treeView.onDidChangeVisibility((event) => {
      if (event.visible) {
        void store.poller.poll();
        const activeId = store.getActiveId();
        if (activeId && store.getSession(activeId)) {
          terminalPanel.show(activeId);
        }
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused === windowFocused) {
        return;
      }
      windowFocused = state.focused;
      if (state.focused) {
        void store.poller.poll();
        if (terminalWasActiveOnBlur) {
          // One-shot: the panel may well not be the active tab by the time
          // the window next loses focus, and a stale flag here is exactly
          // what makes the panel steal focus back later.
          terminalWasActiveOnBlur = false;
          terminalPanel.restoreFocus();
        }
      } else {
        terminalWasActiveOnBlur = terminalPanel.isActive();
      }
    })
  );

  registerCommands(context, store, terminalPanel);

  // Side-bar sections user modules can claim (api.views.createView). While
  // any is shown, the session list needs a header of its own.
  const viewSlots = new ViewSlots();
  // The Sessions list's own add/refresh/gear buttons, which modules can take over.
  const sessionsButtons = new SessionsButtons();
  context.subscriptions.push(
    viewSlots,
    sessionsButtons,
    registerNodeCommands(),
    viewSlots.onDidChangeClaims((count) => {
      treeView.title = count > 0 ? "Sessions" : undefined;
    })
  );

  userLayer.attach({
    views: viewSlots,
    sessionsButtons,
    store,
    selectSession: (id) => {
      store.setActive(id);
      terminalPanel.show(id);
    },
    createSession: (agentId, options) => store.createSession(agentId, options),
    sendText: (id, text, enter) => backend.sendText(sessionName(id), text, enter),
    capture: (id, scrollback) => backend.capture(sessionName(id), scrollback),
  });
  registerUserLayerCommands(context, userLayer, store);

  context.subscriptions.push(
    onDidChangeSetting((affects) => {
      if (affects("pollIntervalMs") && available) {
        store.poller.start(getSetting<number>("pollIntervalMs", 1500));
      }
      if (affects("tmuxConfig") && backend instanceof TmuxServer) {
        backend.writeConfig(getSetting<string>("tmuxConfig", ""));
      }
      if (BACKEND_SETTING_KEYS.some(affects)) {
        void vscode.window
          .showInformationMessage(
            "Agent Sessions: the session backend settings changed. Reload the window to use them. Sessions already running stay where they are.",
            "Reload Window"
          )
          .then((choice) => {
            if (choice) {
              void vscode.commands.executeCommand("workbench.action.reloadWindow");
            }
          });
      }
      if (affects("agents") || affects("defaultAgentId") || affects("followTerminalTitle")) {
        treeProvider.refresh();
        void store.poller.poll();
      }
    }),
    // User extensions added/removed a displayName or decoration hook, or a
    // runtime agent: recompute labels and redraw the list.
    onDidChangeHooks(() => {
      treeProvider.refresh();
      if (available) {
        void store.poller.poll();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("agentSessions.userDir")) {
        void vscode.window
          .showInformationMessage("Agent Sessions: the user config folder changed. Reload the window to use it.", "Reload Window")
          .then((choice) => {
            if (choice) {
              void vscode.commands.executeCommand("workbench.action.reloadWindow");
            }
          });
      }
    })
  );

  if (available) {
    await store.start();
  }
  markStoreReady!();
  if (userDirReady) {
    // Not awaited: a slow user module mustn't hold up activation.
    void userLayer.reloadExtensions("activation");
    userLayer.startWatching();
  }
  // We activate on startup (so user extensions run even while the view is
  // hidden), so only reattach here if the view is actually showing; otherwise
  // onDidChangeVisibility reattaches when the user opens it.
  if (available && treeView.visible) {
    const activeId = store.getActiveId();
    if (activeId && store.getSession(activeId)) {
      terminalPanel.show(activeId);
    }
  }
}

export function deactivate(): void {
  // Intentionally no-op: the backend's server (tmux, or the herdr-core core)
  // and every agent session it hosts
  // must keep running after the extension host (and even VS Code) exits.
}
