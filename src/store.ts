import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkPresses, checkUsername, PRESS_MODES, type PressMode } from "./text";

export type Profile = {
  id: string;
  name: string;
  username: string;
  short: PressMode;
  long: PressMode;
  enter: boolean;
};

const SERVICE = "keysmith";

export function settingsDir(): string {
  if (process.env.KEYSMITH_HOME) return process.env.KEYSMITH_HOME;
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "keysmith");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "keysmith");
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "keysmith");
}

function settingsFile(): string {
  return join(settingsDir(), "settings.json");
}

function parseProfile(raw: unknown): Profile {
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== "string" || !p.id) throw new Error("profile without an id");
  if (typeof p.name !== "string" || !p.name) throw new Error("profile without a name");
  if (typeof p.username !== "string" || checkUsername(p.username)) throw new Error(`bad username in ${p.name}`);
  if (!PRESS_MODES.includes(p.short as PressMode) || !PRESS_MODES.includes(p.long as PressMode)) {
    throw new Error(`bad press setting in ${p.name}`);
  }
  if (typeof p.enter !== "boolean") throw new Error(`bad enter setting in ${p.name}`);
  const profile: Profile = {
    id: p.id,
    name: p.name,
    username: p.username,
    short: p.short as PressMode,
    long: p.long as PressMode,
    enter: p.enter,
  };
  const shape = checkPresses(profile.short, profile.long, profile.username);
  if (shape) throw new Error(`${profile.name}: ${shape}`);
  return profile;
}

export function loadProfiles(): Profile[] {
  const file = settingsFile();
  if (!existsSync(file)) return [];
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} looks damaged. rename or delete it to start fresh.`);
  }
  const list = (data as { profiles?: unknown }).profiles;
  if (!Array.isArray(list)) throw new Error(`${file} looks damaged. rename or delete it to start fresh.`);
  return list.map(parseProfile);
}

// write to a temp file and rename it over the old one, so a failed save can't wreck it
export function saveProfiles(profiles: Profile[]) {
  mkdirSync(settingsDir(), { recursive: true });
  const file = settingsFile();
  const temp = `${file}.tmp`;
  writeFileSync(temp, JSON.stringify({ version: 1, profiles }, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

export async function savePattern(id: string, pattern: string) {
  await Bun.secrets.set({ service: SERVICE, name: id, value: pattern, persist: "local" });
  const check = await Bun.secrets.get({ service: SERVICE, name: id });
  if (check !== pattern) throw new Error("the keychain didn't store the password correctly.");
}

export async function readPattern(id: string): Promise<string> {
  const value = await Bun.secrets.get({ service: SERVICE, name: id });
  if (value === null) throw new Error("this profile's password isn't in the keychain on this machine. edit the profile and set it again.");
  return value;
}

export async function deletePattern(id: string) {
  await Bun.secrets.delete({ service: SERVICE, name: id });
}
