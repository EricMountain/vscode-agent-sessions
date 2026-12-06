import { HerdrBackend } from "../herdr/herdrBackend";
import { getSetting } from "../settings";
import { TmuxServer } from "../tmux/tmuxServer";
import { SessionBackend } from "./types";

/** Settings that pick or locate the backend: read once per activation, so changing one needs a window reload. */
export const BACKEND_SETTING_KEYS = ["backend", "tmuxPath", "herdrPath", "herdrSession"];

export function createBackend(storageDir: string): SessionBackend {
  if (getSetting<string>("backend", "tmux") === "herdr") {
    return new HerdrBackend(getSetting<string>("herdrPath", "hc"), getSetting<string>("herdrSession", "agent-sessions"));
  }
  return new TmuxServer(getSetting<string>("tmuxPath", "tmux"), storageDir, getSetting<string>("tmuxConfig", ""));
}

/** For the "not found" message: which setting points at the binary. */
export function backendPathSetting(backend: SessionBackend): { key: string; value: string } {
  return backend.kind === "herdr"
    ? { key: "herdrPath", value: getSetting<string>("herdrPath", "hc") }
    : { key: "tmuxPath", value: getSetting<string>("tmuxPath", "tmux") };
}
