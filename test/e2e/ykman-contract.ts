import assert from "node:assert/strict";
import { parseYkmanMajor } from "../../src/ykman";

function ykman(...args: string[]) {
  const result = Bun.spawnSync(["ykman", ...args]);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString();
}

assert.equal(parseYkmanMajor(ykman("--version")), 5);
for (const [args, flags] of [
  [["otp", "static", "--help"], ["--keyboard-layout", "--no-enter", "--force"]],
  [["otp", "settings", "--help"], ["--pacing", "--enter", "--no-enter", "--force"]],
  [["otp", "swap", "--help"], ["--force"]],
  [["config", "usb", "--help"], ["--enable", "--lock-code", "--force"]],
  [["--help"], ["--device"]],
] as const) {
  const help = ykman(...args);
  for (const flag of flags) assert.ok(help.includes(flag), `ykman ${args.join(" ")} is missing ${flag}`);
}
assert.equal(ykman("list"), "");
console.log("real ykman contract passed");
