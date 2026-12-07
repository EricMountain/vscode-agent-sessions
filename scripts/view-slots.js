#!/usr/bin/env node
// Generates the package.json entries for the custom view slots
// (agentSessions.slotN), their title-bar buttons, and the claimable title-bar
// buttons of the Sessions list, plus the ViewButtonIcon / SessionsButtonIcon
// types in the API typings, from src/userLayer/viewSlots.json.
//
// VS Code reads views, commands and menus only from package.json, and a
// title-bar button's icon/tooltip come from its (static) command, which
// isn't told which view it was clicked in. So every (slot, icon) pair gets
// its own command, shown only while a user module has claimed that icon on
// that slot (context key agentSessions.slotN.button.<icon>).
//
// Sessions list buttons have two commands per position: the core default
// (with its specific tooltip, e.g. "New Agent Session") and a generic
// agentSessions.list.button.<icon> used when a module overrides it. Context
// key agentSessions.list.button.<icon> is "custom", "hidden" or unset.
//
//   node scripts/view-slots.js          rewrite package.json + typings
//   node scripts/view-slots.js --check  exit 1 if they're out of date
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(root, "src/userLayer/viewSlots.json"), "utf8"));
const pkgPath = path.join(root, "package.json");
const dtsPath = path.join(root, "resources/user-layer/agent-sessions.d.ts");
const check = process.argv.includes("--check");

const SLOT_VIEW = /^agentSessions\.slot\d+$/;
const BUTTON_COMMAND = /^agentSessions\.(slot\d+|list)\.button\./;
const SESSIONS_VIEW = "agentSessions.list";
const sessionsButtons = config.sessionsButtons.map((b, index) => ({
  ...b,
  group: `navigation@${index + 1}`,
  command: `${SESSIONS_VIEW}.button.${b.icon}`,
  key: `${SESSIONS_VIEW}.button.${b.icon}`,
}));
const defaultCommands = new Set(sessionsButtons.map((b) => b.defaultCommand).filter(Boolean));
// The default entries for Sessions buttons are generated too; anything else
// in the Sessions title bar's navigation group is hand-written.
const isGeneratedTitleEntry = (m) =>
  BUTTON_COMMAND.test(m.command) ||
  (defaultCommands.has(m.command) && m.when.startsWith(`view == ${SESSIONS_VIEW}`) && m.group.startsWith("navigation"));

const slots = Array.from({ length: config.slotCount }, (_, i) => `agentSessions.slot${i + 1}`);
const buttons = slots.flatMap((view) =>
  config.buttonIcons.map(({ icon, title }, index) => ({ view, icon, title, index, command: `${view}.button.${icon}` }))
);

function generatePackage(pkg) {
  const c = pkg.contributes;
  const views = c.views.agentSessionsView;
  c.views.agentSessionsView = [
    ...views.filter((v) => !SLOT_VIEW.test(v.id)),
    ...slots.map((id, i) => ({ id, name: `Custom View ${i + 1}`, when: `${id}.active` })),
  ];
  c.commands = [
    ...c.commands.filter((cmd) => !BUTTON_COMMAND.test(cmd.command)),
    ...sessionsButtons.map((b) => ({ command: b.command, title: b.title, icon: `$(${b.icon})`, category: "Agent Sessions" })),
    ...buttons.map((b) => ({ command: b.command, title: b.title, icon: `$(${b.icon})`, category: "Agent Sessions" })),
  ];
  c.menus["view/title"] = [
    ...sessionsButtons.flatMap((b) => [
      ...(b.defaultCommand
        ? [
            {
              command: b.defaultCommand,
              when: [`view == ${SESSIONS_VIEW}`, b.defaultWhen, `${b.key} != custom`, `${b.key} != hidden`].filter(Boolean).join(" && "),
              group: b.group,
            },
          ]
        : []),
      { command: b.command, when: `view == ${SESSIONS_VIEW} && ${b.key} == custom`, group: b.group },
    ]),
    ...c.menus["view/title"].filter((m) => !isGeneratedTitleEntry(m)),
    ...buttons.map((b) => ({ command: b.command, when: `view == ${b.view} && ${b.command}`, group: `navigation@${b.index}` })),
  ];
  c.menus.commandPalette = [
    ...c.menus.commandPalette.filter((m) => !BUTTON_COMMAND.test(m.command)),
    ...sessionsButtons.map((b) => ({ command: b.command, when: "false" })),
    ...buttons.map((b) => ({ command: b.command, when: "false" })),
  ];
  return pkg;
}

function generateDts(text) {
  const begin = "// BEGIN GENERATED ViewButtonIcon (scripts/view-slots.js)";
  const end = "// END GENERATED ViewButtonIcon";
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start < 0 || stop < start) {
    throw new Error(`markers not found in ${dtsPath}`);
  }
  const body = [
    begin,
    "/**",
    " * Icons a view title-bar button can use, each with the fixed tooltip VS Code shows for it:",
    ...config.buttonIcons.map(({ icon, title }) => ` * - "${icon}": ${title}`),
    " */",
    "export type ViewButtonIcon =",
    ...config.buttonIcons.map(({ icon }, i) => `  | "${icon}"${i === config.buttonIcons.length - 1 ? ";" : ""}`),
    `/** Most buttons one custom view can show. */`,
    `export type MaxButtonsPerView = ${config.maxButtonsPerView};`,
    "/**",
    " * Title-bar buttons of the Sessions list a module can take over, with the",
    " * tooltip shown while overridden and what they do by default:",
    ...config.sessionsButtons.map(({ icon, title, defaultDescription }) => ` * - "${icon}": ${title}. Default: ${defaultDescription}.`),
    " */",
    "export type SessionsButtonIcon =",
    ...config.sessionsButtons.map(({ icon }, i) => `  | "${icon}"${i === config.sessionsButtons.length - 1 ? ";" : ""}`),
    "",
  ].join("\n");
  return text.slice(0, start) + body + text.slice(stop);
}

const pkgText = fs.readFileSync(pkgPath, "utf8");
const nextPkg = JSON.stringify(generatePackage(JSON.parse(pkgText)), null, 2) + "\n";
const dtsText = fs.readFileSync(dtsPath, "utf8");
const nextDts = generateDts(dtsText);

if (check) {
  const stale = [nextPkg !== pkgText && "package.json", nextDts !== dtsText && "agent-sessions.d.ts"].filter(Boolean);
  if (stale.length) {
    console.error(`Out of date with src/userLayer/viewSlots.json: ${stale.join(", ")}. Run: npm run generate:view-slots`);
    process.exit(1);
  }
} else {
  fs.writeFileSync(pkgPath, nextPkg);
  fs.writeFileSync(dtsPath, nextDts);
  console.log(`view slots: ${slots.length} views, ${buttons.length} button commands`);
}
