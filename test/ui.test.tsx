import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { checkKeys, exportFlow, importFlow, mainMenu, manageProfiles, programMany, programOne, swapPresses, testAKey, wipe } from "../src/flows";
import { encryptExport } from "../src/share";
import { loadProfiles, purgeSettings, saveProfiles, settingsFile, type Profile } from "../src/store";
import { App, ui } from "../src/ui";
import { device, readDevices, touch, writeDevices, type Slot } from "./devices";
import { fixture } from "./fixtures";
import { setFoundUpdate } from "../src/update";

const { calls, close, dir, home, reset, restoreEnv, wrapper } = fixture();
const keychain = new Map<string, string>();
const secrets = Bun.secrets;
const account = ({ service, name }: { service: string; name: string }) => service === "keysmith" ? name : `${service}:${name}`;
const fakeSecrets: typeof secrets = {
  set: async (entry) => void keychain.set(account(entry), entry.value),
  get: async (entry) => keychain.get(account(entry)) ?? null,
  delete: async (entry) => keychain.delete(account(entry)),
};
const screen = await testRender(() => <App />, { width: 120, height: 48 });
const input = screen.mockInput;
const password = "Sample321";
const oldProgram = { text: "old", enter: true };
const profile: Profile = { id: "p1", name: "client a", username: "", short: "password", long: "none", enter: false, pacing: 0 };
const menu = "what do you want to do";
const lockCode = "0123456789abcdef0123456789abcdef";
const passphrase = "fixture export passphrase";

beforeEach(() => {
  reset();
  keychain.clear();
  Object.assign(Bun, { secrets: fakeSecrets });
});

afterEach(() => {
  restoreEnv();
  Object.assign(Bun, { secrets });
});

afterAll(() => {
  screen.renderer.destroy();
  close();
});

test.each([false, true])("purge removes saved passwords and settings even with a skipped profile (delete fails: %s)", async (fails) => {
  const second = { ...profile, id: "p2", name: "client b" };
  const skipped = { id: "broken" };
  writeFileSync(settingsFile(), JSON.stringify({ profiles: [profile, second, skipped, null, { id: "missing" }] }));
  for (const { id } of [profile, second, skipped]) keychain.set(id, password);
  const remove = spyOn(fakeSecrets, "delete").mockImplementation(async (entry) => {
    if (fails && entry.name === profile.id) throw new Error("keychain refused the delete");
    return keychain.delete(account(entry));
  });
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await purgeSettings()).toBe(fails ? 1 : 0);
    expect([...keychain.keys()]).toEqual(fails ? [profile.id] : []);
    expect(existsSync(home)).toBe(false);
    expect(log.mock.calls).toEqual([[`removed ${fails ? 2 : 3} saved password(s)`], [`removed keysmith's files from ${home}`]]);
    expect(error.mock.calls).toEqual(fails ? [["couldn't remove 1 saved password(s) from the keychain"]] : []);
  } finally {
    remove.mockRestore();
    log.mockRestore();
    error.mockRestore();
  }
});

function seed(overrides: Partial<Profile> = {}, pattern = password) {
  saveProfiles([{ ...profile, ...overrides }]);
  keychain.set(profile.id, pattern);
}

async function frame() {
  await screen.renderOnce();
  return screen.captureCharFrame();
}

async function until(text: string, exact = false): Promise<string> {
  const deadline = Date.now() + 4000;
  do {
    const result = await frame();
    if (exact ? result.split("\n").some((line) => line.trim() === text) : result.includes(text)) return result;
    await Bun.sleep(20);
  } while (Date.now() < deadline);
  throw new Error(`never saw "${text}" in:\n${await frame()}`);
}

async function pick(label: string, index = 0) {
  await until(label, label === "done" || label === "back");
  for (let i = 0; i < index; i++) input.pressArrow("down");
  input.pressEnter();
}

async function type(label: string, text: string) {
  await until(label);
  await input.typeText(text);
  input.pressEnter();
}

async function finish(flow: Promise<unknown>) {
  await pick("done");
  await flow;
}

async function program() {
  const flow = programOne();
  await pick("which profile");
  await pick("overwrite the short press", 1);
  return { flow };
}

async function feedTouch(serial: string, slot: Slot, submit = true) {
  const output = touch(serial, slot);
  for (const part of output.split(/([\t\r\n])/)) {
    if (part === "\t") input.pressTab();
    else if (part === "\r" || part === "\n") {
      if (submit) input.pressEnter();
    } else if (part) await input.typeText(part);
  }
}

test("a long prefilled path shows from its start when it fits", async () => {
  const path = "C:\\Users\\patrick\\Documents\\keysmith\\keysmith-12-07-2026.keysmith";
  screen.resize(80, 48);
  try {
    const asked = ui.text("save to", path);
    expect(await until("save to")).toContain(path);
    input.pressEscape();
    expect(await asked).toBeNull();
  } finally {
    screen.resize(120, 48);
  }
});

test("escape redraws the main menu and quit exits it", async () => {
  seed();
  const flow = mainMenu();
  await until(menu);
  input.pressEscape();
  // a lone escape is only treated as the esc key after a short wait for more bytes
  await Bun.sleep(200);
  expect(await until(menu)).toContain("quit");
  await pick(menu, 5);
  await flow;
  expect(await frame()).not.toContain(menu);
});

