import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildJob, clearJob, overwriteText, writeJob, type Job, type WriteFailure } from "./job";
import { checkExport, exportProfiles, importProfiles, MIN_PASSPHRASE, readExport, WRONG_PASSPHRASE } from "./share";
import { checkKeychain, deletePattern, loadProfiles, readPattern, removeSkippedProfiles, savePattern, saveProfiles, settingsFile, type Profile } from "./store";
import { checkFit, checkPattern, checkPresses, checkUsername, checkValue, placeholders, pressLabel, type Pacing, type PressMode } from "./text";
import { ui } from "./ui";
import { foundUpdate, type Install, installUpdate, readUpdateCache, Refused, updateFound } from "./update";
import { deleteSlot, enableOtp, listKeys, OTP_CONNECTION_ERROR, otpStatus, parseYkmanMajor, setPacing, slotStatus, swapSlots, version, writeStatic, YKMAN_TIMEOUT, ykman, type Key, type SlotState } from "./ykman";

const PRESS_CHOICES = [
  { name: "password", value: "password" as PressMode },
  { name: "username, tab, password", value: "login" as PressMode },
  { name: "nothing, leave that slot alone", value: "none" as PressMode },
];

const PACING_CHOICES = [
  { name: "normal (no pause)", value: 0 as Pacing },
  { name: "20 ms pause per character (recommended)", value: 20 as Pacing },
  { name: "40 ms (for slow consoles)", value: 40 as Pacing },
  { name: "60 ms (slowest)", value: 60 as Pacing },
];

function currentFirst<T>(list: { name: string; value: T }[], current: T) {
  return [...list.filter((o) => o.value === current), ...list.filter((o) => o.value !== current)];
}

function describe(p: Profile) {
  const press = (mode: PressMode) => pressLabel(mode) + (p.enter && mode !== "none" ? ", then enter" : "");
  ui.say(p.name);
  if (p.username) ui.say(`  username: ${p.username}`, "dim");
  ui.say(`  short press: ${press(p.short)}`, "dim");
  ui.say(`  long press: ${press(p.long)}`, "dim");
  if (p.pacing) ui.say(`  typing: ${p.pacing} ms pause`, "dim");
}

function pickProfile(profiles: Profile[], label: string) {
  return ui.choose(label, profiles.map((p) => ({ name: p.name, value: p })));
}

// handles quotes and escaped spaces from dragging a file into the terminal
function cleanPath(input: string): string {
  let p = input.trim();
  if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) p = p.slice(1, -1);
  if (process.platform !== "win32") p = p.replace(/\\ /g, " ");
  if (p === "~" || p.startsWith("~/")) p = join(homedir(), p.slice(1));
  return p;
}

function dateLabel(d = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())}-${d.getFullYear()}`;
}

function keyLabel(key: Key): string {
  return `${key.model}, serial ${key.serial}`;
}

function deniedKeys(count: number): string {
  return `${count} ${count === 1 ? "key only shows its" : "keys only show their"} FIDO side, so keysmith can't reach otp on ${count === 1 ? "it" : "them"}. on windows, run keysmith as administrator once, or turn otp back on with ykman on another machine.`;
}

async function singleKey(): Promise<Key | null> {
  let found;
  try {
    found = await ui.busy("looking for keys", listKeys);
  } catch (e) {
    ui.say((e as Error).message, "err");
    return null;
  }
  if (found.denied) {
    ui.say(deniedKeys(found.denied), "err");
    return null;
  }
  if (found.total === 0) {
    ui.say("no key found. plug one in and try again.", "err");
    if (process.platform === "linux") ui.say("if it's plugged in, your user may not have access to it. see the readme.", "dim");
    return null;
  }
  if (found.total > 1) {
    ui.say(`${found.total} keys are plugged in. unplug all but one, or use program multiple keys.`, "err");
    return null;
  }
  if (found.keys.length !== 1) {
    ui.say("this key doesn't report a serial number, so keysmith can't target it safely.", "err");
    return null;
  }
  return found.keys[0]!;
}

// lets a tech plug the key in and look again without going back through the menu
async function retry<T>(find: () => Promise<T | null>): Promise<T | null> {
  while (true) {
    const found = await find();
    if (found) return found;
    const again = await ui.choose("", [
      { name: "search again", value: true },
      { name: "back", value: false },
    ]);
    if (!again) return null;
  }
}

async function allKeys(): Promise<Key[] | null> {
  let found;
  try {
    found = await ui.busy("looking for keys", listKeys);
  } catch (e) {
    ui.say((e as Error).message, "err");
    return null;
  }
  if (found.denied) {
    ui.say(deniedKeys(found.denied), "err");
    return null;
  }
  if (found.total === 0) {
    ui.say("no keys found.", "err");
    return null;
  }
  const missing = found.total - found.keys.length;
  if (missing > 0) {
    ui.say(`${missing} plugged in key(s) don't report a serial number. unplug them and try again.`, "err");
    return null;
  }
  return found.keys;
}

