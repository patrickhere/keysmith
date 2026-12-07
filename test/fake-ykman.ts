// stands in for ykman in tests. logs every call to $FAKE_YKMAN_LOG as one json line.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const stdin = await new Response(Bun.stdin.stream()).text();
appendFileSync(process.env.FAKE_YKMAN_LOG!, JSON.stringify({ args, stdin }) + "\n");

const keys = (process.env.FAKE_YKMAN_KEYS ?? "").split(",").filter(Boolean);
const failSlot = process.env.FAKE_YKMAN_FAIL_SLOT;
const stateFile = process.env.FAKE_YKMAN_STATE;
const otpFile = process.env.FAKE_YKMAN_OTP_STATE;
const serial = args[1];
const otpMode = process.env.FAKE_YKMAN_OTP;
const enabled = otpFile && existsSync(otpFile) && readFileSync(otpFile, "utf8").split("\n").includes(serial!);
const usb = enabled || !otpMode ? "Enabled" : otpMode === "unsupported" ? "Not available" : "Disabled";

if (args[0] === "--version") {
  console.log(process.env.FAKE_YKMAN_VERSION ?? "YubiKey Manager (ykman) version: 5.9.2");
} else if (args[0] === "list") {
  for (const k of keys) {
    if (k === "noserial") console.log("YubiKey 4 [OTP]");
    else if (k === "denied") console.log("YubiKey 5 NFC [FIDO] <access denied>");
    else console.log(`YubiKey 5 NFC (5.4.3) [OTP+FIDO+CCID] Serial: ${k}`);
  }
} else if (args[2] === "info") {
  if (process.env.FAKE_YKMAN_INFO_UNAVAILABLE) process.exit(1);
  console.log(`Device type: ${otpMode === "unsupported" ? "Security Key NFC" : "YubiKey 5 NFC"}
Serial number: ${serial}
Firmware version: 5.4.3
Form factor: Keychain (USB-A)
Enabled USB interfaces: ${usb === "Enabled" ? "OTP, FIDO, CCID" : otpMode === "unsupported" ? "FIDO" : "FIDO, CCID"}
NFC transport is enabled${otpMode === "locked" ? "\nConfigured capabilities are protected by a lock code" : ""}

Applications\tUSB          \tNFC
Yubico OTP  \t${usb.padEnd(13)}\t${otpMode === "unsupported" ? "Not available" : "Enabled"}
FIDO U2F    \tEnabled      \tEnabled
FIDO2       \tEnabled      \tEnabled`);
} else if (args[2] === "config" && args[3] === "usb" && args.includes("--enable") && args.includes("OTP")) {
  console.log("USB configuration changes:\n  Enable Yubico OTP\n  The YubiKey will reboot");
  if (otpMode === "locked") {
    const code = args[args.indexOf("--lock-code") + 1];
    if (!args.includes("--lock-code")) {
      console.error("ERROR: Configuration is locked - supply the --lock-code option.");
      process.exit(1);
    }
    if (code !== "0123456789abcdef0123456789abcdef") {
      console.error("ERROR: Failed to configure USB applications.");
      process.exit(1);
    }
  }
  if (otpFile) appendFileSync(otpFile, `${serial}\n`);
  console.log("USB application configuration updated.");
} else if (args[2] === "otp" && usb !== "Enabled") {
  console.error("ERROR: The connection type required for this command is not supported/enabled on the YubiKey.");
  process.exit(1);
} else if (args[2] === "otp" && args[3] === "info") {
  const state = stateFile && existsSync(stateFile)
    ? readFileSync(stateFile, "utf8").trim()
    : process.env.FAKE_YKMAN_SLOTS ?? "programmed,empty";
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