test("first run offers import and add, then programs and verifies both presses on an empty key", async () => {
  const flow = mainMenu();
  const welcome = await until("no profiles yet. import a file from a teammate, or make your own.");
  expect(welcome.indexOf("import a shared file")).toBeLessThan(welcome.indexOf("add a profile"));
  await pick(menu);
  await until("path to the .keysmith file");
  input.pressEscape();
  await pick(menu, 1);

  await type("profile name", "client a");
  await until("tab shows what you type");
  await input.typeText("Gate{vlan}#");
  expect(await until("***********")).not.toContain("Gate{vlan}");
  input.pressTab();
  expect(await until("tab hides it")).toContain("Gate{vlan}#");
  input.pressTab();
  expect(await until("tab shows what you type")).not.toContain("Gate{vlan}");
  input.pressEnter();
  await type("type it again", "Gate{vlan}#");
  await type("username (blank for none)", "admin");
  await pick("short press types");
  await pick("long press (hold about 3 seconds) types");
  await pick("press enter after typing");
  await pick("typing speed");
  await until("saved client a.");
  await pick("done");

  expect(await until(menu)).not.toContain("import a shared file");
  await pick(menu);
  await pick("which profile");
  await type("value for {vlan}", "");
  await until("it needs a value.");
  await type("value for {vlan}", "1234");
  expect(await until("overwrite the short press (empty) and the long press (empty)")).not.toContain("already has something");
  await pick("overwrite the short press", 1);
  expect(await until("test the key now?")).not.toContain("Gate1234");
  expect(readDevices()[0]?.slots).toEqual({
    1: { text: "Gate1234#", enter: true, pacing: 20 },
    2: { text: "admin\tGate1234#", enter: true, pacing: 20 },
  });
  expect(keychain.size).toBe(1);
  expect(readFileSync(settingsFile(), "utf8")).not.toContain("Gate");

  await pick("test the key now?");
  await until("short press: touch the key briefly");
  await feedTouch("111", 1, false);
  expect(await until(".........")).not.toContain("Gate1234");
  input.pressEnter();
  await until("long press: hold the key about 3 seconds");
  await feedTouch("111", 2);
  const tested = await until("long press: matches");
  expect(tested).toContain("short press: matches");
  expect(tested).not.toContain("Gate1234");

  await pick("done");
  await pick(menu, 5);
  await flow;
});

test("search again finds a newly plugged key and warns before overwriting its programmed slot", async () => {
  seed();
  writeDevices([]);
  const flow = programOne();
  expect(await until("search again")).toContain("no key found.");
  writeDevices([device("111", { slots: { 1: oldProgram, 2: null } })]);
  await pick("search again");
  await pick("which profile");
  expect(await until("overwrite the short press (programmed)")).toContain("serial 111 already has something on it.");
  await pick("overwrite the short press");
  await until("cancelled, nothing was written.");
  await finish(flow);
  expect(touch("111", 1)).toBe("old\r");
});

test.each([false, true])("restores OTP and writes the slot when info is unavailable: %s", async (infoUnavailable) => {
  seed();
  writeDevices([device("111", { otp: "Disabled", infoUnavailable })]);
  const { flow } = await program();
  expect(await until("turn otp back on?")).toContain("otp is turned off on YubiKey 5 NFC (5.4.3), serial 111.");
  await pick("turn otp back on?");
  expect(await until("test the key now?")).not.toContain(password);
  expect(readDevices()[0]?.otp).toBe("Enabled");
  expect(touch("111", 1)).toBe(password);
  const writes = calls().filter(({ args }) => args.includes("static"));
  expect(writes).toHaveLength(infoUnavailable ? 2 : 1);
  await pick("test the key now?", 1);
  await finish(flow);
}, 10000);

test.each([true, false])("locked OTP only writes with the right code: %s", async (correct) => {
  seed();
  writeDevices([device("111", { otp: "Disabled", lockCode })]);
  const { flow } = await program();
  await pick("turn otp back on?");
  await type("32 hex digits", "9".repeat(32));
  expect(await until("try again.")).not.toContain("9".repeat(32));
  await type("32 hex digits", correct ? lockCode : "8".repeat(32));
  if (correct) {
    expect(await until("test the key now?")).not.toContain(lockCode);
    await pick("test the key now?", 1);
  } else {
    await until("couldn't enable otp with that lock code.");
  }
  await finish(flow);
  expect(readDevices()[0]?.otp).toBe(correct ? "Enabled" : "Disabled");
  expect(touch("111", 1)).toBe(correct ? password : "");
});

test("an unsupported model is reported without a write or a config attempt", async () => {
  seed();
  writeDevices([device("111", { model: "Security Key NFC", otp: "Not available" })]);
  const { flow } = await program();
  await until("this model can't store a static password.");
  await finish(flow);
  expect(calls().some(({ args }) => args.includes("static") || args.includes("config"))).toBe(false);
});