async function newJob(): Promise<Job | null> {
  const { profiles } = loadProfiles();
  if (profiles.length === 0) {
    ui.say("no profiles yet. add one from profiles first.", "warn");
    return null;
  }
  const profile = await pickProfile(profiles, "which profile");
  if (!profile) return null;
  let pattern: string;
  try {
    pattern = await ui.busy("reading the password from the keychain", () => readPattern(profile.id));
  } catch (e) {
    ui.say((e as Error).message, "err");
    return null;
  }
  const values: Record<string, string> = Object.create(null);
  for (const name of placeholders(pattern)) {
    while (true) {
      const v = await ui.text(`value for {${name}}`);
      if (v === null) return null;
      const problem = checkValue(v);
      if (!problem) {
        values[name] = v;
        break;
      }
      ui.say(problem, "err");
    }
  }
  const job = buildJob(profile, pattern, values);
  if (typeof job === "string") {
    ui.say(job, "err");
    return null;
  }
  return job;
}

function summary(job: Job) {
  describe(job.profile);
  for (const [k, v] of Object.entries(job.values)) ui.say(`  {${k}} = ${v}`, "dim");
}

const OTP_UNSUPPORTED = "this model can't store a static password.";

// in swap mode the first answer sticks for the rest of the stack instead of asking per key
let stickyOtp = false;
let otpAnswer: boolean | null = null;

async function confirmOtp(keys: Key[]) {
  for (const key of keys) ui.say(`otp is turned off on ${keyLabel(key)}. keysmith can turn it back on.`, "warn");
  if (stickyOtp && otpAnswer !== null) return otpAnswer;
  const answer = (await ui.confirm("turn otp back on?", true)) === true;
  if (stickyOtp) otpAnswer = answer;
  return answer;
}

async function restoreOtp(key: Key): Promise<string | null> {
  const label = keyLabel(key);
  const enable = (code?: string) => ui.busy(`turning otp back on for ${label}`, () => enableOtp(key.serial, code));
  let result = await enable();
  if (result.status === "locked") {
    for (let attempt = 0; attempt < 2; attempt++) {
      const code = (await ui.secret(`lock code for ${label} (32 hex digits)`))?.trim();
      if (code === undefined) return "otp is still off.";
      if (/^[0-9a-f]{32}$/i.test(code)) result = await enable(code);
      if (result.status !== "wrong-code" && result.status !== "locked") break;
      if (attempt === 0) ui.say("couldn't enable otp with that lock code. try again.", "err");
    }
  }
  if (result.status === "enabled") return null;
  if (result.status === "failed") return result.error;
  return "couldn't enable otp with that lock code.";
}

async function prepareOtp(keys: Key[]): Promise<Map<string, string>> {
  const blocked = new Map<string, string>();
  const disabled: Key[] = [];
  for (const key of keys) {
    const status = await ui.busy(`checking otp on ${keyLabel(key)}`, () => otpStatus(key.serial));
    if (status === "unsupported") blocked.set(key.serial, OTP_UNSUPPORTED);
    if (status === "disabled") disabled.push(key);
  }
  if (disabled.length) {
    const yes = await confirmOtp(disabled);
    for (const key of disabled) {
      const err = yes ? await restoreOtp(key) : "otp is still off.";
      if (err) blocked.set(key.serial, err);
    }
  }
  return blocked;
}

function hasTargetState(job: Job, states: [SlotState, SlotState], state: SlotState) {
  return states.some((s, i) => s === state && job.slots[i] !== null);
}

function warnOverwrite(label: string) {
  ui.say(`${label} already has something on it. a yubikey can't show what, so this can't be undone.`, "warn");
}

async function readSlots(job: Job, key: Key) {
  const label = keyLabel(key);
  const states = await ui.busy(`reading slots on ${label}`, () => slotStatus(key.serial));
  if (hasTargetState(job, states, "programmed")) warnOverwrite(label);
  return states;
}

async function writeKey(job: Job, key: Key, states: [SlotState, SlotState], blocked?: Map<string, string>): Promise<WriteFailure | null> {
  const problem = (blocked ?? await prepareOtp([key])).get(key.serial);
  if (problem) return { message: problem, recover: problem === YKMAN_TIMEOUT };
  const label = keyLabel(key);
  const confirmNewState = async () => {
    if (!hasTargetState(job, states, "unknown")) return true;
    const current = await ui.busy(`reading slots on ${label}`, () => slotStatus(key.serial));
    const newlyProgrammed = current.some((s, i) => s === "programmed" && states[i] === "unknown" && job.slots[i] !== null);
    states = current;
    if (!newlyProgrammed) return true;
    warnOverwrite(label);
    return ui.confirm(`overwrite ${overwriteText(job, current)} on ${label}?`);
  };
  if (!(await confirmNewState())) return { message: "cancelled, nothing was written.", recover: false };
  return writeJob(job, key.serial, async (serial, slot, value, enter) => {
    const write = () => ui.busy(`writing ${label}`, () => writeStatic(serial, slot, value, enter));
    const err = await write();
    if (!err?.endsWith(OTP_CONNECTION_ERROR)) return err;
    if (await ui.busy(`checking otp on ${label}`, () => otpStatus(serial)) === "unsupported") return OTP_UNSUPPORTED;
    if (!(await confirmOtp([key]))) return "otp is still off.";
    const problem = await restoreOtp(key);
    if (problem) return problem;
    if (!(await confirmNewState())) return "overwrite cancelled.";
    return write();
  }, (serial, slot, pacing, enter) => ui.busy(`setting the typing speed on ${label}`, () => setPacing(serial, slot, pacing, enter)));
}

