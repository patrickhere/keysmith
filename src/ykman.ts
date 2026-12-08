import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type RunResult = { code: number; out: string; err: string };

export type Key = { serial: string; model: string };

export type Keys = { keys: Key[]; total: number; denied: number };

export type SlotState = "programmed" | "empty" | "unknown";
export type OtpStatus = "enabled" | "disabled" | "unsupported" | "unknown";
type EnableOtpResult = { status: "enabled" | "locked" | "wrong-code" } | { status: "failed"; error: string };

export const OTP_CONNECTION_ERROR = "The connection type required for this command is not supported/enabled on the YubiKey.";
export const YKMAN_TIMEOUT = "ykman didn't answer within a minute. unplug the key, plug it back in and try again.";

let ykmanPath: string | null = null;

export function findYkman(): string | null {
  if (process.env.KEYSMITH_YKMAN) return process.env.KEYSMITH_YKMAN;
  const onPath = Bun.which("ykman", { PATH: process.env.PATH });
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

export function useYkman(path: string | null) {
  ykmanPath = path;
}

export function ykman(): string {
  if (!ykmanPath) throw new Error("not found. install yubikey manager 5.x and try again.");
  return ykmanPath;
}

// secrets go in on stdin so they never show up in the process list
export async function run(args: string[], stdin?: string, secrets: string[] = [], timeout = 60_000): Promise<RunResult> {
  const proc = Bun.spawn([ykman(), ...args], {
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    windowsHide: true,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeout);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).finally(() => clearTimeout(timer));
  let o = out;
  let e = err;
  for (const s of secrets) {
    if (!s) continue;
    o = o.split(s).join("****");
    e = e.split(s).join("****");
  }
  if (timedOut) return { code: 1, out: "", err: YKMAN_TIMEOUT };
  if (proc.signalCode) return { code: 1, out: "", err: `ykman stopped unexpectedly (${proc.signalCode}).` };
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

export function parseYkmanMajor(output: string): number | null {
  const match = output.trim().match(/^(?:YubiKey Manager \(ykman\) version:\s*|ykman\s+)?(\d+)\.\d+\.\d+(?:[-+][\w.+-]+)?$/i);
  return match ? Number(match[1]) : null;
}

export async function listKeys(timeout?: number): Promise<Keys> {
  const r = await run(["list"], undefined, [], timeout);
  if (r.code !== 0) throw new Error(`couldn't list keys: ${errorOf(r)}`);
  const lines = r.out.split(/\r?\n/).filter((l) => l.trim());
  const keys: Key[] = [];
  let denied = 0;
  for (const line of lines) {
    if (line.trimEnd().endsWith("<access denied>")) {
      denied++;
      continue;
    }
    const m = line.match(/^(.*?)\s*Serial:\s*([0-9]+)\s*$/);
    if (m) keys.push({ serial: m[2]!, model: m[1]!.replace(/\s*\[[^\]]*\]\s*$/, "").trim() });
  }
  return { keys, total: lines.length, denied };
}

export function parseOtpStatus(output: string): OtpStatus {
  const usb = output.match(/^[ \t]*Yubico OTP[ \t]+(Enabled|Disabled|Not available)(?=[ \t\r\n]|$)/m)?.[1];
  if (usb === "Enabled") return "enabled";
  if (usb === "Disabled") return "disabled";
  if (usb === "Not available") return "unsupported";
  const interfaces = output.match(/^Enabled USB interfaces: ([^\r\n]+)/m)?.[1];
  return interfaces?.split(",").some((name) => name.trim() === "OTP") ? "enabled" : "unknown";
}

export async function otpStatus(serial: string): Promise<OtpStatus> {
  const r = await run(["--device", serial, "info"]).catch(() => null);
  return r?.code === 0 ? parseOtpStatus(r.out) : "unknown";
}

export async function enableOtp(serial: string, lockCode?: string): Promise<EnableOtpResult> {
  const args = ["--device", serial, "config", "usb", "--enable", "OTP", "--force"];
  // --force skips ykman's masked prompt, so the lock code has to go in argv
  if (lockCode !== undefined) args.push("--lock-code", lockCode);
  const r = await run(args, undefined, lockCode ? [lockCode] : []).catch(() => null);
  if (!r) return { status: "failed", error: "ykman stopped unexpectedly." };
  if (r.code !== 0) {
    const error = errorOf(r);
    if (error.endsWith("Configuration is locked - supply the --lock-code option.")) return { status: "locked" };
    if (lockCode && (error.endsWith("Failed to configure USB applications.") || error.endsWith("Lock code has the wrong format."))) {
      return { status: "wrong-code" };
    }
    return { status: "failed", error };
  }

  const deadline = Date.now() + 20_000;
  while (Date.now() + 1000 < deadline) {
    await Bun.sleep(1000);
    const found = await listKeys(Math.max(1, deadline - Date.now())).catch(() => null);
    if (found?.keys.some((key) => key.serial === serial) && (await otpStatus(serial)) !== "disabled") return { status: "enabled" };
  }
  return { status: "failed", error: "the key didn't come back. unplug it, plug it back in and try again." };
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

// settings rewrites every flag it isn't given, so enter has to be passed again
export async function setPacing(serial: string, slot: 1 | 2, pacing: number, enter: boolean): Promise<string | null> {
  try {
    const r = await run(["--device", serial, "otp", "settings", "--force", "--pacing", String(pacing), enter ? "--enter" : "--no-enter", String(slot)]);
    return r.code === 0 ? null : errorOf(r);
  } catch {
    return "ykman stopped unexpectedly. check the key and try again.";
  }
}

export async function swapSlots(serial: string): Promise<string | null> {
  try {
    const r = await run(["--device", serial, "otp", "swap", "--force"]);
    return r.code === 0 ? null : errorOf(r);
  } catch {
    return "ykman stopped unexpectedly.";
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

export function installPlan(platform = process.platform): InstallPlan {
  if (platform === "win32") {
    const command = ["winget", "install", "--id", "Yubico.YubiKeyManagerCLI", "-e", "--version", "5.9.2"];
    return {
      command: Bun.which("winget") ? [...command, "--accept-package-agreements", "--accept-source-agreements"] : null,
      manual: `run: ${command.join(" ")}\nor download the 5.9.2 .msi from https://github.com/Yubico/yubikey-manager/releases`,
    };
  }
  if (platform === "darwin") {
    const brew = Bun.which("brew") ?? (existsSync("/opt/homebrew/bin/brew") ? "/opt/homebrew/bin/brew" : null);
    return {
      command: brew ? [brew, "install", "ykman"] : null,
      manual: "download the 5.9.2 .pkg from https://github.com/Yubico/yubikey-manager/releases",
    };
  }
  const pipx = Bun.which("pipx");
  return {
    command: pipx ? [pipx, "install", "yubikey-manager==5.9.2"] : null,
    manual: 'run: pipx install "yubikey-manager==5.9.2"',
  };
}