test.each(["retry", "wipe", "leave"] as const)("a half write can %s", async (action) => {
  seed({ long: "password" });
  writeDevices([device("111", { failSlot: 2 })]);
  const { flow } = await program();
  expect(await until("what now for")).toContain("the short press was written but the long press failed");
  expect(touch("111", 1)).toBe(password);
  expect(touch("111", 2)).toBe("");

  if (action === "retry") {
    writeDevices(readDevices().map((key) => ({ ...key, failSlot: undefined })));
    await pick("what now for");
    await pick("test the key now?", 1);
  } else {
    await pick("what now for", action === "wipe" ? 1 : 2);
    if (action === "wipe") await until("serial 111 wiped");
  }
  await finish(flow);
  expect(touch("111", 1)).toBe(action === "wipe" ? "" : password);
  expect(touch("111", 2)).toBe(action === "retry" ? password : "");
});

test("typing speed is applied after each press with the enter setting kept", async () => {
  seed({ pacing: 40, enter: false, long: "password" });
  const { flow } = await program();
  await until("typing: 40 ms pause");
  await pick("test the key now?", 1);
  await finish(flow);
  expect(readDevices()[0]?.slots).toEqual({
    1: { text: password, enter: false, pacing: 40 },
    2: { text: password, enter: false, pacing: 40 },
  });
  const writes = calls().filter(({ args }) => args.includes("static") || args.includes("settings"));
  expect(writes.map(({ args }) => args[3] + args.at(-1))).toEqual(["static1", "settings1", "static2", "settings2"]);
  expect(writes[1]!.args).toEqual(["--device", "111", "otp", "settings", "--force", "--pacing", "40", "--no-enter", "1"]);
});

test("a profile without typing speed makes no settings call", async () => {
  seed({ long: "password" });
  const { flow } = await program();
  await pick("test the key now?", 1);
  await finish(flow);
  expect(calls().some(({ args }) => args.includes("settings"))).toBe(false);
});

test("a failed typing speed call says the password was written and offers the same choices", async () => {
  seed({ pacing: 20 });
  writeDevices([device("111", { failSettings: true })]);
  const { flow } = await program();
  expect(await until("what now for")).toContain("the short press was written but its typing speed couldn't be set");
  await pick("what now for", 2);
  await finish(flow);
  expect(touch("111", 1)).toBe(password);
});

test("editing a too long login asks for a shorter password before looping back", async () => {
  seed({ username: "admin", long: "login", pacing: 40 }, "x".repeat(32));
  const flow = manageProfiles();
  await pick("edit a profile", 1);
  await pick("edit which profile");
  await type("profile name", "");
  await type("username (blank for none)", "istrator");
  await pick("short press types");
  await pick("long press (hold about 3 seconds) types");
  await pick("press enter after typing");
  const speed = await until("typing speed");
  expect(speed.indexOf("40 ms (for slow consoles)")).toBeLessThan(speed.indexOf("normal (no pause)"));
  await pick("typing speed");
  await pick("change the password too?");
  await until("username, tab and password come to 46 characters");
  await type("tab shows what you type", "short value");
  await type("type it again", "short value");
  await until("saved client a.");
  const [saved] = loadProfiles().profiles;
  expect(saved).toMatchObject({ username: "administrator", pacing: 40 });
  expect([...keychain]).toEqual([[saved?.id, "short value"]]);
  await pick("done");
  input.pressEscape();
  await flow;
});

test("swap presses exchanges the two slots after a yes", async () => {
  const other = { text: "other", enter: false, pacing: 20 };
  writeDevices([device("111", { slots: { 1: oldProgram, 2: other } })]);
  const flow = swapPresses();
  await until("short press (slot 1): programmed");
  await pick("swap the short and long press on", 1);
  await until("serial 111 swapped");
  await finish(flow);
  expect(readDevices()[0]?.slots).toEqual({ 1: other, 2: oldProgram });
  expect(calls().at(-1)?.args).toEqual(["--device", "111", "otp", "swap", "--force"]);
});

test("swap presses does nothing when declined", async () => {
  writeDevices([device("111", { slots: { 1: oldProgram, 2: null } })]);
  const flow = swapPresses();
  await until("long press (slot 2): empty");
  await pick("swap the short and long press on");
  await until("cancelled, nothing was swapped.");
  await finish(flow);
  expect(readDevices()[0]?.slots).toEqual({ 1: oldProgram, 2: null });
  expect(calls().some(({ args }) => args.includes("swap"))).toBe(false);
});

test("swap presses turns otp back on first and leaves a key alone when that is declined", async () => {
  writeDevices([device("111", { otp: "Disabled", slots: { 1: oldProgram, 2: null } })]);
  const flow = swapPresses();
  await pick("turn otp back on?", 1);
  await until("serial 111: otp is still off.");
  await finish(flow);
  expect(readDevices()[0]?.slots).toEqual({ 1: oldProgram, 2: null });
  expect(calls().some(({ args }) => args.includes("swap"))).toBe(false);
});

test("all mode distinguishes empty, programmed, OTP off and unsupported keys", async () => {
  seed();
  writeDevices([
    device(),
    device("222", { slots: { 1: oldProgram, 2: oldProgram } }),
    device("333", { otp: "Disabled", slots: { 1: oldProgram, 2: null } }),
    device("444", { model: "Security Key NFC", otp: "Not available" }),
  ]);
  const flow = programMany();
  await pick("how");
  await pick("which profile");
  const confirm = await until("overwrite the short press as listed above on all 4 keys?");
  expect(confirm).toContain("serial 222 already has something on it.");
  await pick("overwrite the short press as listed above", 1);
  await pick("turn otp back on?");
  await pick("overwrite the short press (programmed) on YubiKey 5 NFC (5.4.3), serial 333?");
  const result = await until("2 failed keys need redoing before handover.");
  expect(result).toContain("programmed: 2");
  expect(result).toContain("cancelled, nothing was written.");
  expect(result).toContain("this model can't store a static password.");
  await finish(flow);
  expect(["111", "222", "333", "444"].map((serial) => touch(serial, 1))).toEqual([password, password, "old\r", ""]);
  expect(touch("222", 2)).toBe("old\r");
});