async function writeWithRecovery(job: Job, key: Key, states: [SlotState, SlotState]): Promise<string | null> {
  const label = keyLabel(key);
  let needsRecovery = false;
  while (true) {
    const failure = await writeKey(job, key, states);
    if (!failure) return null;
    ui.say(`${label}: ${failure.message}`, "err");
    needsRecovery ||= failure.recover;
    if (!needsRecovery) return failure.message;
    const action = await ui.choose(`what now for ${label}?`, [
      { name: "try again", value: "retry" },
      { name: "wipe both slots", value: "wipe" },
      { name: "leave it", value: "leave" },
    ]);
    if (action === "retry") {
      states = await ui.busy(`reading slots on ${label}`, () => slotStatus(key.serial));
      continue;
    }
    if (action === "wipe") {
      const problems: string[] = [];
      for (const slot of [1, 2] as const) {
        const err = await ui.busy(`wiping ${label} slot ${slot}`, () => deleteSlot(key.serial, slot));
        if (err && (await slotStatus(key.serial))[slot - 1] !== "empty") problems.push(`slot ${slot}: ${err}`);
      }
      if (problems.length) {
        const message = `couldn't wipe both slots: ${problems.join("; ")}`;
        ui.say(`${label}: ${message}`, "err");
        return message;
      }
      ui.say(`${label} wiped`, "ok");
      return "both slots wiped.";
    }
    return failure.message;
  }
}

function mismatchHint(text: string, expected: string, other: string | null, enter: boolean, written: boolean): string {
  if (text === expected) return `the characters match, but the key ${enter ? "didn't press" : "pressed"} enter at the end.`;
  if (text.length < Math.min(2, expected.length)) return "nothing came through. touch the gold contact and try again.";
  if (text === other) {
    return written ? "that looks like the other press. a long press needs about 3 seconds." : "that's what the other press should type. the presses on this key may be swapped.";
  }
  if (!written) return "this key may hold a different profile or other values, or this pc isn't on a us keyboard layout.";
  if (text.length === expected.length) return "the characters differ. this pc may not be using a us keyboard layout.";
  return "it typed something else. check you touched the right key.";
}

async function testKey(job: Job, ask = true) {
  if (ask && !(await ui.confirm("test the key now?", true))) return;
  for (const [i, expected] of job.slots.entries()) {
    if (expected === null) continue;
    const press = i === 0 ? "short press" : "long press";
    const touch = i === 0 ? "touch the key briefly" : "hold the key about 3 seconds";
    while (true) {
      const capture = await ui.capture(`${press}: ${touch}`);
      if (capture === null) return;
      const matches = capture.text === expected && capture.enter === job.profile.enter;
      const hint = matches ? "" : mismatchHint(capture.text, expected, job.slots[i === 0 ? 1 : 0], job.profile.enter, ask);
      capture.text = "";
      if (matches) {
        ui.say(`${press}: matches`, "ok");
        break;
      }
      ui.say(`${press}: doesn't match`, "err");
      ui.say(hint, "dim");
      const again = await ui.choose("", [
        { name: "try again", value: true },
        { name: "skip", value: false },
      ]);
      if (again === null) return;
      if (!again) break;
    }
  }
}

export async function testAKey() {
  ui.screen("test a key");
  const key = await retry(singleKey);
  if (!key) return;
  ui.say(`found ${keyLabel(key)}`, "dim");
  const job = await newJob();
  if (!job) return ui.pause();
  try {
    await testKey(job, false);
  } finally {
    clearJob(job);
  }
  await ui.pause();
}

export async function programOne() {
  ui.screen("program a key");
  const key = await retry(singleKey);
  if (!key) return;
  const label = keyLabel(key);
  ui.say(`found ${label}`, "dim");
  const job = await newJob();
  if (!job) return ui.pause();
  try {
    summary(job);
    const states = await readSlots(job, key);
    if (!(await ui.confirm(`overwrite ${overwriteText(job, states)} on ${label}?`))) {
      ui.say("cancelled, nothing was written.", "warn");
      return ui.pause();
    }
    const err = await writeWithRecovery(job, key, states);
    if (!err) {
      ui.say(`${label} is done.`, "ok");
      await testKey(job);
    }
  } finally {
    clearJob(job);
  }
  await ui.pause();
}

async function swapWrite(job: Job, key: Key, done: Map<string, string>, failed: Map<string, { label: string; err: string }>, overwriteAll: boolean) {
  const label = keyLabel(key);
  const states = await readSlots(job, key);
  if (!overwriteAll && hasTargetState(job, states, "programmed")) {
    if (!(await ui.confirm(`${label} already has something on it. overwrite it?`))) return false;
  } else if (!overwriteAll && hasTargetState(job, states, "unknown")) {
    if (!(await ui.confirm(`overwrite ${overwriteText(job, states)} on ${label}?`))) return false;
  }
  const err = await writeWithRecovery(job, key, states);
  if (err) {
    failed.set(key.serial, { label, err });
    return false;
  }
  done.set(key.serial, label);
  failed.delete(key.serial);
  await testKey(job);
  return true;
}

