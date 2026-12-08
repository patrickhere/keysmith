import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDetached } from "../../src/update";

// the updater window has to survive keysmith exiting right after it starts it
if (process.argv[2] === "child") {
  const script = `Start-Sleep -Seconds 3; Set-Content -LiteralPath '${process.argv[3]}' ok`;
  startDetached(["cmd.exe", "/c", "start", "keysmith update", "powershell.exe", "-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]);
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "keysmith-detached-"));
const marker = join(dir, "marker");
try {
  const parent = Bun.spawnSync([process.execPath, import.meta.path, "child", marker]);
  assert.equal(parent.exitCode, 0, parent.stderr.toString());
  const deadline = Date.now() + 30_000;
  while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(250);
  assert.ok(existsSync(marker), "the detached updater should still run after its parent exits");
  console.log("detached launch passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