async function startSwap(overwriteAll = false, plugged = false) {
  seed();
  if (!plugged) writeDevices([]);
  const flow = programMany(20);
  await pick("how", 1);
  await pick("which profile");
  await pick("overwrite it without asking?", overwriteAll ? 1 : 0);
  if (!plugged) {
    await until("plug in the next key. esc finishes.");
    while (!existsSync(join(dir, "calls.log"))) await Bun.sleep(10);
    await Bun.sleep(100);
  }
  return { flow };
}

function bells() {
  const stdout = process.stdout as { isTTY?: boolean };
  const was = stdout.isTTY;
  stdout.isTTY = true;
  const write = spyOn(process.stdout, "write").mockImplementation(() => true);
  return {
    count: () => write.mock.calls.filter(([c]) => c === "\x07").length,
    restore() {
      write.mockRestore();
      stdout.isTTY = was;
    },
  };
}

const written = () => calls().filter(({ args }) => args.includes("static")).map(({ args }) => args[1]);

test("swap mode writes each key as it is plugged in, rings once, and skips a done key", async () => {
  const bell = bells();
  try {
    const { flow } = await startSwap();
    writeDevices([device("111")]);
    await pick("test the key now?", 1);
    await until("serial 111 done, unplug it.");
    expect(bell.count()).toBe(1);
    const first = { ...device("111"), plugged: false };
    writeDevices([first]);
    await until("1 done. plug in the next key. esc finishes.");
    writeDevices([first, device("222")]);
    await pick("test the key now?", 1);
    await until("serial 222 done, unplug it.");
    expect(bell.count()).toBe(2);

    writeDevices([{ ...first, plugged: true }]);
    await until("serial 111 is already done. swap in the next one.");
    await Bun.sleep(100);
    expect((await frame()).split("serial 111 is already done").length).toBe(2);

    input.pressEscape();
    await Bun.sleep(200);
    expect(await until("programmed: 2")).toMatch(/serial 111; .*serial 222/);
    await finish(flow);
    expect(written()).toEqual(["111", "222"]);
  } finally {
    bell.restore();
  }
});

test("swap mode asks before an overwrite and says untargetable situations once", async () => {
  const { flow } = await startSwap();
  writeDevices([device("333", { slots: { 1: oldProgram, 2: null } })]);
  await pick("serial 333 already has something on it. overwrite it?", 1);
  await pick("test the key now?", 1);
  await until("serial 333 done, unplug it.");
  writeDevices([device("333", { plugged: false }), device(null)]);
  await until("doesn't report a serial number");
  await Bun.sleep(100);
  expect((await frame()).split("doesn't report a serial number").length).toBe(2);
  writeDevices([device("333", { plugged: false })]);
  await until("plug in the next key. esc finishes.");
  input.pressEscape();
  await Bun.sleep(200);
  await until("programmed: 1");
  await finish(flow);
});

test("swap mode overwrites programmed slots without asking when told to once", async () => {
  const { flow } = await startSwap(true);
  writeDevices([device("333", { slots: { 1: oldProgram, 2: null } })]);
  expect(await until("test the key now?")).not.toContain("overwrite it?");
  await pick("test the key now?", 1);
  await until("serial 333 done, unplug it.");
  expect(touch("333", 1)).toBe(password);
  writeDevices([device("333", { plugged: false }), device("444", { slots: { 1: oldProgram, 2: oldProgram } })]);
  expect(await until("test the key now?")).not.toContain("overwrite it?");
  await pick("test the key now?", 1);
  await until("serial 444 done, unplug it.");
  expect(touch("444", 1)).toBe(password);
  input.pressEscape();
  await Bun.sleep(200);
  await until("programmed: 2");
  await finish(flow);
});

test("swap mode still asks per key when the up-front answer is no", async () => {
  const { flow } = await startSwap(false);
  writeDevices([device("333", { slots: { 1: oldProgram, 2: null } })]);
  await until("serial 333 already has something on it. overwrite it?");
  await pick("serial 333 already has something on it. overwrite it?");
  await until("serial 333. esc finishes.");
  expect(touch("333", 1)).toBe("old\r");
  input.pressEscape();
  await Bun.sleep(200);
  await until("programmed: 0");
  await finish(flow);
});

test("escape on the up-front swap question cancels swap mode", async () => {
  seed();
  const flow = programMany(20);
  await pick("how", 1);
  await pick("which profile");
  await until("overwrite it without asking?");
  input.pressEscape();
  await Bun.sleep(200);
  await flow;
});

