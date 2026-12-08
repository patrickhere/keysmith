import { readdirSync, rmSync } from "node:fs";
import { chmod, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { settingsDir } from "./store";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RELEASES_API = "https://api.github.com/repos/patrickhere/keysmith/releases?per_page=20";
const INSTALL_URL = "https://raw.githubusercontent.com/patrickhere/keysmith/main/install";
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Cache = { checkedAt: number; latest: string | null };
type Version = { text: string; core: number[]; pre: string[] };

function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i.exec(text);
  return match?.[0] === text ? { text, core: match.slice(1, 4).map(Number), pre: match[4]?.split(".") ?? [] } : null;
}

export async function readUpdateCache(): Promise<Cache | null> {
  const cache: Cache | null = await readFile(join(settingsDir(), "update-check.json"), "utf8").then(JSON.parse).catch(() => null);
  if (!cache || !Number.isFinite(cache.checkedAt) || !Number.isFinite(new Date(cache.checkedAt).getTime())) return null;
  if (cache.latest !== null && (typeof cache.latest !== "string" || !parseVersion(cache.latest))) return null;
  return cache;
}

function compare(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i]! - b.core[i]!;
  }
  if (!a.pre.length || !b.pre.length) return b.pre.length - a.pre.length;
  for (const [i, part] of a.pre.entries()) {
    const other = b.pre[i];
    if (other === undefined) return 1;
    if (part === other) continue;
    const numeric = /^\d+$/.test(part);
    const otherNumeric = /^\d+$/.test(other);
    if (numeric !== otherNumeric) return numeric ? -1 : 1;
    if (!numeric) return part < other ? -1 : 1;
    if (Number(part) !== Number(other)) return Number(part) - Number(other);
  }
  return a.pre.length - b.pre.length;
}

async function fetchLatest(running: Version, request: Fetch): Promise<Version | null> {
  const response = await request(RELEASES_API, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "keysmith" },
    redirect: "error",
    signal: AbortSignal.timeout(4000),
  });
  if (response.status !== 200) throw new Error(`releases returned ${response.status}`);
  const releases: unknown = await response.json();
  if (!Array.isArray(releases)) throw new Error("unexpected releases response");
  let latest: Version | null = null;
  for (const release of releases) {
    if (release?.draft !== false || typeof release.tag_name !== "string") continue;
    const version = parseVersion(release.tag_name.replace(/^v/, ""));
    if (!version || (version.pre.length && !running.pre.length)) continue;
    if (!latest || compare(version, latest) > 0) latest = version;
  }
  return latest;
}

export async function checkForUpdate(version: string, request: Fetch = fetch, now = Date.now): Promise<string | null> {
  if (version === "dev" || process.env.KEYSMITH_NO_UPDATE_CHECK) return null;
  try {
    const running = parseVersion(version);
    if (!running) return null;
    const dir = settingsDir();
    const file = join(dir, "update-check.json");
    const checkedAt = now();
    const cache = await readUpdateCache();
    let latest = cache?.latest ? parseVersion(cache.latest) : null;
    if (!cache || checkedAt - cache.checkedAt >= DAY) {
      let failed = false;
      latest = await fetchLatest(running, request).catch(() => ((failed = true), latest));
      await mkdir(dir, { recursive: true });
      const temp = `${file}.${crypto.randomUUID()}.tmp`;
      // after a failed fetch, keep what we knew and look again in an hour
      await writeFile(temp, JSON.stringify({ checkedAt: failed ? checkedAt - DAY + HOUR : checkedAt, latest: latest?.text ?? null }) + "\n", { mode: 0o600 });
      await rename(temp, file);
    }
    return latest && (!latest.pre.length || running.pre.length) && compare(latest, running) > 0 ? latest.text : null;
  } catch {
    return null;
  }
}

let found: string | null = null;
let announced = Promise.withResolvers<void>();
export const foundUpdate = () => found;
export const setFoundUpdate = (version: string | null) => {
  found = version;
  if (!version) return;
  announced.resolve();
  announced = Promise.withResolvers<void>();
};
// settles the next time an update is found
export const updateFound = () => announced.promise;

export function installCommand(platform = process.platform): string {
  return platform === "win32" ? `irm ${INSTALL_URL}.ps1 | iex` : `curl -fsSL ${INSTALL_URL}.sh | sh`;
}

export function updateNotice(version: string, platform = process.platform): string {
  return `keysmith ${version} is out. pick "update now" in the menu, or close keysmith and run: ${installCommand(platform)}`;
}

const ASSETS: Record<string, string> = {
  "win32-x64": "keysmith-windows-x64.exe",
  "darwin-arm64": "keysmith-darwin-arm64",
  "darwin-x64": "keysmith-darwin-x64",
  "linux-x64": "keysmith-linux-x64",
};
const RELEASE_URL = "https://github.com/patrickhere/keysmith/releases/download";
const UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\keysmith";

// a problem the user can only fix by hand, already worded for the screen
export class Refused extends Error {}