export async function programMany(pollMs = 1000) {
  ui.screen("program multiple keys");
  const mode = await ui.choose("how", [
    { name: "every key plugged in right now", value: "all" },
    { name: "one after another, swapping keys between writes", value: "swap" },
  ]);
  if (!mode) return;
  const job = await newJob();
  if (!job) return ui.pause();
  const done = new Map<string, string>();
  const failed = new Map<string, { label: string; err: string }>();
  try {
    summary(job);
    if (mode === "all") {
      const keys = await retry(allKeys);
      if (!keys) return;
      const targets = [];
      for (const key of keys) {
        const states = await readSlots(job, key);
        const presses = overwriteText(job, states);
        targets.push({ key, states, presses });
        ui.say(`${keyLabel(key)}: ${presses}`);
      }
      const first = targets[0]!.presses;
      const presses = targets.every((t) => t.presses === first) ? first : `${overwriteText(job)} as listed above`;
      const label = keys.length === 1 ? keyLabel(keys[0]!) : `all ${keys.length} keys`;
      if (!(await ui.confirm(`overwrite ${presses} on ${label}?`))) {
        ui.say("cancelled, nothing was written.", "warn");
        return ui.pause();
      }
      const blocked = await prepareOtp(keys);
      for (const { key, states } of targets) {
        const label = keyLabel(key);
        const failure = await writeKey(job, key, states, blocked);
        if (failure) {
          failed.set(key.serial, { label, err: failure.message });
          ui.say(`${label}: ${failure.message}`, "err");
        } else {
          done.set(key.serial, label);
          ui.say(`${label} done`, "ok");
        }
      }
    } else {
      stickyOtp = true;
      ui.say(`keysmith checks ${overwriteText(job)} on each key before writing.`);
      const overwriteAll = await ui.confirm(`if a key already has something on ${overwriteText(job)}, overwrite it without asking?`);
      if (overwriteAll === null) return;
      let last = "";
      let polled = false;
      const early = new Set<string>();
      const note = (text: string, tone: "warn" | "err") => {
        if (text !== last) ui.say(text, tone);
        last = text;
      };
      const look = async (): Promise<Key | undefined> => {
        const first = !polled;
        polled = true;
        let found;
        try {
          found = await listKeys();
        } catch (e) {
          return void note((e as Error).message, "err");
        }
        if (first) for (const k of found.keys) early.add(k.serial);
        if (found.denied) return void note(deniedKeys(found.denied), "err");
        if (found.total === 0) return void (last = "");
        if (found.total > 1) return void note(`${found.total} keys are plugged in. unplug all but one.`, "err");
        if (found.keys.length !== 1) return void note("this key doesn't report a serial number, so keysmith can't target it safely.", "err");
        return found.keys[0];
      };
      const gone = async (serial: string) => {
        try {
          return (await listKeys()).keys.some((k) => k.serial === serial) ? undefined : true;
        } catch {}
      };
      while (true) {
        const waiting = `${done.size ? `${done.size} done. ` : ""}plug in the next key. esc finishes.`;
        const key = await ui.wait(waiting, look, pollMs);
        if (!key) break;
        last = "";
        const label = keyLabel(key);
        const preplugged = early.delete(key.serial);
        const skip = preplugged && !done.has(key.serial) && !(await ui.confirm(`${label} is already plugged in. write it too?`));
        if (done.has(key.serial)) {
          ui.say(`${label} is already done. swap in the next one.`, "warn");
        } else if (!skip && await swapWrite(job, key, done, failed, overwriteAll)) {
          if (process.stdout.isTTY) process.stdout.write("\x07");
          ui.say(`${label} done, unplug it.`, "ok");
        }
        if (!(await ui.wait(`unplug ${label}. esc finishes.`, () => gone(key.serial), pollMs))) break;
      }
    }
    const programmed = done.size ? ` (${[...done.values()].join("; ")})` : "";
    const reminder = mode === "all" && done.size ? ". test the keys on the real sign-in screen." : "";
    ui.say(`programmed: ${done.size}${programmed}${reminder}`, done.size ? "ok" : "info");
    if (mode === "all" && failed.size) {
      ui.say(`${failed.size} failed ${failed.size === 1 ? "key needs" : "keys need"} redoing before handover.`, "warn");
    }
    for (const { label, err } of failed.values()) ui.say(`failed ${label}: ${err}`, "err");
  } finally {
    stickyOtp = false;
    otpAnswer = null;
    clearJob(job);
  }
  await ui.pause();
}

