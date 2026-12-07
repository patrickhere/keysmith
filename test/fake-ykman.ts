// stands in for ykman in tests. logs every call to $FAKE_YKMAN_LOG as one json line.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const stdin = await new Response(Bun.stdin.stream()).text();
appendFileSync(process.env.FAKE_YKMAN_LOG!, JSON.stringify({ args, stdin }) + "\n");

const keys = (process.env.FAKE_YKMAN_KEYS ?? "").split(",").filter(Boolean);
const failSlot = process.env.FAKE_YKMAN_FAIL_SLOT;
const stateFile = process.env.FAKE_YKMAN_STATE;

if (args[0] === "--version") {
  console.log(process.env.FAKE_YKMAN_VERSION ?? "YubiKey Manager (ykman) version: 5.9.2");
} else if (args[0] === "list") {
  for (const k of keys) console.log(k === "noserial" ? "YubiKey 4 [OTP]" : `YubiKey 5 NFC (5.4.3) [OTP+FIDO+CCID] Serial: ${k}`);
} else if (args.includes("info")) {
  const state = stateFile && existsSync(stateFile) ? readFileSync(stateFile, "utf8").trim() : "programmed,empty";
  const [a, b] = state.split(",");
  console.log(`Slot 1: ${a}\nSlot 2: ${b}`);
} else if (args.includes("static")) {
  const slot = args[args.length - 1];
  if (slot === failSlot) {
    console.error("Error: Failed to write to the YubiKey. Make sure the device does not have restricted access.");
    process.exit(1);
  }
  const line = stdin.split("\n")[0]!;
  if (line.length > 38) {
    console.error("Error: Password too long");
    process.exit(1);
  }
  console.error(`Programming static password in slot ${slot}...`);
}
