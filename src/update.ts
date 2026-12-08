import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { settingsDir } from "./store";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RELEASES_API = "https://api.github.com/repos/patrickhere/keysmith/releases?per_page=20";
const INSTALL_URL = "https://keysmith.hartforge.dev/install";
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
  return platform === "win32" ? `irm ${INSTALL_URL} | iex` : `curl -fsSL ${INSTALL_URL} | sh`;
}

export function updateNotice(version: string, platform = process.platform): string {
  return `keysmith ${version} is out. pick "update now" in the menu, or close keysmith and run: ${installCommand(platform)}`;
}

const FAILED = "update failed. your old keysmith is still installed.";

// the installer puts the new binary in KEYSMITH_INSTALL_DIR, so aim it at the running one
function installDir(exe: string, platform: string): string | null {
  const { basename, dirname } = platform === "win32" ? win32 : posix;
  return /^keysmith(\.exe)?$/i.test(basename(exe)) ? dirname(exe) : null;
}

const psLiteral = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, (c) => c + c)}'`;

export function updateArgv(version: string, platform = process.platform, exe = process.execPath): string[] {
  if (!parseVersion(version)) throw new Error("invalid update version");
  if (platform !== "win32") {
    const script = `${installCommand(platform)}; [ "$("$KEYSMITH_EXE" --version 2>/dev/null)" = "keysmith \${KEYSMITH_VERSION#v}" ] && exec "$KEYSMITH_EXE"; echo '${FAILED}'; exit 1`;
    return ["sh", "-c", script];
  }
  const script = windowsUpdateScript(version, exe);
  // cmd.exe reparses the command line, so the script travels encoded rather than quoted
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return ["cmd.exe", "/c", "start", "keysmith update", "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded];
}

export function windowsUpdateScript(version: string, exe = process.execPath): string {
  if (/[\r\n\0]/.test(exe)) throw new Error("invalid executable path");
  const dir = installDir(exe, "win32");
  return [
    `$env:KEYSMITH_VERSION='v${version}'`,
    ...(dir ? [`$env:KEYSMITH_INSTALL_DIR=${psLiteral(dir)}`] : []),
    "$dir = if ($env:KEYSMITH_INSTALL_DIR) { $env:KEYSMITH_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'keysmith' }",
    "$exe = Join-Path $dir 'keysmith.exe'",
    "Start-Sleep -Seconds 2",
    `try { powershell.exe -NoProfile -ExecutionPolicy Bypass -Command '${installCommand("win32")}' } catch {}`,
    "$got = try { (& $exe --version | Out-String).Trim() } catch { '' }",
    `if ($got -eq 'keysmith ${version}') { & $exe } else { Write-Host '${FAILED}'; Read-Host 'press enter to close' }`,
  ].join("; ");
}

// a hand-downloaded binary isn't replaced in place, the installer uses its default folder
function installedExe(exe: string, platform: string): string {
  if (installDir(exe, platform)) return exe;
  return join(process.env.KEYSMITH_INSTALL_DIR || join(homedir(), ".local", "bin"), "keysmith");
}

export type Launch = (version: string) => Promise<number>;

// without detached, windows kills the updater as soon as keysmith exits
export function startDetached(argv: string[]) {
  Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true }).unref();
}

export const launchUpdate: Launch = async (version) => {
  const exe = process.execPath;
  const dir = installDir(exe, process.platform);
  const argv = updateArgv(version, process.platform, exe);
  if (process.platform === "win32") {
    startDetached(argv);
    return 0;
  }
  return Bun.spawn(argv, {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, KEYSMITH_VERSION: `v${version}`, KEYSMITH_EXE: installedExe(exe, process.platform), ...(dir && { KEYSMITH_INSTALL_DIR: dir }) },
  }).exited;
};