export async function wipe() {
  ui.screen("wipe");
  ui.say("clears both slots so the key types nothing.");
  const mode = await ui.choose("which keys", [
    { name: "the one key plugged in", value: "one" },
    { name: "every key plugged in", value: "all" },
  ]);
  if (!mode) return;
  let keys: Key[] | null;
  if (mode === "one") {
    const key = await retry(singleKey);
    keys = key ? [key] : null;
  } else {
    keys = await retry(allKeys);
  }
  if (!keys) return;
  for (const key of keys) ui.say(keyLabel(key));
  const target = keys.length === 1 ? "this key" : `these ${keys.length} keys`;
  if (!(await ui.confirm(`wipe both slots on ${target}? this can't be undone`))) {
    ui.say("cancelled, nothing was wiped.", "warn");
    return ui.pause();
  }
  const blocked = await prepareOtp(keys);
  for (const key of keys) {
    const label = keyLabel(key);
    const problem = blocked.get(key.serial);
    if (problem && problem !== OTP_UNSUPPORTED) {
      ui.say(`${label}: ${problem}`, "err");
      continue;
    }
    const state = await slotStatus(key.serial);
    const problems: string[] = [];
    for (const slot of [1, 2] as const) {
      if (state[slot - 1] === "empty") continue;
      const err = await ui.busy(`wiping ${label} slot ${slot}`, () => deleteSlot(key.serial, slot));
      if (err) problems.push(`slot ${slot}: ${err}`);
    }
    if (problems.length) ui.say(`${label}: ${problems.join("; ")}`, "err");
    else ui.say(`${label} wiped`, "ok");
  }
  await ui.pause();
}

export async function swapPresses() {
  ui.screen("swap presses");
  ui.say("exchanges what the short press and the long press type.");
  const key = await retry(singleKey);
  if (!key) return;
  const label = keyLabel(key);
  const problem = (await prepareOtp([key])).get(key.serial);
  if (problem) {
    ui.say(`${label}: ${problem}`, "err");
    return ui.pause();
  }
  const [a, b] = await ui.busy(`reading slots on ${label}`, () => slotStatus(key.serial));
  ui.say(label);
  ui.say(`  short press (slot 1): ${a}`, "dim");
  ui.say(`  long press (slot 2): ${b}`, "dim");
  if (!(await ui.confirm(`swap the short and long press on ${label}?`))) {
    ui.say("cancelled, nothing was swapped.", "warn");
    return ui.pause();
  }
  const err = await ui.busy(`swapping ${label}`, () => swapSlots(key.serial));
  if (err) ui.say(`${label}: ${err}`, "err");
  else ui.say(`${label} swapped`, "ok");
  await ui.pause();
}

const OTP_LABELS = { enabled: "on", disabled: "off", unsupported: "not available", unknown: "unknown" };

export async function checkKeys() {
  ui.screen("check keys");
  ui.say(`${await version()} at ${ykman()}`, "dim");
  try {
    const { keys, total, denied } = await ui.busy("looking for keys", listKeys);
    if (total === 0) ui.say("no keys found.", "err");
    if (denied) ui.say(deniedKeys(denied), "warn");
    const missing = total - keys.length - denied;
    if (missing > 0) ui.say(`${missing} key(s) don't report a serial number.`, "warn");
    for (const key of keys) {
      const otp = await otpStatus(key.serial);
      const [a, b] = await slotStatus(key.serial);
      ui.say(keyLabel(key));
      ui.say(`  otp over usb: ${OTP_LABELS[otp]}`, "dim");
      ui.say(`  short press (slot 1): ${a}`, "dim");
      ui.say(`  long press (slot 2): ${b}`, "dim");
    }
  } catch (e) {
    ui.say((e as Error).message, "err");
  }
  await ui.pause();
}

export type DoctorLine = { label: string; status: "ok" | "warn" | "err"; text: string };
type DoctorBusy = <T>(label: string, work: () => Promise<T>) => Promise<T>;

export async function doctorLines(busy: DoctorBusy = (_label, work) => work()): Promise<DoctorLine[]> {
  const lines: DoctorLine[] = [];
  const add = (label: string, status: DoctorLine["status"], text: string) => lines.push({ label, status, text });
  try {
    const path = ykman();
    const found = await busy("checking ykman", version);
    if (parseYkmanMajor(found) === 5) add("ykman", "ok", `ykman: ${found} at ${path}`);
    else add("ykman", "err", `ykman: need 5.x, found ${found} at ${path}`);
  } catch (e) {
    add("ykman", "err", `ykman: ${(e as Error).message}`);
  }
  try {
    await busy("checking the keychain", checkKeychain);
    add("keychain", "ok", "keychain: write, read and delete work");
  } catch (e) {
    const hint = process.platform === "linux" ? ". linux needs a secret service like gnome keyring." : "";
    add("keychain", "err", `keychain: ${(e as Error).message}${hint}`);
  }
  try {
    const { profiles, skipped } = loadProfiles();
    const state = existsSync(settingsFile()) ? "readable" : "no file yet";
    add("settings", skipped.length ? "warn" : "ok", `settings: ${state} (${profiles.length} profile${profiles.length === 1 ? "" : "s"}, ${skipped.length} skipped)`);
  } catch (e) {
    add("settings", "err", `settings: ${(e as Error).message}`);
  }
  if (process.env.KEYSMITH_NO_UPDATE_CHECK) {
    add("update check", "warn", "update check: turned off");
  } else {
    const cache = await readUpdateCache();
    if (!cache) add("update check", "warn", "update check: no cached check");
    else {
      const checked = new Date(cache.checkedAt);
      const result = cache.latest ? `latest release ${cache.latest}` : "no release recorded";
      add("update check", cache.latest ? "ok" : "warn", `update check: last checked ${dateLabel(checked)} ${checked.toTimeString().slice(0, 5)} (local), ${result}`);
    }
  }
  try {
    const { keys, total, denied } = await busy("looking for keys", listKeys);
    add("keys", total && keys.length === total ? "ok" : "warn", `keys plugged in: ${total}`);
    if (denied) add("keys", "warn", deniedKeys(denied));
    const missing = total - keys.length - denied;
    if (missing) add("keys", "warn", `${missing} key(s) don't report a serial number.`);
    for (const key of keys) {
      const otp = await busy(`checking otp on ${keyLabel(key)}`, () => otpStatus(key.serial));
      add(key.serial, otp === "enabled" ? "ok" : "warn", `${keyLabel(key)}, otp over usb: ${OTP_LABELS[otp]}`);
    }
  } catch (e) {
    add("keys", "err", `keys plugged in: ${(e as Error).message}`);
  }
  return lines;
}

