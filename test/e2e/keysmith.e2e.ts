import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { device, readDevices, touch, writeDevices } from "../devices";
import { checkKeychain } from "../../src/store";
import assert from "node:assert/strict";
import { terminalScreen } from "./terminal";

const suffix = process.platform === "win32" ? ".exe" : "";
const platform = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform as "win32" | "darwin" | "linux"];
const binary = resolve(process.argv[2] ?? `dist/keysmith-${platform}-${process.arch}${suffix}`);
const dir = mkdtempSync(join(tmpdir(), "keysmith-e2e-"));
const fake = join(dir, `ykman${suffix}`);
const devices = join(dir, "devices.json");
const home = join(dir, "settings");
const password = `Fixture${crypto.randomUUID().slice(0, 8)}#`;
const username = "field-user";
const down = "\x1b[B";
const enter = "\r";

async function exercise(keychain: boolean) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    KEYSMITH_YKMAN: fake,
    KEYSMITH_HOME: home,
    KEYSMITH_NO_UPDATE_CHECK: "1",
    FAKE_YKMAN_DEVICES: devices,
  };
  delete env.FAKE_YKMAN_LOG;
  delete env.FAKE_YKMAN_VERSION;
  const decoder = new TextDecoder();
  const screen = terminalScreen(120, 40);
  let output = "";
  let exposed = false;
  const proc = Bun.spawn([binary], {
    env,
    terminal: {
      cols: 120,
      rows: 40,
      data: (_, bytes) => {
        const chunk = decoder.decode(bytes, { stream: true });
        output += chunk;
        screen.read(chunk);
        exposed ||= screen.text().includes(password);
      },
    },
    timeout: 45_000,
  });
  const terminal = proc.terminal!;
  const visible = () => stripVTControlCharacters(output);
  async function sendAfter(label: string, keys = "") {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const text = screen.text();
      if (label === "done" ? text.split("\n").includes(label) : text.includes(label)) {
        if (keys) terminal.write(keys);
        return;
      }
      if (proc.exitCode !== null) break;
      await Bun.sleep(20);
    }
    const tail = screen.text().replaceAll(password, "[fixture password]");
    const rawTail = output.replaceAll(password, "[fixture password]").slice(-2000);
    console.error(`raw PTY output (tail): ${JSON.stringify(rawTail)}`);
    throw new Error(`never saw "${label}" (exit ${proc.exitCode}):\n${tail}`);
  }

  try {
    await sendAfter("profiles: 0");
    await sendAfter("what do you want to do", "\x1b[<0;100;20M\x1b[<0;100;20m" + down + enter);
    await sendAfter("profile name");
    terminal.write("\x1b");
    await sendAfter("what do you want to do");
    if (keychain) {
      const exportPath = join(dir, "export", "profiles.keysmith");
      const passphrase = "keysmith e2e export passphrase";
      await sendAfter("what do you want to do", down + enter);
      await sendAfter("profile name", "field profile" + enter);
      await sendAfter("tab shows what you type", password + enter);
      await sendAfter("type it again", password + enter);
      await sendAfter("username (blank for none)", username + enter);
      await sendAfter("short press types", enter);
      await sendAfter("long press (hold about 3 seconds) types", enter);
      await sendAfter("press enter after typing", enter);
      await sendAfter("typing speed", enter);
      await sendAfter("saved field profile.");
      await sendAfter("done", enter);
      async function program() {
        await sendAfter("what do you want to do", enter);
        await sendAfter("which profile", enter);
        await sendAfter("overwrite", down + enter);
        await sendAfter("test the key now?", enter);
        assert.deepEqual(readDevices(devices)[0]?.slots, {
          1: { text: password, enter: true, pacing: 20 },
          2: { text: `${username}\t${password}`, enter: true, pacing: 20 },
        }, "the fake should persist both exact slot values, their enter flags and the typing speed");
        await sendAfter("short press: touch the key briefly", touch("111", 1, devices));
        await sendAfter("short press: matches");
        await sendAfter("long press: hold the key about 3 seconds", touch("111", 2, devices));
        await sendAfter("long press: matches");
        await sendAfter("done", enter);
      }
      await program();

      await sendAfter("what do you want to do", down.repeat(3) + enter);
      await sendAfter("export profiles", down.repeat(3) + enter);
      await sendAfter("export 1 profile(s)", enter);
      await sendAfter("save to", "\x1b[F\x15" + exportPath + enter);
      await sendAfter("tab shows what you type", passphrase + enter);
      await sendAfter("type it again", passphrase + enter);
      await sendAfter("saved 1 profile(s) to");
      assert.ok(await Bun.file(exportPath).exists(), "export should create its parent folder");
      assert.ok(!readFileSync(exportPath, "utf8").includes(password), "the export should not contain the password");
      await sendAfter("done", enter);

      await sendAfter("remove a profile", down.repeat(2) + enter);
      await sendAfter("remove which profile", enter);
      await sendAfter("remove field profile?", down + enter);
      await sendAfter("removed field profile.");
      await sendAfter("done", enter);
      await sendAfter("no profiles yet.");

      await sendAfter("import profiles", down.repeat(2) + enter);
      await sendAfter("path to the .keysmith file", exportPath + enter);
      await sendAfter("tab shows what you type", `\x1b[200~${passphrase}\r\n\x1b[201~\r`);
      await sendAfter("import 1 profile(s)?", enter);
      await sendAfter("added:");
      await sendAfter("done", enter);
      await sendAfter("remove a profile");
      terminal.write("\x1b");
      await program();
    } else {
      await sendAfter("what do you want to do", down.repeat(4) + enter);
      await sendAfter("short press (slot 1): empty");
      await sendAfter("long press (slot 2): empty");
      await sendAfter("done", enter);
    }
    await sendAfter("what do you want to do", down.repeat(keychain ? 5 : 7) + enter);
    assert.equal(await proc.exited, 0, "keysmith should exit normally");
  } finally {
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
    terminal.close();
    assert.ok(!exposed && !output.includes(password) && !visible().includes(password), "the terminal displayed the fixture password");
  }
}

try {
  const built = Bun.spawnSync([
    process.execPath, "build", "--compile", "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv",
    join(import.meta.dir, "../fake-ykman.ts"), "--outfile", fake,
  ], {
    stdout: "inherit", stderr: "inherit",
  });
  assert.equal(built.exitCode, 0, "the fake ykman should compile");
  const version = Bun.spawnSync([fake, "--version"], { env: { ...process.env, PATH: "", FAKE_YKMAN_VERSION: undefined } });
  assert.equal(version.exitCode, 0, version.stderr.toString());
  assert.equal(version.stdout.toString().trim(), "YubiKey Manager (ykman) version: 5.9.2");

  let keychain = true;
  try {
    await checkKeychain();
  } catch (e) {
    if (process.platform !== "linux" || process.env.KEYSMITH_REQUIRE_KEYCHAIN) throw e;
    keychain = false;
    console.log("skip: no working linux secret service. checking the compiled binary and key detection without profile or programming steps.");
  }
  writeDevices([device()], devices);
  await exercise(keychain);
  console.log(keychain ? "binary e2e passed: profile, export/import, restored slot writes and touches, and clean exit" : "binary smoke passed: key detection and clean exit");
} finally {
  try {
    // macos only lets the app that saved a keychain entry delete it
    if (await Bun.file(join(home, "settings.json")).exists()) {
      const purge = Bun.spawnSync([binary, "--purge"], { env: { ...process.env, KEYSMITH_HOME: home } });
      assert.equal(purge.exitCode, 0, purge.stdout.toString() + purge.stderr.toString());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
