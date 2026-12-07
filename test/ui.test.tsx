import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import * as realStore from "../src/store";

const dir = mkdtempSync(join(tmpdir(), "keysmith-ui-"));
const log = join(dir, "calls.log");
const wrapper = join(dir, "ykman");
writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fake-ykman.ts")}" "$@"\n`);
chmodSync(wrapper, 0o755);
process.env.FAKE_YKMAN_LOG = log;
process.env.FAKE_YKMAN_KEYS = "111";
process.env.KEYSMITH_HOME = join(dir, "home");

// the test box has no keyring daemon, so the keychain is swapped for a map
const keychain = new Map<string, string>();
const secrets = Bun.secrets;
const account = ({ service, name }: { service: string; name: string }) => service === "keysmith" ? name : `${service}:${name}`;
Object.assign(Bun, {
  secrets: {
    set: async (entry: Parameters<typeof secrets.set>[0]) => void keychain.set(account(entry), entry.value),
    get: async (entry: Parameters<typeof secrets.get>[0]) => keychain.get(account(entry)) ?? null,
    delete: async (entry: Parameters<typeof secrets.delete>[0]) => keychain.delete(account(entry)),
  } satisfies typeof secrets,
});

const { App, ui: appUi } = await import("../src/ui");
const { mainMenu, programMany, programOne } = await import("../src/flows");
const { useYkman } = await import("../src/ykman");
useYkman(wrapper);

const ui = await testRender(() => <App />, { width: 120, height: 40 });
afterAll(() => {
  ui.renderer.destroy();
  Object.assign(Bun, { secrets });
});

async function frame(): Promise<string> {
  await Bun.sleep(80);
  await ui.renderOnce();
  return ui.captureCharFrame();
}

async function until(text: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const f = await frame();
    if (f.includes(text)) return f;
  }
  throw new Error(`never saw "${text}" in:\n${await frame()}`);
}

async function enter() {
  ui.mockInput.pressEnter();
  await frame();
}

async function type(text: string) {
  await ui.mockInput.typeText(text);
  await enter();
}

async function down(n: number) {
  for (let i = 0; i < n; i++) ui.mockInput.pressArrow("down");
  await frame();
}

test("first run offers import and add, then a new profile can program and test both presses", async () => {
  mkdirSync(join(dir, "home"), { recursive: true });
  const flow = mainMenu();
  const welcome = await until("no profiles yet. import a file from a teammate, or make your own.");
  expect(welcome.indexOf("import a shared file")).toBeLessThan(welcome.indexOf("add a profile"));
  expect(welcome.indexOf("add a profile")).toBeLessThan(welcome.indexOf("program a key"));
  await enter();
  await until("path to the .keysmith file");
  ui.mockInput.pressEscape();
  await until("add a profile");
  await down(1);
  await enter();

  await until("profile name");
  await type("client a");
  await until("password");
  await ui.mockInput.typeText("Gate{vlan}#");
  const masked = await frame();
  expect(masked).toContain("***********");
  expect(masked).not.toContain("Gate{vlan}");
  ui.mockInput.pressTab();
  expect(await frame()).toContain("Gate{vlan}#");
  ui.mockInput.pressTab();
  expect(await frame()).not.toContain("Gate{vlan}");
  await enter();
  await until("type it again");
  await type("Gate{vlan}#");
  await until("username");
  await type("admin");
  await until("short press types");
  await enter();
  await until("long press");
  await enter();
  await until("press enter after typing");
  await enter();
  expect(await until("saved client a.")).toContain("saved client a.");
  await enter();

  expect(await until("what do you want to do")).not.toContain("import a shared file");
  await enter();
  await until("found YubiKey 5 NFC (5.4.3), serial 111");
  await until("which profile");
  await enter();
  await until("value for {vlan}");
  await type("1234");
  const confirm = await until("overwrite the short press (programmed) and the long press (empty) on YubiKey 5 NFC (5.4.3), serial 111?");
  expect(confirm).toContain("serial 111 already has something on it. a yubikey can't show what, so this can't be undone.");
  await down(1);
  await enter();
  const done = await until("YubiKey 5 NFC (5.4.3), serial 111 is done");
  expect(done).not.toContain("Gate1234");

  const writes = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((c) => c.args.includes("static"));
  expect(writes.map((c) => c.stdin)).toEqual(["Gate1234#\n", "admin\tGate1234#\n"]);
  expect(keychain.size).toBe(1);
  expect(readFileSync(join(dir, "home", "settings.json"), "utf8")).not.toContain("Gate");

  await until("test the key now?");
  await enter();
  await until("short press: touch the key briefly");
  await ui.mockInput.typeText("Gate1234#");
  const short = await frame();
  expect(short).toContain(".........");
  expect(short).not.toContain("Gate1234#");
  await enter();
  await until("long press: hold the key about 3 seconds");
  await ui.mockInput.typeText("admin");
  ui.mockInput.pressTab();
  await ui.mockInput.typeText("Gate1234#");
  const long = await frame();
  expect(long).toContain("...............");
  expect(long).not.toContain("Gate1234#");
  await enter();
  const tested = await until("long press: matches");
  expect(tested).toContain("short press: matches");
  expect(tested).not.toContain("Gate1234#");

  await enter();
  await until("what do you want to do");
  ui.mockInput.pressEscape();
  await flow;
}, 30000);

test.each([
  { label: "before writing", infoUnavailable: false },
  { label: "after a connection-type error", infoUnavailable: true },
])("turns otp back on $label and programs the key", async ({ infoUnavailable }) => {
  const otpFile = join(dir, "otp");
  rmSync(log, { force: true });
  rmSync(otpFile, { force: true });
  process.env.FAKE_YKMAN_OTP = "disabled";
  process.env.FAKE_YKMAN_OTP_STATE = otpFile;
  process.env.FAKE_YKMAN_SLOTS = "empty,empty";
  if (infoUnavailable) process.env.FAKE_YKMAN_INFO_UNAVAILABLE = "1";
  realStore.saveProfiles([{ id: "otp-test", name: "otp test", username: "", short: "password", long: "none", enter: false }]);
  keychain.set("otp-test", "Example123");
  try {
    const flow = programOne();
    await until("which profile");
    await enter();
    await until("overwrite the short press");
    await down(1);
    await enter();
    expect(await until("turn otp back on?")).toContain("otp is turned off on YubiKey 5 NFC (5.4.3), serial 111.");
    await enter();
    expect(await until("serial 111 is done")).not.toContain("Example123");
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls.map((c) => c.args.slice(2)).filter((args) => (args[0] === "otp" && args[1] !== "info") || args[0] === "config")).toEqual([
      ...(infoUnavailable ? [["otp", "static", "--force", "--keyboard-layout", "US", "--no-enter", "1"]] : []),
      ["config", "usb", "--enable", "OTP", "--force"],
      ["otp", "static", "--force", "--keyboard-layout", "US", "--no-enter", "1"],
    ]);
    await until("test the key now?");
    await down(1);
    await enter();
    await enter();
    await flow;
  } finally {
    delete process.env.FAKE_YKMAN_OTP;
    delete process.env.FAKE_YKMAN_OTP_STATE;
    delete process.env.FAKE_YKMAN_SLOTS;
    delete process.env.FAKE_YKMAN_INFO_UNAVAILABLE;
    keychain.delete("otp-test");
  }
}, 15000);

test("swap mode asks before overwriting a programmed slot and goes straight through on an empty target", async () => {
  rmSync(log, { force: true });
  realStore.saveProfiles([{ id: "swap-test", name: "swap test", username: "", short: "password", long: "none", enter: false }]);
  keychain.set("swap-test", "Sample321");
  try {
    const flow = programMany();
    await down(1);
    await enter();
    await until("which profile");
    await enter();
    await until("plug in the next key");
    await enter();
    await until("serial 111 already has something on it. overwrite it?");
    await enter();
    await until("plug in the next key");
    process.env.FAKE_YKMAN_KEYS = "222";
    process.env.FAKE_YKMAN_SLOTS = "empty,programmed";
    await enter();
    await until("serial 222 is done");
    await until("test the key now?");
    await down(1);
    await enter();
    await until("plug in the next key");
    await down(1);
    await enter();
    await until("programmed: 1");
    await enter();
    await flow;
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls.filter((c) => c.args.includes("static")).map((c) => c.args[1])).toEqual(["222"]);
  } finally {
    process.env.FAKE_YKMAN_KEYS = "111";
    delete process.env.FAKE_YKMAN_SLOTS;
    keychain.delete("swap-test");
  }
}, 15000);

test("one key offers recovery after a half write and can wipe both slots", async () => {
  rmSync(log, { force: true });
  realStore.saveProfiles([{ id: "recovery-test", name: "recovery test", username: "", short: "password", long: "password", enter: false }]);
  keychain.set("recovery-test", "Sample321");
  process.env.FAKE_YKMAN_FAIL_SLOT = "2";
  try {
    const flow = programOne();
    await until("which profile");
    await enter();
    await until("overwrite the short press");
    await down(1);
    await enter();
    const recovery = await until("wipe both slots");
    expect(recovery).toContain("short press was written but the long press failed");
    expect(recovery).toContain("try again");
    expect(recovery).toContain("leave it");
    await enter();
    await until("wipe both slots");
    await down(1);
    await enter();
    await until("serial 111 wiped");
    await enter();
    await flow;
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls.filter((c) => c.args.includes("static")).map((c) => c.args.at(-1))).toEqual(["1", "2", "1", "2"]);
    expect(calls.filter((c) => c.args.includes("delete")).map((c) => c.args.at(-1))).toEqual(["1", "2"]);
  } finally {
    delete process.env.FAKE_YKMAN_FAIL_SLOT;
    keychain.delete("recovery-test");
  }
});

test("all mode shows the slots and lists failed keys that need redoing", async () => {
  realStore.saveProfiles([{ id: "all-test", name: "all test", username: "", short: "password", long: "password", enter: false }]);
  keychain.set("all-test", "Sample321");
  process.env.FAKE_YKMAN_KEYS = "111,222";
  process.env.FAKE_YKMAN_FAIL_SLOT = "2";
  try {
    const flow = programMany();
    await enter();
    await until("which profile");
    await enter();
    const confirm = await until("overwrite the short press (programmed) and the long press (empty) on all 2 keys?");
    expect(confirm).toContain("serial 111 already has something on it.");
    expect(confirm).toContain("serial 222 already has something on it.");
    await down(1);
    await enter();
    const result = await until("2 failed keys need redoing before handover.");
    expect(result).toContain("failed YubiKey 5 NFC (5.4.3), serial 111: the short press was written");
    expect(result).toContain("failed YubiKey 5 NFC (5.4.3), serial 222: the short press was written");
    await enter();
    await flow;
  } finally {
    process.env.FAKE_YKMAN_KEYS = "111";
    delete process.env.FAKE_YKMAN_FAIL_SLOT;
    keychain.delete("all-test");
  }
});

async function startKeyTest() {
  realStore.saveProfiles([{ id: "capture-test", name: "capture test", username: "", short: "password", long: "none", enter: false }]);
  keychain.set("capture-test", "Sample321");
  const flow = programOne();
  await until("which profile");
  await enter();
  await until("overwrite the short press");
  await down(1);
  await enter();
  await until("test the key now?");
  await enter();
  await until("short press: touch the key briefly");
  return { flow };
}

test("a same-length mismatch hints at the layout and can be retried without enter", async () => {
  const { flow } = await startKeyTest();
  await type("Sample32!");
  const mismatch = await until("short press: doesn't match");
  expect(mismatch).toContain("the characters differ. this pc may not be using a us keyboard layout.");
  expect(mismatch).toContain("skip");
  expect(mismatch).not.toContain("Sample32");

  await enter();
  await until("short press: touch the key briefly");
  await type("Sample321");
  const wrongEnter = await until("it typed something else. check you touched the right key.");
  expect(wrongEnter).not.toContain("short press: matches");

  await enter();
  await until("short press: touch the key briefly");
  await ui.mockInput.typeText("Sample321");
  expect(await until("short press: matches")).not.toContain("Sample321");
  await enter();
  await flow;
});

test("esc clears a partial capture and returns to done", async () => {
  const { flow } = await startKeyTest();
  await ui.mockInput.typeText("Sample");
  expect(await frame()).toContain("......");
  ui.mockInput.pressEscape();
  const done = await frame();
  expect(done.split("\n").map((line) => line.trim())).toContain("done");
  expect(done).not.toContain("Sample");
  expect(done).not.toContain("touch the key now");
  expect(done).not.toContain("doesn't match");
  await enter();
  await flow;
});

test("the update notice stays under the title when the screen changes", async () => {
  const notice = "keysmith 0.2.0 is out: https://github.com/patrickhere/keysmith/releases/latest";
  appUi.screen("first screen");
  appUi.notice(notice);
  const first = (await frame()).split("\n");
  expect(first[first.findIndex((line) => line.includes("first screen")) + 1]).toContain(notice);
  appUi.screen("next screen");
  const next = (await frame()).split("\n");
  expect(next[next.findIndex((line) => line.includes("next screen")) + 1]).toContain(notice);
  appUi.notice("");
});

test("search again finds a key plugged in after the first look", async () => {
  process.env.FAKE_YKMAN_KEYS = "";
  try {
    const flow = programOne();
    await until("no key found");
    expect(await until("search again")).toContain("back");
    process.env.FAKE_YKMAN_KEYS = "111";
    await enter();
    await until("which profile");
    ui.mockInput.pressEscape();
    await until("done");
    await enter();
    await flow;
  } finally {
    process.env.FAKE_YKMAN_KEYS = "111";
  }
});

test("the profiles screen can remove skipped entries from settings", async () => {
  const path = join(dir, "home", "settings.json");
  const good = { id: "good", name: "good", username: "", short: "password", long: "none", enter: false };
  writeFileSync(path, JSON.stringify({ version: 1, profiles: [good, null] }));
  const flow = mainMenu();
  expect(await until("skipped 1 invalid profile entry. see profiles.")).not.toContain("import a shared file");
  await down(2);
  await enter();
  expect(await until("remove skipped entries")).toContain("skipped entry 2: not a profile");
  await down(3);
  await enter();
  await until("remove the skipped entries from settings.json?");
  await down(1);
  await enter();
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, profiles: [good] });
  await until("edit a profile");
  ui.mockInput.pressEscape();
  expect(await until("what do you want to do")).not.toContain("invalid profile");
  ui.mockInput.pressEscape();
  await flow;
});

test("doctor shows ykman, keychain, settings, cached updates and connected keys", async () => {
  const cache = join(dir, "home", "update-check.json");
  const checkedAt = new Date(2026, 11, 7, 14, 30).getTime();
  const cached = JSON.stringify({ checkedAt, latest: "0.2.0" });
  const disabled = process.env.KEYSMITH_NO_UPDATE_CHECK;
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  realStore.saveProfiles([{ id: "doctor-test", name: "doctor test", username: "", short: "password", long: "none", enter: false }]);
  writeFileSync(cache, cached);
  const settings = readFileSync(join(dir, "home", "settings.json"), "utf8");
  const previousEntries = [...keychain];
  try {
    const flow = mainMenu();
    await until("what do you want to do");
    await down(4);
    await enter();
    const report = await until("back              ");
    expect(report).toContain(`ykman: YubiKey Manager (ykman) version: 5.9.2 at ${wrapper}`);
    expect(report).toContain("keychain: write, read and delete work");
    expect(report).toContain("settings: readable (1 profile, 0 skipped)");
    expect(report).toContain("update check: last checked 12-07-2026 14:30 (local), latest release 0.2.0");
    expect(report).toContain("keys plugged in: 1");
    expect(report).toContain("YubiKey 5 NFC (5.4.3), serial 111, otp over usb: on");
    expect([...keychain]).toEqual(previousEntries);
    expect(readFileSync(cache, "utf8")).toBe(cached);
    expect(readFileSync(join(dir, "home", "settings.json"), "utf8")).toBe(settings);

    process.env.KEYSMITH_NO_UPDATE_CHECK = "1";
    await enter();
    await until("what do you want to do");
    await down(4);
    await enter();
    await until("update check: turned off");
    await until("back              ");
    await enter();
    await until("what do you want to do");
    ui.mockInput.pressEscape();
    await flow;
  } finally {
    if (disabled === undefined) delete process.env.KEYSMITH_NO_UPDATE_CHECK;
    else process.env.KEYSMITH_NO_UPDATE_CHECK = disabled;
  }
});