async function doctor() {
  ui.screen("doctor");
  for (const line of await doctorLines(ui.busy)) ui.say(line.text, line.status);
  await ui.pause();
}

async function askPattern(shape?: { short: PressMode; long: PressMode; username: string }): Promise<string | null> {
  ui.say("put {name} anywhere a value changes per job, like {site} or {room}.", "dim");
  ui.say("keysmith asks for each value when you program a key.", "dim");
  while (true) {
    const a = await ui.secret("password");
    if (a === null) return null;
    const b = await ui.secret("type it again");
    if (b === null) return null;
    if (a !== b) {
      ui.say("they didn't match, try again.", "err");
      continue;
    }
    const problem = checkPattern(a) ?? (shape && checkFit(a, shape.short, shape.long, shape.username));
    if (!problem) return a;
    ui.say(problem, "err");
  }
}

async function askUsername(current: string): Promise<string | null> {
  while (true) {
    const name = await ui.text("username (blank for none)", current);
    if (name === null) return null;
    const problem = checkUsername(name);
    if (!problem) return name;
    ui.say(problem, "err");
  }
}

async function askShape(base: Omit<Profile, "id" | "name">, pattern: string | null): Promise<Omit<Profile, "id" | "name"> | null> {
  while (true) {
    const username = await askUsername(base.username);
    if (username === null) return null;
    const short = await ui.choose("short press types", currentFirst(PRESS_CHOICES, base.short));
    if (short === null) return null;
    const long = await ui.choose("long press (hold about 3 seconds) types", currentFirst(PRESS_CHOICES, base.long));
    if (long === null) return null;
    const enter = await ui.choose("press enter after typing", currentFirst([{ name: "yes", value: true }, { name: "no", value: false }], base.enter));
    if (enter === null) return null;
    const pacing = await ui.choose("typing speed", currentFirst(PACING_CHOICES, base.pacing));
    if (pacing === null) return null;
    const problem = checkPresses(short, long, username) ?? (pattern === null ? null : checkFit(pattern, short, long, username));
    if (!problem) return { username, short, long, enter, pacing };
    ui.say(problem, "err");
  }
}

async function askPath(label: string, current?: string): Promise<string | null> {
  while (true) {
    const path = await ui.text(label, current);
    if (path === null || cleanPath(path)) return path;
    ui.say("it can't be empty.", "err");
  }
}

async function askName(profiles: Profile[], current = "", selfId = ""): Promise<string | null> {
  while (true) {
    const name = await ui.text("profile name (shown in lists, not secret)", current);
    if (name === null) return null;
    if (!name) {
      ui.say("it can't be empty.", "err");
      continue;
    }
    if (!profiles.some((p) => p.name === name && p.id !== selfId)) return name;
    ui.say("that name is already used.", "err");
  }
}

export async function addProfile() {
  ui.screen("new profile");
  const { profiles } = loadProfiles();
  const name = await askName(profiles);
  if (!name) return;
  const pattern = await askPattern();
  if (pattern === null) return;
  const shape = await askShape({ username: "", short: "password", long: "login", enter: true, pacing: 20 }, pattern);
  if (!shape) return;
  const profile: Profile = { id: crypto.randomUUID(), name, ...shape };
  try {
    await ui.busy("saving to the keychain", () => savePattern(profile.id, pattern));
    saveProfiles([...profiles, profile]);
    ui.say(`saved ${name}.`, "ok");
  } catch (e) {
    ui.say(`couldn't save: ${(e as Error).message}`, "err");
  }
  await ui.pause();
}

