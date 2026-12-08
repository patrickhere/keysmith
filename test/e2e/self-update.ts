import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanOldExe, installUpdate } from "../../src/update";

// proves the swap works on the real os while the exe being replaced is running
const suffix = process.platform === "win32" ? ".exe" : "";
const platform = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform as "win32" | "darwin" | "linux"];
const binary = resolve(process.argv[2] ?? `dist/keysmith-${platform}-${process.arch}${suffix}`);
const dir = mkdtempSync(join(tmpdir(), "keysmith-update-"));
const exe = join(dir, `keysmith${suffix}`);
const bytes = readFileSync(binary);
const version = Bun.spawnSync([binary, "--version"]).stdout.toString().trim().replace(/^keysmith /, "");
const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const assets = ["keysmith-windows-x64.exe", "keysmith-darwin-arm64", "keysmith-darwin-x64", "keysmith-linux-x64"];
const request = async (url: string) => (url.endsWith("/SHA256SUMS") ? new Response(assets.map((a) => `${hash}  ${a}`).join("\n")) : new Response(bytes));

copyFileSync(binary, exe);
const before = statSync(exe).ino;
// a missing ykman makes windows keysmith wait on "press enter to close", and stdin stays open, so the exe stays running
const running = Bun.spawn([exe], {
  stdin: "pipe",
  stdout: "ignore",
  stderr: "ignore",
  env: { ...process.env, KEYSMITH_YKMAN: join(dir, "missing"), KEYSMITH_HOME: join(dir, "settings"), KEYSMITH_NO_UPDATE_CHECK: "1" },
});
try {
  await Bun.sleep(3000);
  if (process.platform === "win32") assert.equal(running.exitCode, null, "the copy should still be running, holding its exe open");
  await installUpdate(version, undefined, { exe, request });
  assert.ok(!existsSync(`${exe}.new`), "the temp download should be gone");
  if (process.platform === "win32") assert.ok(existsSync(join(dir, "keysmith.old.exe")), "the running exe should have moved aside");
  else assert.notEqual(statSync(exe).ino, before, "the exe should be a new file");
  const check = Bun.spawnSync([exe, "--version"]);
  assert.equal(check.exitCode, 0, check.stderr.toString());
  assert.equal(check.stdout.toString().trim(), `keysmith ${version}`);
  console.log("self update passed");
} finally {
  running.kill();
  await running.exited;
  const deadline = Date.now() + 10_000;
  while (existsSync(join(dir, "keysmith.old.exe")) && Date.now() < deadline) {
    cleanOldExe(exe);
    await Bun.sleep(250);
  }
  rmSync(dir, { recursive: true, force: true });
}