test("swap mode asks about a key that was already plugged in and leaves it alone on no", async () => {
  writeDevices([device("111")]);
  const { flow } = await startSwap(false, true);
  await until("serial 111 is already plugged in. write it too?");
  await pick("is already plugged in. write it too?");
  await until("serial 111. esc finishes.");
  expect(touch("111", 1)).toBe("");
  writeDevices([device("111", { plugged: false }), device("222")]);
  await pick("test the key now?", 1);
  await until("serial 222 done, unplug it.");
  input.pressEscape();
  await Bun.sleep(200);
  await until("programmed: 1");
  await finish(flow);
  expect(written()).toEqual(["222"]);
});

test("swap mode writes an already plugged in key on yes", async () => {
  writeDevices([device("111")]);
  const { flow } = await startSwap(false, true);
  await pick("is already plugged in. write it too?", 1);
  await pick("test the key now?", 1);
  await until("serial 111 done, unplug it.");
  expect(touch("111", 1)).toBe(password);
  input.pressEscape();
  await Bun.sleep(200);
  await until("programmed: 1");
  await finish(flow);
});

test("swap mode still asks about a key that was plugged in next to another one at the start", async () => {
  writeDevices([device("111"), device("222")]);
  const { flow } = await startSwap(false, true);
  await until("2 keys are plugged in. unplug all but one.");
  writeDevices([device("111", { plugged: false }), device("222")]);
  await pick("serial 222 is already plugged in. write it too?");
  await until("serial 222. esc finishes.");
  expect(touch("222", 1)).toBe("");
  input.pressEscape();
  await Bun.sleep(200);
  await finish(flow);
  expect(written()).toEqual([]);
});

async function startToolsKeyTest(typed: string) {
  seed();
  writeDevices([device("111", { slots: { 1: { text: typed, enter: false }, 2: null } })]);
  const flow = testAKey();
  await pick("which profile");
  await until("short press: touch the key briefly");
  return { flow };
}

function expectNoKeyWrites() {
  expect(calls().some(({ args }) => ["static", "delete", "config"].some((command) => args.includes(command)))).toBe(false);
}

test("test a key points at swapped presses when the short press types the long one", async () => {
  seed({ username: "admin", long: "login" });
  writeDevices([device("111", { slots: { 1: { text: `admin\t${password}`, enter: false }, 2: { text: password, enter: false } } })]);
  const flow = testAKey();
  await pick("which profile");
  await until("short press: touch the key briefly");
  await feedTouch("111", 1);
  expect(await until("short press: doesn't match")).toContain("the presses on this key may be swapped.");
  await pick("try again", 1);
  await until("long press: hold the key about 3 seconds");
  input.pressEscape();
  await finish(flow);
  expectNoKeyWrites();
});

test("test a key matches a correctly programmed key without writing to it", async () => {
  const { flow } = await startToolsKeyTest(password);
  await feedTouch("111", 1);
  expect(await until("short press: matches")).not.toContain(password);
  await finish(flow);
  expectNoKeyWrites();
});

test("test a key reports a different password without writing to the key", async () => {
  const { flow } = await startToolsKeyTest("Sample32!");
  await feedTouch("111", 1);
  const result = await until("short press: doesn't match");
  expect(result).toContain("this key may hold a different profile or other values");
  await pick("try again", 1);
  await finish(flow);
  expect(touch("111", 1)).toBe("Sample32!");
  expectNoKeyWrites();
});

async function startKeyTest() {
  seed();
  const { flow } = await program();
  await pick("test the key now?");
  await until("short press: touch the key briefly");
  return { flow };
}

test("capture explains a same-length mismatch and rejects an extra enter before matching a no-enter touch", async () => {
  const { flow } = await startKeyTest();
  await type("touch the key now", "Sample32!");
  const mismatch = await until("the characters differ. this pc may not be using a us keyboard layout.");
  expect(mismatch).toContain("short press: doesn't match");
  expect(mismatch).not.toContain("Sample32");
  await pick("try again");
  await type("touch the key now", password);
  expect(await until("the characters match, but the key pressed enter at the end.")).not.toContain("short press: matches");
  await pick("try again");
  await until("touch the key now");
  await feedTouch("111", 1);
  expect(await until("short press: matches")).not.toContain(password);
  await finish(flow);
});

test("a wrong press can be skipped and escape discards a partial capture", async () => {
  seed({ username: "admin", long: "login", enter: true });
  const { flow } = await program();
  await pick("test the key now?");
  await until("short press: touch the key briefly");
  await feedTouch("111", 2);
  await until("that looks like the other press.");
  await pick("try again", 1);
  await until("long press: hold the key about 3 seconds");
  await input.typeText("Sample");
  await until("......");
  input.pressEscape();
  const done = await until("done", true);
  expect(done).not.toContain("Sample");
  expect(done).not.toContain("touch the key now");
  expect(done).not.toContain("long press: doesn't match");
  await finish(flow);
});

test.each([false, true])("wipes the selected keys and skips slots already empty, all mode: %s", async (all) => {
  writeDevices([
    device("111", { slots: { 1: oldProgram, 2: null } }),
    device("222", { plugged: all, otp: "Disabled", slots: { 1: oldProgram, 2: null } }),
    device("333", { plugged: all, slots: { 1: null, 2: oldProgram } }),
  ]);
  const flow = wipe();
  await pick("which keys", all ? 1 : 0);
  await pick("wipe both slots on", 1);
  if (all) await pick("turn otp back on?");
  const result = await until("done", true);
  expect(result).toContain("serial 111 wiped");
  if (all) {
    expect(result).toContain("serial 222 wiped");
    expect(result).toContain("serial 333 wiped");
  }
  await finish(flow);
  expect(readDevices().map((key) => key.slots)).toEqual([
    { 1: null, 2: null }, { 1: all ? null : oldProgram, 2: null }, { 1: null, 2: all ? null : oldProgram },
  ]);
  expect(calls().filter(({ args }) => args.includes("delete")).map(({ args }) => [args[1], args.at(-1)])).toEqual(
    all ? [["111", "1"], ["222", "1"], ["333", "2"]] : [["111", "1"]],
  );
});