export async function editProfile() {
  ui.screen("edit profile");
  const { profiles } = loadProfiles();
  const old = await pickProfile(profiles, "edit which profile");
  if (!old) return;
  const name = await askName(profiles, old.name, old.id);
  if (!name) return;
  const current = await readPattern(old.id).catch(() => null);
  const shape = await askShape(old, null);
  if (!shape) return;
  let change = await ui.confirm("change the password too?");
  if (change === null) return;
  const tooLong = !change && current !== null && checkFit(current, shape.short, shape.long, shape.username);
  if (tooLong) {
    ui.say(tooLong, "err");
    ui.say("enter a shorter password to go on, or press esc to cancel.", "dim");
    change = true;
  }
  let pattern: string | null = null;
  if (change) {
    pattern = await askPattern(shape);
    if (pattern === null) return;
  }
  // a new password goes in under a new id, so a failed settings write can't leave
  // the old settings pointing at the new password
  const updated: Profile = { id: pattern === null ? old.id : crypto.randomUUID(), name, ...shape };
  try {
    if (pattern !== null) await ui.busy("saving to the keychain", () => savePattern(updated.id, pattern!));
    try {
      saveProfiles(profiles.map((p) => (p.id === old.id ? updated : p)));
    } catch (e) {
      if (pattern !== null) await deletePattern(updated.id).catch(() => {});
      throw e;
    }
    if (pattern !== null) await deletePattern(old.id).catch(() => {});
    ui.say(`saved ${name}.`, "ok");
  } catch (e) {
    ui.say(`couldn't save: ${(e as Error).message}`, "err");
  }
  await ui.pause();
}

async function removeProfile() {
  ui.screen("remove profile");
  const { profiles } = loadProfiles();
  const p = await pickProfile(profiles, "remove which profile");
  if (!p) return;
  if (!(await ui.confirm(`remove ${p.name}?`))) return;
  try {
    await ui.busy("removing the password from the keychain", () => deletePattern(p.id));
    saveProfiles(profiles.filter((x) => x.id !== p.id));
    ui.say(`removed ${p.name}.`, "ok");
  } catch (e) {
    ui.say(`couldn't remove it from the keychain, so the profile stays: ${(e as Error).message}`, "err");
  }
  await ui.pause();
}

export async function manageProfiles() {
  while (true) {
    ui.screen("profiles");
    const { profiles, skipped } = loadProfiles();
    if (profiles.length === 0) ui.say("no profiles yet.", "dim");
    for (const p of profiles) describe(p);
    for (const reason of skipped) ui.say(`skipped ${reason}`, "warn");
    const options = [{ name: "add a profile", value: "add" }];
    if (profiles.length) options.push({ name: "edit a profile", value: "edit" }, { name: "remove a profile", value: "remove" });
    if (skipped.length) options.push({ name: "remove skipped entries", value: "clean" });
    options.push({ name: "export profiles", value: "export" }, { name: "import profiles", value: "import" }, { name: "back", value: "back" });
    const pick = await ui.choose("profiles", options);
    if (pick === "add") await addProfile();
    else if (pick === "edit") await editProfile();
    else if (pick === "remove") await removeProfile();
    else if (pick === "export") await exportFlow();
    else if (pick === "import") await importFlow();
    else if (pick === "clean") {
      if (await ui.confirm("remove the skipped entries from settings.json?")) removeSkippedProfiles();
    } else return;
  }
}

async function askNewPassphrase(): Promise<string | null> {
  ui.say(`pick a passphrase of at least ${MIN_PASSPHRASE} characters, four random words works well.`, "dim");
  ui.say("send it to your teammates a different way than the file.", "dim");
  while (true) {
    const a = await ui.secret("passphrase");
    if (a === null) return null;
    if (a.length < MIN_PASSPHRASE) {
      ui.say(`that's ${a.length} characters, it needs at least ${MIN_PASSPHRASE}.`, "err");
      continue;
    }
    const b = await ui.secret("type it again");
    if (b === null) return null;
    if (a === b) return a;
    ui.say("they didn't match, try again.", "err");
  }
}

// windows can move documents, usually into onedrive, so ask the registry where it is
function documentsDir() {
  if (process.platform === "win32") {
    try {
      const out = Bun.spawnSync(["reg", "query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", "Personal"], { env: process.env });
      const m = out.stdout.toString().match(/REG_(?:EXPAND_)?SZ\s+(.+)/);
      const dir = m?.[1].trim().replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all);
      if (dir && existsSync(dir)) return dir;
    } catch {}
  }
  return join(homedir(), "Documents");
}

export async function exportFlow() {
  ui.screen("export profiles");
  const { profiles } = loadProfiles();
  if (profiles.length === 0) {
    ui.say("no profiles to export.", "warn");
    return ui.pause();
  }
  const chosen = new Set(profiles.map((p) => p.id));
  while (true) {
    const pick = await ui.choose<string>("pick what goes in the file", [
      { name: `export ${chosen.size} profile(s)`, value: "go" },
      ...profiles.map((p) => ({ name: `[${chosen.has(p.id) ? "x" : " "}] ${p.name}`, value: p.id })),
    ]);
    if (pick === null) return;
    if (pick === "go") break;
    if (chosen.has(pick)) chosen.delete(pick);
    else chosen.add(pick);
  }
  if (chosen.size === 0) {
    ui.say("nothing picked.", "warn");
    return ui.pause();
  }
  const path = await askPath("save to", join(documentsDir(), "keysmith", `keysmith-${dateLabel()}.keysmith`));
  if (path === null) return;
  const target = cleanPath(path);
  if (existsSync(target) && !(await ui.confirm(`${target} already exists. overwrite it?`))) return;
  const passphrase = await askNewPassphrase();
  if (passphrase === null) return;
  try {
    await ui.busy("encrypting", () => exportProfiles(profiles.filter((p) => chosen.has(p.id)), passphrase, target));
    ui.say(`saved ${chosen.size} profile(s) to ${target}`, "ok");
    ui.say("the passwords inside are encrypted. without the passphrase the file is useless.", "dim");
  } catch (e) {
    ui.say(`couldn't export: ${(e as Error).message}`, "err");
  }
  await ui.pause();
}

