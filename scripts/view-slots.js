#!/usr/bin/env node
// Generates the package.json entries for the custom view slots
// (agentSessions.slotN) and their title-bar buttons, plus the ViewButtonIcon
// type in the API typings, from src/userLayer/viewSlots.json.
//
// VS Code reads views, commands and menus only from package.json, and a
// title-bar button's icon/tooltip come from its (static) command, which
// isn't told which view it was clicked in. So every (slot, icon) pair gets
// its own command, shown only while a user module has claimed that icon on
// that slot (context key agentSessions.slotN.button.<icon>).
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
const BUTTON_COMMAND = /^agentSessions\.slot\d+\.button\./;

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
    ...buttons.map((b) => ({ command: b.command, title: b.title, icon: `$(${b.icon})`, category: "Agent Sessions" })),
  ];
  c.menus["view/title"] = [
    ...c.menus["view/title"].filter((m) => !BUTTON_COMMAND.test(m.command)),
    ...buttons.map((b) => ({ command: b.command, when: `view == ${b.view} && ${b.command}`, group: `navigation@${b.index}` })),
  ];
  c.menus.commandPalette = [
    ...c.menus.commandPalette.filter((m) => !BUTTON_COMMAND.test(m.command)),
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
