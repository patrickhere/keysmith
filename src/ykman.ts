import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type RunResult = { code: number; out: string; err: string };

export type Keys = { serials: string[]; total: number };

export type SlotState = "programmed" | "empty" | "unknown";

let ykmanPath: string | null = null;

export function findYkman(): string | null {
  if (process.env.KEYSMITH_YKMAN) return process.env.KEYSMITH_YKMAN;
  const onPath = Bun.which("ykman");
  if (onPath) return onPath;
  const candidates: string[] = [];
  if (process.platform === "win32") {
    for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
      if (!root) continue;
      candidates.push(join(root, "Yubico", "YubiKey Manager CLI", "ykman.exe"));
      candidates.push(join(root, "Yubico", "YubiKey Manager", "ykman.exe"));
    }
  } else if (process.platform === "darwin") {
    candidates.push("/opt/homebrew/bin/ykman", "/usr/local/bin/ykman");
  } else {
    candidates.push(join(homedir(), ".local", "bin", "ykman"), "/usr/local/bin/ykman", "/usr/bin/ykman");
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

export function useYkman(path: string) {
  ykmanPath = path;
}

export function ykman(): string {
  if (!ykmanPath) throw new Error("ykman hasn't been located yet");
  return ykmanPath;
}

// secrets go in on stdin so they never show up in the process list
export async function run(args: string[], stdin?: string, secrets: string[] = []): Promise<RunResult> {
  const proc = Bun.spawn([ykman(), ...args], {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    windowsHide: true,
    timeout: 60_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  let o = out;
  let e = err;
  for (const s of secrets) {
    if (!s) continue;
    o = o.split(s).join("****");
    e = e.split(s).join("****");
  }
  if (proc.signalCode) return { code: 1, out: "", err: "ykman didn't answer within a minute. unplug the key, plug it back in and try again." };
  return { code, out: o.trim(), err: e.trim() };
}

export function errorOf(r: RunResult): string {
  const msg = r.err || r.out;
  if (!msg) return `ykman exited with code ${r.code}`;
  const lines = msg.split(/\r?\n/).filter((l) => l.trim());
  return lines[lines.length - 1]!.trim();
}

export async function version(): Promise<string> {
  const r = await run(["--version"]);
  return r.code === 0 ? r.out : "unknown";
}

// lines look like: YubiKey 5 NFC (5.4.3) [OTP+FIDO+CCID] Serial: 12345678
export async function listKeys(): Promise<Keys> {
  const r = await run(["list"]);
  if (r.code !== 0) throw new Error(`couldn't list keys: ${errorOf(r)}`);
  const lines = r.out.split(/\r?\n/).filter((l) => l.trim());
  const serials: string[] = [];
  for (const line of lines) {
    const m = line.match(/Serial:\s*([0-9]+)\s*$/);
    if (m) serials.push(m[1]!);
  }
  return { serials, total: lines.length };
}

export async function slotStatus(serial: string): Promise<[SlotState, SlotState]> {
  const status: [SlotState, SlotState] = ["unknown", "unknown"];
  const r = await run(["--device", serial, "otp", "info"]).catch(() => null);
  if (!r || r.code !== 0) return status;
  for (const line of r.out.split(/\r?\n/)) {
    const m = line.match(/^\s*Slot ([12]):\s*(\S+)/);
    if (!m) continue;
    const state = m[2]!.toLowerCase();
    status[Number(m[1]) - 1] = state === "programmed" || state === "empty" ? state : "unknown";
  }
  return status;
}

export async function writeStatic(serial: string, slot: 1 | 2, value: string, enter: boolean): Promise<string | null> {
  const args = ["--device", serial, "otp", "static", "--force", "--keyboard-layout", "US"];
  if (!enter) args.push("--no-enter");
  args.push(String(slot));
  try {
    // ykman reads one line from stdin and keeps tabs inside it
    const r = await run(args, value + "\n", [value]);
    return r.code === 0 ? null : errorOf(r);
  } catch {
    return "ykman stopped unexpectedly. check the key and try again.";
  }
}

export async function deleteSlot(serial: string, slot: 1 | 2): Promise<string | null> {
  try {
    const r = await run(["--device", serial, "otp", "delete", "--force", String(slot)]);
    return r.code === 0 ? null : errorOf(r);
  } catch {
    return "ykman stopped unexpectedly.";
  }
}

export type InstallPlan = { command: string[] | null; manual: string };

export function installPlan(): InstallPlan {
  if (process.platform === "win32") {
    return {
      command: Bun.which("winget") ? ["winget", "install", "--id", "Yubico.YubiKeyManagerCLI", "-e", "--accept-package-agreements", "--accept-source-agreements"] : null,
      manual: "download the .msi without -qt in the name from https://github.com/Yubico/yubikey-manager/releases",
    };
  }
  if (process.platform === "darwin") {
    const brew = Bun.which("brew") ?? (existsSync("/opt/homebrew/bin/brew") ? "/opt/homebrew/bin/brew" : null);
    return {
      command: brew ? [brew, "install", "ykman"] : null,
      manual: "install homebrew from https://brew.sh, then run: brew install ykman",
    };
  }
  const pipx = Bun.which("pipx");
  return {
    command: pipx ? [pipx, "install", "yubikey-manager"] : null,
    manual: "install yubikey-manager with your package manager (apt, dnf, pacman) or with pipx",
  };
}