type Apply = {
  exe?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  request?: Fetch;
  move?: typeof rename;
  run?: (file: string) => Promise<string>;
};
export type Install = (version: string, progress: (percent: number) => void) => Promise<void>;
export type Relaunch = (exe: string, args: string[], version: string) => Promise<number>;

async function download(url: string, file: string, request: Fetch, progress: (percent: number) => void) {
  const response = await request(url, { headers: { "User-Agent": "keysmith" }, signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (response.status !== 200 || !response.body) throw new Error(`download returned ${response.status}`);
  const total = Number(response.headers.get("content-length"));
  const out = await open(file, "w", 0o755);
  let got = 0;
  try {
    for await (const chunk of response.body) {
      await out.write(chunk);
      got += chunk.length;
      if (total > 0) progress(Math.min(100, Math.floor((got * 100) / total)));
    }
  } finally {
    await out.close();
  }
}

async function sha256(file: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk);
  return hash.digest("hex");
}

async function versionOf(file: string): Promise<string> {
  const child = Bun.spawn([file, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: process.env, timeout: 15000 });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`exit ${code}`);
  return out.trim();
}

async function expectedHash(version: string, asset: string, request: Fetch): Promise<string> {
  const response = await request(`${RELEASE_URL}/v${version}/SHA256SUMS`, { headers: { "User-Agent": "keysmith" }, signal: AbortSignal.timeout(15000) });
  if (response.status !== 200) throw new Error(`checksums returned ${response.status}`);
  for (const line of (await response.text()).split(/\r?\n/)) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line.trim());
    if (match?.[2] === asset) return match[1]!.toLowerCase();
  }
  throw new Error(`no checksum listed for ${asset}`);
}

// windows lets a running exe be renamed but not overwritten, so the old one moves aside and is deleted on a later start
async function swap(exe: string, next: string, platform: NodeJS.Platform, move: typeof rename) {
  if (platform !== "win32") return move(next, exe);
  const old = join(dirname(exe), "keysmith.old.exe");
  await rm(old, { force: true });
  await move(exe, old);
  try {
    await move(next, exe);
  } catch (e) {
    await move(old, exe).catch(() => {});
    throw e;
  }
}

async function markInstalled(version: string) {
  const quiet = { stdout: "ignore", stderr: "ignore" } as const;
  if ((await Bun.spawn(["reg", "query", UNINSTALL_KEY], quiet).exited) !== 0) return;
  await Bun.spawn(["reg", "add", UNINSTALL_KEY, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", version, "/f"], quiet).exited;
}

export async function installUpdate(version: string, progress: (percent: number) => void = () => {}, options: Apply = {}): Promise<void> {
  const { exe = process.execPath, platform = process.platform, arch = process.arch, request = fetch, move = rename, run = versionOf } = options;
  if (!parseVersion(version)) throw new Error("invalid update version");
  const asset = ASSETS[`${platform}-${arch}`];
  if (!asset) throw new Refused(`update now isn't available on ${platform} ${arch}. run: ${installCommand(platform)}`);
  if (!/^keysmith(\.exe)?$/i.test(basename(exe))) {
    throw new Refused(`this copy can't replace itself. download ${version} from github or run: ${installCommand(platform)}`);
  }
  const next = `${exe}.${crypto.randomUUID()}.new`;
  try {
    const wanted = await expectedHash(version, asset, request);
    await download(`${RELEASE_URL}/v${version}/${asset}`, next, request, progress);
    if (wanted !== (await sha256(next))) throw new Error("the download doesn't match its checksum");
    await chmod(next, 0o755);
    if ((await run(next).catch(() => "")) !== `keysmith ${version}`) throw new Error("the new version didn't start on this machine");
    await swap(exe, next, platform, move);
  } catch (e) {
    await rm(next, { force: true }).catch(() => {});
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "EBUSY") {
      throw new Error(`couldn't replace keysmith in ${dirname(exe)}. close other keysmith windows and try again`);
    }
    throw e;
  }
  if (platform === "win32") await markInstalled(version).catch(() => {});
}

export function cleanOldExe(exe = process.execPath) {
  const dir = dirname(exe);
  if (!/^keysmith(\.exe)?$/i.test(basename(exe))) return;
  try {
    for (const name of readdirSync(dir)) {
      // the new file is itself a stale-looking .new while installUpdate runs it to check the version
      if (name === "keysmith.old.exe" || /^keysmith.*\.new$/.test(name)) {
        if (join(dir, name) !== exe) rmSync(join(dir, name), { force: true });
      }
    }
  } catch {}
}

export const relaunch: Relaunch = async (exe, args, version) => {
  // ctrl+c belongs to the new keysmith. if it also ended this one, the shell prompt would come back underneath it
  const ignore = () => {};
  process.on("SIGINT", ignore);
  try {
    return await Bun.spawn([exe, ...args], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, KEYSMITH_JUST_UPDATED: version },
    }).exited;
  } finally {
    process.off("SIGINT", ignore);
  }
};
