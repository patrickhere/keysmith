import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildJob, writeJob, type Job } from "../src/job";
import { loadProfiles, removeSkippedProfiles, saveProfiles, type Profile } from "../src/store";
import { checkFit, checkPattern, checkPresses, fill, isTypeable, placeholders, staticLength } from "../src/text";
import { deleteSlot, enableOtp, findYkman, installPlan, listKeys, otpStatus, parseOtpStatus, parseYkmanMajor, run, slotStatus, swapSlots, YKMAN_TIMEOUT } from "../src/ykman";
import { device, readDevices, touch, writeDevices } from "./devices";
import { fixture } from "./fixtures";

const { calls, close, home, reset, restoreEnv, wrapper } = fixture();
beforeEach(reset);
afterEach(restoreEnv);
afterAll(close);

const profile: Profile = { id: "p1", name: "test", username: "admin", short: "password", long: "login", enter: true, pacing: 0 };

describe("text", () => {
  test("placeholders are found once each, in order", () => {
    expect(placeholders("A{vlan}b{site}c{vlan}")).toEqual(["vlan", "site"]);
    expect(placeholders("nothing here")).toEqual([]);
  });

  test("fill swaps every placeholder", () => {
    expect(fill("Word{vlan}Word{vlan}!", { vlan: "0123" })).toBe("Word0123Word0123!");
  });

  test("fill ignores inherited object keys", () => {
    const values = Object.create(null);
    values.__proto__ = "x1";
    expect(fill("a{__proto__}b{toString}", values)).toBe("ax1b{toString}");
  });

  test("static length ignores placeholders", () => {
    expect(staticLength("Word{vlan}!")).toBe(5);
  });

  test("only printable ascii is typeable", () => {
    expect(isTypeable("Pa$$ w0rd~")).toBe(true);
    expect(isTypeable("café")).toBe(false);
    expect(isTypeable("a\tb")).toBe(false);
  });

  test("pattern and press checks", () => {
    expect(checkPattern("x".repeat(39))).toContain("39 characters");
    expect(checkPattern("ok{vlan}")).toBeNull();
    expect(checkPresses("none", "none", "")).toContain("at least one");
    expect(checkPresses("password", "login", "")).toContain("needs a username");
    expect(checkPresses("password", "login", "admin")).toBeNull();
  });

  test("a login press has to fit the username, tab and password in a slot", () => {
    expect(checkFit("x".repeat(34), "password", "login", "admin")).toContain("40 characters");
    expect(checkFit("x{a}{b}", "password", "login", "x".repeat(35))).toContain("39 characters");
    expect(checkFit("x".repeat(32), "password", "login", "admin")).toBeNull();
    expect(checkFit("x".repeat(38), "password", "none", "admin")).toBeNull();
  });
});

