import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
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

export function settingsFile(): string {
  return join(settingsDir(), "settings.json");
}

function parseProfile(raw: unknown): Profile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not a profile");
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

function readSettings(): { profiles: unknown[] } | null {
  const file = settingsFile();
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${file} looks damaged. rename or delete it to start fresh.`);
  }
  const profiles = (data as { profiles?: unknown } | null)?.profiles;
  if (!Array.isArray(profiles)) throw new Error(`${file} looks damaged. rename or delete it to start fresh.`);
  return { ...data as object, profiles };
}

function profileEntries(list: unknown[]) {
  return list.map((raw, i) => {
    try {
      return { raw, profile: parseProfile(raw) };
    } catch (e) {
      return { raw, reason: `entry ${i + 1}: ${(e as Error).message}` };
    }
  });
}

export function loadProfiles(): { profiles: Profile[]; skipped: string[] } {
  const profiles: Profile[] = [];
  const skipped: string[] = [];
  for (const entry of profileEntries(readSettings()?.profiles ?? [])) {
    if (entry.profile) profiles.push(entry.profile);
    else skipped.push(entry.reason);
  }
  return { profiles, skipped };
}

// write to a temp file and rename it over the old one, so a failed save can't wreck it
function writeSettings(settings: { profiles: unknown[] }) {
  mkdirSync(settingsDir(), { recursive: true });
  const file = settingsFile();
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

export function saveProfiles(profiles: Profile[]) {
  const settings = readSettings() ?? { version: 1, profiles: [] };
  let next = 0;
  const list: unknown[] = [];
  for (const entry of profileEntries(settings.profiles)) {
    if (!entry.profile) list.push(entry.raw);
    else if (next < profiles.length) list.push(profiles[next++]);
  }
  writeSettings({ ...settings, profiles: [...list, ...profiles.slice(next)] });
}

export type LastJob = { id: string; values: Record<string, string> };

function lastJobFile() {
  return join(settingsDir(), "last-job.json");
}

export function readLastJob(): LastJob | null {
  try {
    const raw = JSON.parse(readFileSync(lastJobFile(), "utf8"));
    const values = raw?.values;
    if (typeof raw?.id !== "string" || !values || typeof values !== "object" || Array.isArray(values)) return null;
    if (!Object.values(values).every((v) => typeof v === "string")) return null;
    return { id: raw.id, values: Object.assign(Object.create(null), values) };
  } catch {
    return null;
  }
}

export function saveLastJob(id: string, values: Record<string, string>) {
  mkdirSync(settingsDir(), { recursive: true });
  const file = lastJobFile();
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify({ id, values: { ...values } }) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

export function clearLastJob(id: string) {
  if (readLastJob()?.id === id) rmSync(lastJobFile(), { force: true });
}

export function removeSkippedProfiles() {
  const settings = readSettings();
  if (!settings) return;
  const profiles = profileEntries(settings.profiles).filter((entry) => entry.profile).map((entry) => entry.raw);
  if (profiles.length !== settings.profiles.length) writeSettings({ ...settings, profiles });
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
  return Bun.secrets.delete({ service: SERVICE, name: id });
}

export async function purgeSettings(): Promise<number> {
  const dir = settingsDir();
  const ids = new Set<string>();
  try {
    const settings = readSettings();
    if (!settings) console.error(`settings file is missing: ${settingsFile()}`);
    for (const raw of settings?.profiles ?? []) {
      const id = (raw as { id?: unknown } | null)?.id;
      if (typeof id === "string" && id) ids.add(id);
    }
  } catch {
    console.error(`couldn't read settings file: ${settingsFile()}`);
  }

  let removed = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      if (await deletePattern(id)) removed++;
    } catch {
      failed++;
    }
  }
  console.log(`removed ${removed} saved password(s)`);
  if (failed) console.error(`couldn't remove ${failed} saved password(s) from the keychain`);

  try {
    for (const name of readdirSync(dir)) {
      if (["settings.json", "update-check.json", "last-job.json"].includes(name) || /^(?:settings|update-check)\.json\..*\.tmp$/.test(name)) {
        rmSync(join(dir, name), { force: true });
      }
    }
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`couldn't remove ${dir}: ${(e as Error).message}`);
      return 1;
    }
  }
  console.log(`removed keysmith's files from ${dir}`);
  return failed ? 1 : 0;
}

export async function checkKeychain() {
  const entry = { service: "keysmith-doctor", name: crypto.randomUUID() };
  const value = crypto.randomUUID();
  await Bun.secrets.set({ ...entry, value, persist: "local" });
  try {
    if ((await Bun.secrets.get(entry)) !== value) throw new Error("saved value didn't match.");
  } finally {
    await Bun.secrets.delete(entry);
  }
  if ((await Bun.secrets.get(entry)) !== null) throw new Error("deleted entry is still readable.");
}