test("check keys reports slot state and USB OTP and distinguishes missing serials from access denied", async () => {
  writeDevices([device("111", { slots: { 1: oldProgram, 2: null } }), device(null), device("222", { denied: true, model: "YubiKey" })]);
  const flow = checkKeys();
  const result = await until("done", true);
  expect(result).toContain(`YubiKey Manager (ykman) version: 5.9.2 at ${wrapper}`);
  expect(result).toContain("1 key only shows its FIDO side");
  expect(result).toContain("1 key(s) don't report a serial number.");
  expect(result).toContain("otp over usb: on");
  expect(result).toContain("short press (slot 1): programmed");
  expect(result).toContain("long press (slot 2): empty");
  await finish(flow);
});

test("doctor reports valid settings and update cache, and leaves keychain and settings unchanged", async () => {
  seed();
  const cache = join(home, "update-check.json");
  const cached = JSON.stringify({ checkedAt: new Date(2026, 11, 7, 14, 30).getTime(), latest: "0.2.0" });
  writeFileSync(cache, cached);
  const settings = readFileSync(settingsFile(), "utf8");
  const disabled = process.env.KEYSMITH_NO_UPDATE_CHECK;
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  try {
    const flow = mainMenu();
    await pick(menu, 4);
    await pick("tools");
    const report = await until("done", true);
    expect(report).toContain(`ykman: YubiKey Manager (ykman) version: 5.9.2 at ${wrapper}`);
    expect(report).toContain("keychain: write, read and delete work");
    expect(report).toContain("settings: readable (1 profile, 0 skipped)");
    expect(report).toContain("update check: last checked 12-07-2026 14:30 (local), latest release 0.2.0");
    expect(report).toContain("keys plugged in: 1");
    expect(report).toContain("YubiKey 5 NFC (5.4.3), serial 111, otp over usb: on");
    expect([...keychain]).toEqual([[profile.id, password]]);
    expect(readFileSync(cache, "utf8")).toBe(cached);
    expect(readFileSync(settingsFile(), "utf8")).toBe(settings);

    process.env.KEYSMITH_NO_UPDATE_CHECK = "1";
    await pick("done");
    await pick(menu, 4);
    await pick("tools");
    await until("update check: turned off");
    await pick("done");
    await pick(menu, 5);
    await flow;
  } finally {
    if (disabled === undefined) delete process.env.KEYSMITH_NO_UPDATE_CHECK;
    else process.env.KEYSMITH_NO_UPDATE_CHECK = disabled;
  }
});

test("wipe leaves a key with otp off alone when it isn't turned back on", async () => {
  writeDevices([device("111", { otp: "Disabled", slots: { 1: oldProgram, 2: null } })]);
  const flow = wipe();
  await pick("which keys");
  await pick("wipe both slots on", 1);
  await pick("turn otp back on?", 1);
  await until("serial 111: otp is still off.");
  await finish(flow);
  expect(readDevices()[0]?.slots).toEqual({ 1: oldProgram, 2: null });
  expect(calls().some(({ args }) => args.includes("delete"))).toBe(false);
});

test("a press that is left alone doesn't say it presses enter", async () => {
  seed({ enter: true });
  const { flow } = await program();
  const shown = await until("short press: password, then enter");
  expect(shown).toContain("long press: left alone");
  expect(shown).not.toContain("left alone, then enter");
  await pick("test the key now?", 1);
  await finish(flow);
});

test("an empty name or path asks again, and escape still cancels", async () => {
  const importing = importFlow();
  await type("path to the .keysmith file", "");
  await until("it can't be empty.");
  input.pressEscape();
  await Bun.sleep(200);
  await importing;
  const flow = manageProfiles();
  await pick("add a profile");
  await type("profile name", "");
  await until("it can't be empty.");
  await type("profile name", "client a");
  await until("tab shows what you type");
  input.pressEscape();
  await Bun.sleep(200);
  await until("profiles");
  input.pressEscape();
  await Bun.sleep(200);
  await flow;
});

test("a username that leaves no room for the password is refused", async () => {
  const flow = manageProfiles();
  await pick("add a profile");
  await type("profile name", "client a");
  await type("tab shows what you type", "x".repeat(34));
  await type("type it again", "x".repeat(34));
  await type("username (blank for none)", "admin");
  await pick("short press types");
  await pick("long press (hold about 3 seconds) types");
  await pick("press enter after typing");
  await pick("typing speed");
  await until("username, tab and password come to 40 characters");
  input.pressEscape();
  await Bun.sleep(200);
  await until("profiles");
  input.pressEscape();
  await Bun.sleep(200);
  await flow;
});