describe("jobs", () => {
  test("short press gets the password, long press gets username tab password", () => {
    const job = buildJob(profile, "Pass{vlan}!", { vlan: "1234" }) as Job;
    expect(job.slots).toEqual(["Pass1234!", "admin\tPass1234!"]);
  });

  test("a slot over 38 characters is refused before anything is written", () => {
    const res = buildJob(profile, "x".repeat(30) + "{v}", { v: "12345678" });
    expect(res).toContain("long press would type 44 characters");
  });

  test("writing sends values on stdin, never as arguments", async () => {
    const job = buildJob(profile, "Pass{vlan}!", { vlan: "1234" }) as Job;
    expect(await writeJob(job, "111")).toBeNull();
    const writes = calls().filter((c) => c.args.includes("static"));
    expect(writes.map((c) => c.args)).toEqual([
      ["--device", "111", "otp", "static", "--force", "--keyboard-layout", "US", "1"],
      ["--device", "111", "otp", "static", "--force", "--keyboard-layout", "US", "2"],
    ]);
    expect(writes.map((c) => c.stdin)).toEqual(["Pass1234!\n", "admin\tPass1234!\n"]);
    expect(JSON.stringify(writes.map((c) => c.args))).not.toContain("Pass1234");
  });

  test("no-enter profiles pass --no-enter, and none slots are skipped", async () => {
    const job = buildJob({ ...profile, long: "none", enter: false }, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toBeNull();
    const writes = calls().filter((c) => c.args.includes("static"));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.args).toContain("--no-enter");
  });

  test("typing speed is set after each write and keeps the enter setting", async () => {
    const job = buildJob({ ...profile, pacing: 40, enter: false }, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toBeNull();
    const steps = calls().map((c) => c.args.slice(2).filter((a) => !["--force", "--keyboard-layout", "US"].includes(a)));
    expect(steps).toEqual([
      ["otp", "static", "--no-enter", "1"],
      ["otp", "settings", "--pacing", "40", "--no-enter", "1"],
      ["otp", "static", "--no-enter", "2"],
      ["otp", "settings", "--pacing", "40", "--no-enter", "2"],
    ]);
    expect(readDevices()[0]!.slots).toEqual({
      1: { text: "abc", enter: false, pacing: 40 },
      2: { text: "admin\tabc", enter: false, pacing: 40 },
    });
    expect(touch("111", 1)).toBe("abc");
  });

  test("enter profiles pass --enter to the settings call", async () => {
    const job = buildJob({ ...profile, long: "none", pacing: 20 }, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toBeNull();
    expect(calls().at(-1)!.args).toEqual(["--device", "111", "otp", "settings", "--force", "--pacing", "20", "--enter", "1"]);
    expect(touch("111", 1)).toBe("abc\r");
  });

  test("pacing 0 makes no settings call", async () => {
    const job = buildJob(profile, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toBeNull();
    expect(calls().some((c) => c.args.includes("settings"))).toBe(false);
  });

  test("a failed settings call keeps the written press and asks for recovery", async () => {
    writeDevices([device("111", { failSettings: true })]);
    const job = buildJob({ ...profile, pacing: 20 }, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toEqual({
      message: expect.stringContaining("the short press was written but its typing speed couldn't be set: "),
      recover: true,
    });
    expect(touch("111", 1)).toBe("abc\r");
    expect(touch("111", 2)).toBe("");
  });

  test("a failed long press says the short press was already written", async () => {
    writeDevices([device("111", { failSlot: 2 })]);
    const job = buildJob(profile, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toEqual({
      message: expect.stringContaining("short press was written but the long press failed"),
      recover: true,
    });
    expect(touch("111", 1)).toBe("abc\r");
    expect(touch("111", 2)).toBe("");
  });

  test("a timeout on the first press still needs recovery", async () => {
    const job = buildJob(profile, "abc", {}) as Job;
    expect(await writeJob(job, "111", async () => YKMAN_TIMEOUT)).toEqual({
      message: `the short press failed: ${YKMAN_TIMEOUT}`,
      recover: true,
    });
  });
});

describe("ykman", () => {
  test("parses the major version from ykman version output", () => {
    expect(parseYkmanMajor("YubiKey Manager (ykman) version: 5.9.2")).toBe(5);
    expect(parseYkmanMajor("ykman 6.0.0-beta.0")).toBe(6);
    expect(parseYkmanMajor("garbage")).toBeNull();
  });

  test("lists keys and counts ones without a serial", async () => {
    writeDevices([device(), device("222"), device(null)]);
    expect(await listKeys()).toEqual({
      keys: [
        { serial: "111", model: "YubiKey 5 NFC (5.4.3)" },
        { serial: "222", model: "YubiKey 5 NFC (5.4.3)" },
      ],
      total: 3,
      denied: 0,
    });
  });

  test("counts FIDO-only access denied lines separately", async () => {
    writeDevices([device(), device("222", { model: "YubiKey", denied: true }), device(null)]);
    expect(await listKeys()).toEqual({
      keys: [{ serial: "111", model: "YubiKey 5 NFC (5.4.3)" }],
      total: 3,
      denied: 1,
    });
  });

  test("reads slot status", async () => {
    writeDevices([device("111", { slots: { 1: { text: "old", enter: true }, 2: null } })]);
    expect(await slotStatus("111")).toEqual(["programmed", "empty"]);
  });

  test("reads USB OTP separately from NFC and reports unknown when missing", () => {
    const info = [
      "Device type: YubiKey 5 NFC",
      "Serial number: 111",
      "Firmware version: 5.4.3",
      "Form factor: Keychain (USB-A)",
      "Enabled USB interfaces: FIDO, CCID",
      "NFC transport is enabled",
      "",
      "Applications\tUSB          \tNFC",
      "Yubico OTP  \tDisabled     \tEnabled",
      "FIDO U2F    \tEnabled      \tEnabled",
      "FIDO2       \tEnabled      \tEnabled",
      "OATH        \tEnabled      \tEnabled",
      "PIV         \tEnabled      \tEnabled",
      "OpenPGP     \tEnabled      \tEnabled",
      "YubiHSM Auth\tNot available\tNot available",
    ].join("\r\n");
    expect(parseOtpStatus(info)).toBe("disabled");
    expect(parseOtpStatus(info.replace("Disabled     \tEnabled", "Not available\tEnabled"))).toBe("unsupported");
    expect(parseOtpStatus(info.replace("Disabled     \tEnabled", "Enabled      \tDisabled").replace("FIDO, CCID", "OTP, FIDO, CCID"))).toBe("enabled");
    expect(parseOtpStatus(info.replace(/^Yubico OTP.*\r\n/m, ""))).toBe("unknown");
    expect(parseOtpStatus("Applications\r\nYubico OTP  \tDisabled")).toBe("disabled");
    expect(parseOtpStatus("Enabled USB interfaces: OTP, FIDO, CCID")).toBe("enabled");
  });

  test("enables USB OTP and checks the key is back before returning", async () => {
    writeDevices([device("111", { otp: "Disabled" })]);
    expect(await otpStatus("111")).toBe("disabled");
    expect(await enableOtp("111")).toEqual({ status: "enabled" });
    expect(await otpStatus("111")).toBe("enabled");
    expect(calls().map((c) => c.args)).toEqual([
      ["--device", "111", "info"],
      ["--device", "111", "config", "usb", "--enable", "OTP", "--force"],
      ["list"],
      ["--device", "111", "info"],
      ["--device", "111", "info"],
    ]);
  });

  test("distinguishes locked config and accepts the correct lock code", async () => {
    writeDevices([device("111", { otp: "Disabled", lockCode: "0123456789abcdef0123456789abcdef" })]);
    expect(await otpStatus("111")).toBe("disabled");
    expect(await enableOtp("111")).toEqual({ status: "locked" });
    expect(await enableOtp("111", "99999999999999999999999999999999")).toEqual({ status: "wrong-code" });
    expect(await enableOtp("111", "0123456789abcdef0123456789abcdef")).toEqual({ status: "enabled" });
    expect(await otpStatus("111")).toBe("enabled");
  });

  test("delete uses --force", async () => {
    expect(await deleteSlot("111", 2)).toBeNull();
    expect(calls()[0]!.args).toEqual(["--device", "111", "otp", "delete", "--force", "2"]);
  });

  test("redacts repeated secrets in both streams and ignores empty redactions", async () => {
    expect(await run(["echo"], "fixture phrase:fixture phrase\n", ["", "fixture phrase"])).toEqual({
      code: 0, out: "****:****", err: "****:****",
    });
  });

  test("kills a sleeping ykman and reports the timeout", async () => {
    expect(await run(["sleep"], undefined, [], 800)).toEqual({ code: 1, out: "", err: YKMAN_TIMEOUT });
    expect(calls()[0]?.args).toEqual(["sleep"]);
  });

  test("a ykman killed by something else is not reported as a timeout", async () => {
    expect(await run(["crash"])).toEqual({ code: 1, out: "", err: "ykman stopped unexpectedly (SIGKILL)." });
  });

  test("findYkman prefers the override to a real PATH match", () => {
    const { PATH, KEYSMITH_YKMAN } = process.env;
    try {
      process.env.PATH = join(wrapper, "..");
      process.env.KEYSMITH_YKMAN = "/explicit/ykman";
      expect(findYkman()).toBe("/explicit/ykman");
      delete process.env.KEYSMITH_YKMAN;
      expect(findYkman()).toBe(wrapper);
    } finally {
      process.env.PATH = PATH;
      if (KEYSMITH_YKMAN !== undefined) process.env.KEYSMITH_YKMAN = KEYSMITH_YKMAN;
      else delete process.env.KEYSMITH_YKMAN;
    }
  });

  test("findYkman falls back to the user's pipx bin directory", () => {
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "ykman"), "");
    const source = `import { findYkman } from "./src/ykman"; console.log(findYkman())`;
    const result = Bun.spawnSync([process.execPath, "-e", source], {
      env: { ...process.env, HOME: home, PATH: home, KEYSMITH_YKMAN: undefined },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe(join(bin, "ykman"));
  });

  test("install plans choose the platform's package manager and pin ykman where supported", () => {
    const which = spyOn(Bun, "which").mockImplementation((tool) => `/tools/${tool}`);
    try {
      expect(installPlan("win32").command).toEqual([
        "winget", "install", "--id", "Yubico.YubiKeyManagerCLI", "-e", "--version", "5.9.2",
        "--accept-package-agreements", "--accept-source-agreements",
      ]);
      expect(installPlan("darwin").command).toEqual(["/tools/brew", "install", "ykman"]);
      expect(installPlan("linux").command).toEqual(["/tools/pipx", "install", "yubikey-manager==5.9.2"]);
      which.mockReturnValue(null);
      expect(installPlan("win32")).toMatchObject({ command: null, manual: expect.stringContaining("5.9.2 .msi") });
      expect(installPlan("linux")).toEqual({ command: null, manual: 'run: pipx install "yubikey-manager==5.9.2"' });
      expect(installPlan("darwin").manual).toContain("5.9.2 .pkg");
    } finally {
      which.mockRestore();
    }
  });
});

describe("virtual ykman contract", () => {
  test("lists by serial, errors on ambiguous targeting, and accepts the long device option after the command", async () => {
    writeDevices([device(), device("222"), device(null, { model: "YubiKey 4", firmware: "4.3.7" })]);
    expect(await run(["list", "--serials"])).toEqual({ code: 0, out: "111\n222", err: "" });
    const { code, err } = await run(["otp", "info"]);
    expect(code).toBe(1);
    expect(err).toBe([
      "Multiple YubiKeys detected:",
      "- YubiKey 5 NFC (5.4.3) [OTP+FIDO+CCID] Serial: 111",
      "- YubiKey 5 NFC (5.4.3) [OTP+FIDO+CCID] Serial: 222",
      "- YubiKey 4 (4.3.7) [OTP+FIDO+CCID]",
      "ERROR: Use --device SERIAL to specify which one to use.",
    ].join("\n"));
    expect(await run(["otp", "info", "--device", "222"])).toEqual({ code: 0, out: "Slot 1: empty\nSlot 2: empty", err: "" });
    expect((await run(["--device", "999", "info"])).err).toBe(
      "ERROR: Failed connecting to a YubiKey with serial: 999.\nMake sure the application has the required permissions.",
    );
  });

  test("info renders the form factor, a missing serial, and the separate USB and NFC capability columns", async () => {
    writeDevices([device(null, { formFactor: "Keychain (USB-C)", otp: "Disabled" })]);
    expect(await run(["info"])).toEqual({
      code: 0,
      out: [
        "Device type: YubiKey 5 NFC",
        "Firmware version: 5.4.3",
        "Form factor: Keychain (USB-C)",
        "Enabled USB interfaces: FIDO, CCID",
        "NFC transport is enabled",
        "",
        "Applications\tUSB     \tNFC    ",
        "Yubico OTP  \tDisabled\tEnabled",
        "FIDO U2F    \tEnabled \tEnabled",
        "FIDO2       \tEnabled \tEnabled",
        "OATH        \tEnabled \tEnabled",
        "PIV         \tEnabled \tEnabled",
        "OpenPGP     \tEnabled \tEnabled",
        "YubiHSM Auth\tEnabled \tEnabled",
      ].join("\n"),
      err: "",
    });
  });

  test("static accepts tabs and printable US characters, applies enter flags, and leaves other devices alone", async () => {
    writeDevices([device(), device("222")]);
    const text = "a\t!\"# $%&'()*+,-./:;<=>?@[\\]^_`{|}~9Z";
    const result = await run(["--device", "222", "otp", "static", "--force", "--keyboard-layout", "US", "--no-enter", "1"], text + "\n");
    expect(result).toEqual({ code: 0, out: "Static password stored in slot 1.", err: "" });
    expect(touch("222", 1)).toBe(text);
    expect(touch("111", 1)).toBe("");
    expect((await run(["--device", "222", "otp", "delete", "--force", "1"])).out).toBe("Configuration slot 1 deleted.");
    expect(touch("222", 1)).toBe("");
  });

  test("static uses the source's distinct positional, stdin, and scancode errors", async () => {
    const command = ["otp", "static", "--force", "--keyboard-layout", "US", "1"];
    const over = "x".repeat(39);
    expect(await run([...command, over])).toEqual({
      code: 1, out: "", err: "ERROR: Password too long (maximum length is 38 characters).",
    });
    expect(await run(command, over + "\n")).toEqual({ code: 1, out: "", err: "ERROR: Password is too long" });
    expect(await run(command, "café\n")).toEqual({ code: 1, out: "", err: "ERROR: Unsupported character: é" });
    expect(touch("111", 1)).toBe("");
    expect((await run(command, over.slice(1) + "\n")).code).toBe(0);
    expect(touch("111", 1)).toBe(over.slice(1) + "\r");
  });

  test("unforced overwrite and delete require confirmation and preserve data on abort", async () => {
    const command = ["otp", "static", "--keyboard-layout", "US", "1"];
    await run(command, "old\n");
    expect(await run(command, "new\nn\n")).toEqual({
      code: 1, out: "", err: "Slot 1 is already configured. Overwrite configuration? [y/N]:Aborted!",
    });
    expect(touch("111", 1)).toBe("old\r");
    expect((await run(["otp", "delete", "2"])).err).toBe("ERROR: Not possible to delete an empty slot.");
    expect((await run(["otp", "delete", "1"], "yes\n")).out).toBe("Configuration slot 1 deleted.");
    expect(touch("111", 1)).toBe("");
  });

  test("USB config prints reboot only when interfaces change and persists OTP only after a valid lock code", async () => {
    const lock = "0123456789abcdef0123456789abcdef";
    writeDevices([device("111", { otp: "Disabled", lockCode: lock })]);
    const command = ["config", "usb", "--enable", "OTP", "--force"];
    const changes = "USB configuration changes:\n  Enable Yubico OTP";
    const reboot = `${changes}\n  The YubiKey will reboot`;
    expect(await run(command)).toEqual({
      code: 1, out: reboot, err: "ERROR: Configuration is locked - supply the --lock-code option.",
    });
    expect((await run([...command, "--lock-code", "invalid"])).err).toBe("ERROR: Lock code has the wrong format.");
    expect((await run([...command, "--lock-code", "f".repeat(32)])).err).toBe("ERROR: Failed to configure USB applications.");
    expect(await otpStatus("111")).toBe("disabled");
    expect(await run([...command, "--lock-code", lock])).toEqual({
      code: 0, out: `${reboot}\nUSB application configuration updated.`, err: "",
    });
    expect((await run([...command, "--lock-code", lock])).out).toBe(`${changes}\nUSB application configuration updated.`);
    expect(await otpStatus("111")).toBe("enabled");
  });
});

describe("virtual ykman settings and swap", () => {
  test("settings changes enter and pacing but keeps the secret, and refuses an empty slot", async () => {
    expect((await run(["otp", "settings", "--force", "--pacing", "20", "1"])).err).toBe("ERROR: Not possible to update settings on an empty slot.");
    await run(["otp", "static", "--force", "--keyboard-layout", "US", "1"], "abc\n");
    expect(await run(["otp", "settings", "--force", "--pacing", "60", "--no-enter", "1"])).toEqual({ code: 0, out: "Settings for slot 1 updated.", err: "" });
    expect(readDevices()[0]!.slots[1]).toEqual({ text: "abc", enter: false, pacing: 60 });
    expect((await run(["otp", "settings", "--force", "--pacing", "30", "1"])).code).toBe(1);
  });

  test("swap exchanges the slots with their settings", async () => {
    const one = { text: "one", enter: true, pacing: 20 };
    writeDevices([device("111", { slots: { 1: one, 2: null } })]);
    expect(await swapSlots("111")).toBeNull();
    expect(readDevices()[0]!.slots).toEqual({ 1: null, 2: one });
    expect(calls().at(-1)!.args).toEqual(["--device", "111", "otp", "swap", "--force"]);
  });
});

describe("store", () => {
  test("profiles round trip and nothing secret is in the file", () => {
    saveProfiles([profile]);
    expect(loadProfiles()).toEqual({ profiles: [profile], skipped: [] });
    const raw = readFileSync(join(home, "settings.json"), "utf8");
    expect(raw).not.toContain("secret");
  });

  test("skips a bad entry and keeps it until cleanup is requested", () => {
    const path = join(home, "settings.json");
    const bad = { ...profile, id: "bad", name: "broken", short: "invalid" };
    const good = { ...profile, extra: "keep this on cleanup" };
    const settings = { version: 1, extra: "keep this too", profiles: [good, bad] };
    writeFileSync(path, JSON.stringify(settings));
    expect(loadProfiles()).toEqual({ profiles: [profile], skipped: ["entry 2: bad press setting in broken"] });

    const updated = { ...profile, name: "updated" };
    saveProfiles([updated]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ...settings, profiles: [updated, bad] });

    writeFileSync(path, JSON.stringify(settings));
    removeSkippedProfiles();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ...settings, profiles: [good] });
    expect(loadProfiles()).toEqual({ profiles: [profile], skipped: [] });
  });

  test("a settings file without typing speed loads as 0 and a bad value is skipped", () => {
    const { pacing: _, ...old } = profile;
    writeFileSync(join(home, "settings.json"), JSON.stringify({ version: 1, profiles: [old, { ...old, id: "p2", name: "slow", pacing: 30 }, { ...old, id: "p3", name: "fast", pacing: 60 }] }));
    const { profiles, skipped } = loadProfiles();
    expect(profiles.map((p) => [p.name, p.pacing])).toEqual([["test", 0], ["fast", 60]]);
    expect(skipped).toEqual(["entry 2: bad typing speed in slow"]);
  });

  test("a damaged file is reported, not silently reset", () => {
    writeFileSync(join(home, "settings.json"), "{ nope");
    expect(() => loadProfiles()).toThrow("looks damaged");
  });
});