export async function importFlow() {
  ui.screen("import profiles");
  let source: string;
  while (true) {
    const path = await askPath("path to the .keysmith file (you can drag it in)");
    if (path === null) return;
    source = cleanPath(path);
    try {
      checkExport(source);
      break;
    } catch (e) {
      ui.say((e as Error).message, "err");
    }
  }
  let incoming;
  const rejected: string[] = [];
  while (true) {
    const passphrase = await ui.secret("passphrase");
    if (passphrase === null) return;
    try {
      incoming = await ui.busy("decrypting", () => readExport(source, passphrase, rejected));
      break;
    } catch (e) {
      ui.say((e as Error).message, "err");
      if ((e as Error).message !== WRONG_PASSPHRASE) return ui.pause();
    }
  }
  for (const reason of rejected) ui.say(`skipped ${reason}`, "warn");
  if (!incoming.length) {
    ui.say("nothing to import.", "warn");
    return ui.pause();
  }
  ui.say(`the file has ${incoming.length} profile(s):`);
  for (const s of incoming) describe({ ...s, id: "" });
  const existing = new Set(loadProfiles().profiles.map((p) => p.name));
  const clashes = incoming.filter((s) => existing.has(s.name)).map((s) => s.name);
  let replace = false;
  if (clashes.length) {
    ui.say(`already here: ${clashes.join(", ")}`, "warn");
    const pick = await ui.choose("for profiles you already have", [
      { name: "keep mine, skip those", value: false },
      { name: "replace mine with the file's", value: true },
    ]);
    if (pick === null) return;
    replace = pick;
  } else if (!(await ui.confirm(`import ${incoming.length} profile(s)?`, true))) {
    return;
  }
  try {
    const r = await ui.busy("saving to the keychain", () => importProfiles(incoming, replace));
    if (r.added.length) ui.say(`added: ${r.added.join(", ")}`, "ok");
    if (r.replaced.length) ui.say(`replaced: ${r.replaced.join(", ")}`, "ok");
    if (r.skipped.length) ui.say(`skipped: ${r.skipped.join(", ")}`, "dim");
  } catch (e) {
    ui.say(`couldn't import: ${(e as Error).message}`, "err");
  }
  await ui.pause();
}

async function tools() {
  ui.screen("tools");
  const pick = await ui.choose<(() => Promise<void>) | "back">("tools", [
    { name: "doctor", value: doctor },
    { name: "test a key", value: testAKey },
    { name: "swap presses", value: swapPresses },
    { name: "wipe", value: wipe },
    { name: "back", value: "back" },
  ]);
  if (pick === null || pick === "back") return;
  await pick();
}

export async function mainMenu(install: Install = installUpdate): Promise<"update" | void> {
  while (true) {
    let settings;
    try {
      settings = loadProfiles();
    } catch (e) {
      ui.screen("");
      ui.say((e as Error).message, "err");
      await ui.pause("quit");
      return;
    }
    const { profiles, skipped } = settings;
    ui.screen(`profiles: ${profiles.length}`);
    if (skipped.length) ui.say(`skipped ${skipped.length} invalid profile entr${skipped.length === 1 ? "y" : "ies"}. see profiles.`, "warn");
    const firstRun = !profiles.length && !skipped.length;
    if (firstRun) ui.say("no profiles yet. import a file from a teammate, or make your own.");
    const newer = foundUpdate();
    const pick = await ui.choose<(() => Promise<void>) | "quit" | "update">("what do you want to do", [
      ...(newer ? [{ name: `update now (${newer})`, value: "update" as const }] : []),
      ...(firstRun ? [
        { name: "import a shared file", value: importFlow },
        { name: "add a profile", value: addProfile },
      ] : []),
      { name: "program a key", value: programOne },
      { name: "program multiple keys", value: programMany },
      { name: "check keys", value: checkKeys },
      { name: "profiles", value: manageProfiles },
      { name: "tools", value: tools },
      { name: "quit", value: "quit" as const },
    ], newer ? undefined : updateFound());
    if (pick === "quit") return;
    if (pick === null) continue;
    if (pick === "update") {
      if (await ui.confirm(`keysmith will download ${newer} and restart. your profiles stay. continue?`)) {
        try {
          const label = `downloading keysmith ${newer}`;
          await ui.busy(label, () => install(newer!, (percent) => ui.relabel(`${label} (${percent}%)`)));
          return "update";
        } catch (e) {
          if (e instanceof Refused) ui.say(e.message, "warn");
          else ui.say(`update failed: ${(e as Error).message}. your current version still works.`, "err");
          await ui.pause();
        }
      }
      continue;
    }
    try {
      await pick();
    } catch (e) {
      ui.say(`something went wrong: ${(e as Error).message}`, "err");
      await ui.pause();
    }
  }
}