test("tools reaches doctor, key testing, swap presses and wipe, then returns to the main menu", async () => {
  seed();
  const flow = mainMenu();
  await pick(menu, 4);
  await pick("tools");
  expect(await until("done", true)).toContain("ykman:");
  await pick("done");
  await pick(menu, 4);
  await pick("tools", 1);
  await pick("which profile");
  await until("short press: touch the key briefly");
  input.pressEscape();
  await Bun.sleep(200);
  await pick("done");
  await pick(menu, 4);
  await pick("tools", 2);
  await until("swap the short and long press on");
  input.pressEscape();
  await Bun.sleep(200);
  await pick("done");
  await pick(menu, 4);
  await pick("tools", 3);
  await until("which keys");
  input.pressEscape();
  await Bun.sleep(200);
  await until(menu);
  await pick(menu, 5);
  await flow;
});

test("profiles reaches export and import, and back returns to the main menu", async () => {
  seed();
  const flow = mainMenu();
  await pick(menu, 3);
  await pick("add a profile", 3);
  await until("pick what goes in the file");
  input.pressEscape();
  await Bun.sleep(200);
  await pick("add a profile", 4);
  await until("path to the .keysmith file");
  input.pressEscape();
  await Bun.sleep(200);
  await pick("add a profile", 5);
  await until(menu);
  await pick(menu, 5);
  await flow;
});

test("profile edits preserve the old password or replace it under a fresh ID, and removal clears it", async () => {
  seed();
  const flow = manageProfiles();
  for (const change of [false, true]) {
    await pick("edit a profile", 1);
    await pick("edit which profile");
    await type("profile name", "");
    await type("username (blank for none)", change ? "" : "admin");
    await pick("short press types");
    await pick("long press (hold about 3 seconds) types");
    await pick("press enter after typing");
  await pick("typing speed");
    await pick("change the password too?", change ? 1 : 0);
    if (change) {
      await type("tab shows what you type", "new fixture value");
      await type("type it again", "different value");
      await until("they didn't match, try again.");
      await type("tab shows what you type", "new fixture value");
      await type("type it again", "new fixture value");
    }
    await until("saved client a.");
    const [saved] = loadProfiles().profiles;
    expect(saved?.username).toBe("admin");
    if (change) expect(saved?.id).not.toBe(profile.id);
    else expect(saved?.id).toBe(profile.id);
    expect([...keychain]).toEqual([[saved?.id, change ? "new fixture value" : password]]);
    await pick("done");
  }
  await pick("remove a profile", 2);
  await pick("remove which profile");
  await pick("remove client a?", 1);
  await until("removed client a.");
  expect(loadProfiles().profiles).toEqual([]);
  expect(keychain.size).toBe(0);
  await pick("done");
  await until("no profiles yet.");
  input.pressEscape();
  await flow;
});

test("cleaning skipped entries preserves the valid profile and its password", async () => {
  seed();
  writeFileSync(settingsFile(), JSON.stringify({ version: 1, profiles: [profile, null] }));
  const flow = mainMenu();
  expect(await until("skipped 1 invalid profile entry. see profiles.")).not.toContain("import a shared file");
  await pick(menu, 3);
  expect(await until("remove skipped entries")).toContain("skipped entry 2: not a profile");
  await pick("remove skipped entries", 3);
  await pick("remove the skipped entries from settings.json?", 1);
  expect(await until("edit a profile")).not.toContain("remove skipped entries");
  expect(loadProfiles()).toEqual({ profiles: [profile], skipped: [] });
  expect(keychain.get(profile.id)).toBe(password);
  input.pressEscape();
  await pick(menu, 5);
  await flow;
});

test("encrypted export round trips through a file and import can skip or replace a clash", async () => {
  seed();
  const path = join(dir, "new folder", "team profiles.keysmith");
  const exporting = exportFlow();
  await pick("pick what goes in the file", 1);
  await until("export 0 profile(s)");
  await pick("pick what goes in the file", 1);
  await pick("export 1 profile(s)");
  await until("save to");
  input.pressKey("end");
  input.pressKey("u", { ctrl: true });
  await type("save to", `"${path}"`);
  await type("tab shows what you type", "too short");
  await until("it needs at least 12.");
  await type("tab shows what you type", passphrase);
  await type("type it again", passphrase);
  await until("saved 1 profile(s) to");
  await finish(exporting);
  expect(readFileSync(path, "utf8")).not.toContain(password);

  saveProfiles([]);
  keychain.clear();
  const open = async (phrase = passphrase) => {
    const flow = importFlow();
    await type("path to the .keysmith file", path);
    await until("tab shows what you type");
    // pasted the way notepad copies a whole line
    await input.pasteBracketedText(`${phrase}\r\n`);
    input.pressEnter();
    return { flow };
  };
  const wrong = await open("incorrect passphrase");
  await until("wrong passphrase, or the file was changed.");
  expect(keychain.size).toBe(0);
  expect(loadProfiles().profiles).toEqual([]);
  await type("tab shows what you type", passphrase);
  await pick("import 1 profile(s)?");
  await until("added: client a");
  await finish(wrong.flow);
  const [imported] = loadProfiles().profiles;
  expect(imported).toEqual({ ...profile, id: expect.any(String) });
  expect(keychain.get(imported!.id)).toBe(password);
  keychain.set(imported!.id, "local value");

  const skipping = await open();
  await pick("for profiles you already have");
  await until("skipped: client a");
  await finish(skipping.flow);
  expect(keychain.get(imported!.id)).toBe("local value");

  const replacing = await open();
  await pick("for profiles you already have", 1);
  await until("replaced: client a");
  await finish(replacing.flow);
  expect(keychain.has(imported!.id)).toBe(false);
  expect([...keychain.values()]).toEqual([password]);
}, 15000);

