import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deletePattern, loadProfiles, readPattern, savePattern, saveProfiles, type Profile } from "./store";
import { checkFit, checkPattern, checkPresses, checkUsername, PACINGS, PRESS_MODES, type Pacing, type PressMode } from "./text";

export type SharedProfile = Omit<Profile, "id"> & { pattern: string };

const FORMAT = "keysmith-export";
const AAD = Buffer.from("keysmith-export-v1");
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export const MIN_PASSPHRASE = 12;
export const WRONG_PASSPHRASE = "wrong passphrase, or the file was changed.";
const MAX_FILE_BYTES = 1024 * 1024;

function deriveKey(passphrase: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, 32, { ...params, maxmem: SCRYPT.maxmem }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function encryptExport(profiles: SharedProfile[], passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(passphrase, salt, SCRYPT);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const plain = Buffer.from(JSON.stringify({ profiles }));
  const data = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  plain.fill(0);
  return JSON.stringify(
    {
      format: FORMAT,
      version: 1,
      kdf: { name: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64") },
      cipher: { name: "aes-256-gcm", iv: iv.toString("base64") },
      data: data.toString("base64"),
    },
    null,
    2,
  ) + "\n";
}

function checkShared(raw: unknown): SharedProfile {
  const p = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  if (typeof p.name !== "string" || !p.name) throw new Error("no name.");
  if (typeof p.username !== "string" || checkUsername(p.username)) throw new Error("bad username.");
  if (!PRESS_MODES.includes(p.short as PressMode) || !PRESS_MODES.includes(p.long as PressMode)) {
    throw new Error("bad press setting.");
  }
  if (typeof p.enter !== "boolean") throw new Error("bad enter setting.");
  const pacing = p.pacing === undefined ? 0 : p.pacing;
  if (!PACINGS.includes(pacing as Pacing)) throw new Error("bad typing speed.");
  if (typeof p.pattern !== "string") throw new Error("no password.");
  const problem = checkPattern(p.pattern) ?? checkPresses(p.short as PressMode, p.long as PressMode, p.username) ?? checkFit(p.pattern, p.short as PressMode, p.long as PressMode, p.username);
  if (problem) throw new Error(problem);
  return {
    name: p.name,
    username: p.username,
    short: p.short as PressMode,
    long: p.long as PressMode,
    enter: p.enter,
    pacing: pacing as Pacing,
    pattern: p.pattern,
  };
}

function strictBase64(value: unknown, bytes?: number): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error("the export file is damaged.");
  }
  const buf = Buffer.from(value, "base64");
  if (bytes !== undefined && buf.length !== bytes) throw new Error("the export file is damaged.");
  return buf;
}

function parseExport(text: string): any {
  let file: any;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error("that isn't a keysmith export file.");
  }
  if (file?.format !== FORMAT || file.version !== 1) throw new Error("that isn't a keysmith export file, or it's from a newer version.");
  return file;
}

export async function decryptExport(text: string, passphrase: string, skipped: string[] = []): Promise<SharedProfile[]> {
  const file = parseExport(text);
  const kdf = file.kdf ?? {};
  if (kdf.name !== "scrypt" || kdf.N !== SCRYPT.N || kdf.r !== SCRYPT.r || kdf.p !== SCRYPT.p || file.cipher?.name !== "aes-256-gcm") {
    throw new Error("this export uses settings keysmith doesn't accept.");
  }
  const salt = strictBase64(kdf.salt, 16);
  const iv = strictBase64(file.cipher.iv, 12);
  const blob = strictBase64(file.data);
  if (blob.length <= 16) throw new Error("the export file is damaged.");

  const key = await deriveKey(passphrase, salt, SCRYPT);
  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(AAD);
  decipher.setAuthTag(blob.subarray(blob.length - 16));
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]);
  } catch {
    throw new Error(WRONG_PASSPHRASE);
  }
  let parsed: any;
  try {
    parsed = JSON.parse(plain.toString("utf8"));
  } catch {
    throw new Error("the export file is damaged.");
  } finally {
    plain.fill(0);
  }
  if (!Array.isArray(parsed?.profiles)) throw new Error("the export has no profiles in it.");
  const profiles: SharedProfile[] = [];
  const names = new Set<string>();
  for (const [index, raw] of parsed.profiles.entries()) {
    let profile: SharedProfile;
    try {
      profile = checkShared(raw);
    } catch (e) {
      const name = (raw as { name?: unknown })?.name;
      skipped.push(`${typeof name === "string" && name ? name : `profile ${index + 1}`}: ${(e as Error).message}`);
      continue;
    }
    if (names.has(profile.name)) throw new Error(`the export has two profiles named ${profile.name}.`);
    names.add(profile.name);
    profiles.push(profile);
  }
  return profiles;
}

export async function exportProfiles(profiles: Profile[], passphrase: string, path: string) {
  const shared: SharedProfile[] = [];
  for (const p of profiles) {
    const { id: _, ...rest } = p;
    shared.push({ ...rest, pattern: await readPattern(p.id) });
  }
  const data = await encryptExport(shared, passphrase);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { mode: 0o600 });
}

function readExportText(path: string): string {
  try {
    if (statSync(path).size > MAX_FILE_BYTES) throw new Error("too big");
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`couldn't open ${path}, or it's too big to be a keysmith export.`);
  }
}

export function checkExport(path: string) {
  parseExport(readExportText(path));
}

export async function readExport(path: string, passphrase: string, skipped: string[] = []): Promise<SharedProfile[]> {
  return decryptExport(readExportText(path), passphrase, skipped);
}

// every password is saved under a fresh id first, and the settings file only points at them
// once all of them are in. a failure part way leaves the existing profiles untouched.
export async function importProfiles(incoming: SharedProfile[], replace: boolean): Promise<{ added: string[]; replaced: string[]; skipped: string[] }> {
  const { profiles } = loadProfiles();
  const result = { added: [] as string[], replaced: [] as string[], skipped: [] as string[] };
  const staged: string[] = [];
  const superseded: string[] = [];
  try {
    for (const s of incoming) {
      const { pattern, ...rest } = s;
      const existing = profiles.find((p) => p.name === s.name);
      if (existing && !replace) {
        result.skipped.push(s.name);
        continue;
      }
      const profile: Profile = { id: crypto.randomUUID(), ...rest };
      await savePattern(profile.id, pattern);
      staged.push(profile.id);
      if (existing) {
        profiles[profiles.indexOf(existing)] = profile;
        superseded.push(existing.id);
        result.replaced.push(s.name);
      } else {
        profiles.push(profile);
        result.added.push(s.name);
      }
    }
    saveProfiles(profiles);
  } catch (e) {
    for (const id of staged) await deletePattern(id).catch(() => {});
    throw e;
  }
  for (const id of superseded) await deletePattern(id).catch(() => {});
  return result;
}
