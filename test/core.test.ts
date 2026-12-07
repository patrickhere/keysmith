import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildJob, writeJob, type Job } from "../src/job";
import { loadProfiles, saveProfiles, type Profile } from "../src/store";
import { checkPattern, checkPresses, fill, isTypeable, placeholders, staticLength } from "../src/text";
import { deleteSlot, listKeys, parseYkmanMajor, slotStatus, useYkman } from "../src/ykman";

const dir = mkdtempSync(join(tmpdir(), "keysmith-test-"));
const log = join(dir, "calls.log");
const wrapper = join(dir, "ykman");
writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fake-ykman.ts")}" "$@"\n`);
chmodSync(wrapper, 0o755);
useYkman(wrapper);
process.env.FAKE_YKMAN_LOG = log;
process.env.KEYSMITH_HOME = join(dir, "home");

function calls(): { args: string[]; stdin: string }[] {
  try {
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

const profile: Profile = { id: "p1", name: "test", username: "admin", short: "password", long: "login", enter: true };

beforeEach(() => {
  rmSync(log, { force: true });
  delete process.env.FAKE_YKMAN_FAIL_SLOT;
  process.env.FAKE_YKMAN_KEYS = "111";
});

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

  test("a failed long press says the short press was already written", async () => {
    process.env.FAKE_YKMAN_FAIL_SLOT = "2";
    const job = buildJob(profile, "abc", {}) as Job;
    expect(await writeJob(job, "111")).toContain("short press was written but the long press failed");
  });
});

describe("ykman", () => {
  test("parses the major version from ykman version output", () => {
    expect(parseYkmanMajor("YubiKey Manager (ykman) version: 5.9.2")).toBe(5);
    expect(parseYkmanMajor("ykman 6.0.0-beta.0")).toBe(6);
    expect(parseYkmanMajor("garbage")).toBeNull();
  });

  test("lists keys and counts ones without a serial", async () => {
    process.env.FAKE_YKMAN_KEYS = "111,222,noserial";
    expect(await listKeys()).toEqual({
      keys: [
        { serial: "111", model: "YubiKey 5 NFC (5.4.3)" },
        { serial: "222", model: "YubiKey 5 NFC (5.4.3)" },
      ],
      total: 3,
    });
  });

  test("reads slot status", async () => {
    expect(await slotStatus("111")).toEqual(["programmed", "empty"]);
  });

  test("delete uses --force", async () => {
    expect(await deleteSlot("111", 2)).toBeNull();
    expect(calls()[0]!.args).toEqual(["--device", "111", "otp", "delete", "--force", "2"]);
  });
});

describe("store", () => {
  test("profiles round trip and nothing secret is in the file", () => {
    saveProfiles([profile]);
    expect(loadProfiles()).toEqual([profile]);
    const raw = readFileSync(join(dir, "home", "settings.json"), "utf8");
    expect(raw).not.toContain("secret");
  });

  test("a damaged file is reported, not silently reset", () => {
    writeFileSync(join(dir, "home", "settings.json"), "{ nope");
    expect(() => loadProfiles()).toThrow("looks damaged");
  });
});