test("import rejects missing and non-keysmith files before asking for a passphrase", async () => {
  const path = join(dir, "missing.keysmith");
  const flow = importFlow();
  await type("path to the .keysmith file", path);
  expect(await until(`couldn't open ${path}`)).toContain("path to the .keysmith file");
  expect(await frame()).not.toContain("tab shows what you type");

  writeFileSync(path, "{}");
  await type("path to the .keysmith file", path);
  expect(await until("that isn't a keysmith export file")).not.toContain("tab shows what you type");
  input.pressEscape();
  await Bun.sleep(200);
  await flow;
});

test("import skips bad profiles and reports when none are valid", async () => {
  const { id, ...shape } = profile;
  const good = { ...shape, pattern: password };
  const bad = { ...good, name: "client b", pattern: "x".repeat(50) };
  const path = join(dir, "invalid.keysmith");
  writeFileSync(path, await encryptExport([bad], passphrase));
  let flow = importFlow();
  await type("path to the .keysmith file", path);
  await type("tab shows what you type", passphrase);
  expect(await until("nothing to import.")).toContain("skipped client b:");
  expect(await frame()).not.toContain("import 0 profile(s)?");
  await finish(flow);
  expect(loadProfiles().profiles).toEqual([]);
  expect(keychain.size).toBe(0);

  writeFileSync(path, await encryptExport([good, bad], passphrase));
  flow = importFlow();
  await type("path to the .keysmith file", path);
  await type("tab shows what you type", passphrase);
  expect(await until("the file has 1 profile(s):")).toContain("skipped client b:");
  await pick("import 1 profile(s)?");
  await until("added: client a");
  await finish(flow);
  expect(loadProfiles().profiles).toEqual([{ ...profile, id: expect.any(String) }]);
  expect([...keychain.values()]).toEqual([password]);
}, 20000);

test("duplicate names in an encrypted file are rejected before changing settings or the keychain", async () => {
  seed();
  const { id, ...shape } = profile;
  const shared = { ...shape, pattern: "different value" };
  const path = join(dir, "duplicate.keysmith");
  writeFileSync(path, await encryptExport([shared, shared], passphrase));
  const flow = importFlow();
  await type("path to the .keysmith file", path);
  await type("tab shows what you type", passphrase);
  await until("the export has two profiles named client a.");
  await finish(flow);
  expect(loadProfiles().profiles).toEqual([profile]);
  expect([...keychain]).toEqual([[id, password]]);
});

test("damaged settings abort the menu without rewriting the file", async () => {
  writeFileSync(settingsFile(), "{ nope");
  const flow = mainMenu();
  await until("looks damaged.");
  await pick("quit");
  await flow;
  expect(readFileSync(settingsFile(), "utf8")).toBe("{ nope");
});

test("the update notice stays under the title when the screen changes", async () => {
  const notice = "keysmith 0.2.0 is out: https://github.com/patrickhere/keysmith/releases/latest";
  ui.notice(notice);
  for (const title of ["first screen", "next screen"]) {
    ui.screen(title);
    const rows = (await frame()).split("\n");
    expect(rows[rows.findIndex((line) => line.includes(title)) + 1]).toContain(notice);
  }
  ui.notice("");
});

test("an update found while the main menu is open shows update now without a key press", async () => {
  seed();
  const flow = mainMenu();
  expect(await until(menu)).not.toContain("update now");
  try {
    setFoundUpdate("0.2.0");
    const shown = await until("update now (0.2.0)");
    expect(shown.indexOf("update now (0.2.0)")).toBeLessThan(shown.indexOf("program a key"));
    await pick(menu, 6);
    await flow;
  } finally {
    setFoundUpdate(null);
  }
});

test("an update found inside a flow leaves that prompt alone and shows on return", async () => {
  seed();
  const flow = mainMenu();
  await pick(menu, 3);
  await until("add a profile");
  try {
    setFoundUpdate("0.2.0");
    await Bun.sleep(100);
    expect(await until("add a profile")).not.toContain("update now");
    await pick("add a profile", 5);
    await until("update now (0.2.0)");
    await pick(menu, 6);
    await flow;
  } finally {
    setFoundUpdate(null);
  }
});

test("update now is first only when a newer version is known, and no goes back to the menu", async () => {
  seed();
  const flow = mainMenu();
  expect(await until(menu)).not.toContain("update now");
  await pick(menu, 5);
  await flow;
  setFoundUpdate("0.2.0");
  try {
    const again = mainMenu(async () => {});
    const shown = await until("update now (0.2.0)");
    expect(shown.indexOf("update now (0.2.0)")).toBeLessThan(shown.indexOf("program a key"));
    await pick(menu);
    await until("keysmith will download 0.2.0 and restart. your profiles stay. continue?");
    await pick("continue?");
    expect(await until("update now (0.2.0)")).toContain(menu);
    await pick(menu);
    await pick("continue?", 1);
    expect(await again).toBe("update");
  } finally {
    setFoundUpdate(null);
  }
});
