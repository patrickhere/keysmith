import { appendFileSync } from "node:fs";
import { readDevices, writeDevices, type Device, type Slot } from "./devices";

function fail(message: string): never {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function interfaces(key: Device): string[] {
  return key.denied || key.otp === "Not available"
    ? ["FIDO"]
    : [...(key.otp === "Enabled" ? ["OTP"] : []), "FIDO", "CCID"];
}

function describe(key: Device): string {
  return `${key.model} (${key.firmware}) [${interfaces(key).join("+")}]${key.serial ? ` Serial: ${key.serial}` : ""}`;
}

function info(key: Device) {
  console.log(`Device type: ${key.model}`);
  if (key.serial) console.log(`Serial number: ${key.serial}`);
  console.log(`Firmware version: ${key.firmware}`);
  if (key.formFactor) console.log(`Form factor: ${key.formFactor}`);
  console.log(`Enabled USB interfaces: ${interfaces(key).join(", ")}`);
  const nfc = key.model.includes("NFC");
  if (nfc) console.log("NFC transport is enabled");
  if (key.lockCode) console.log("Configured capabilities are protected by a lock code");
  console.log();
  const apps = ["Yubico OTP", "FIDO U2F", "FIDO2", "OATH", "PIV", "OpenPGP", "YubiHSM Auth"];
  const statuses = [
    key.otp, "Enabled", "Enabled",
    ...apps.slice(3).map(() => key.otp === "Not available" ? "Not available" : "Enabled"),
  ];
  const usbWidth = Math.max(...statuses.map((s) => s.length));
  const nfcStatuses = statuses.map((status) => status === "Disabled" ? "Enabled" : status);
  const nfcWidth = Math.max(...nfcStatuses.map((s) => s.length));
  console.log(nfc ? `Applications\t${"USB".padEnd(usbWidth)}\t${"NFC".padEnd(nfcWidth)}` : "Applications");
  for (const [i, app] of apps.entries()) {
    console.log(`${app.padEnd(12)}\t${statuses[i]!.padEnd(usbWidth)}${nfc ? `\t${nfcStatuses[i]}` : ""}`.trimEnd());
  }
}

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(process.env.FAKE_YKMAN_VERSION ?? "YubiKey Manager (ykman) version: 5.9.2");
  process.exit(0);
}

const stdin = (await new Response(Bun.stdin.stream()).text()).replace(/\r\n/g, "\n");
const log = process.env.FAKE_YKMAN_LOG;
if (log) appendFileSync(log, JSON.stringify({ args, stdin }) + "\n");
if (args[0] === "sleep") await Bun.sleep(30_000);
if (args[0] === "crash") process.kill(process.pid, "SIGKILL");
if (args[0] === "echo") {
  console.log(stdin.trimEnd());
  console.error(stdin.trimEnd());
  process.exit(0);
}

const command = [...args];
function option(...names: string[]): string | undefined {
  const index = command.findIndex((arg) => names.includes(arg));
  if (index >= 0) return command.splice(index, 2)[1];
}

function flag(...names: string[]): boolean {
  const index = command.findIndex((arg) => names.includes(arg));
  if (index < 0) return false;
  command.splice(index, 1);
  return true;
}

const serial = option("--device") ?? (command[0] === "-d" ? option("-d") : undefined);
const devices = readDevices();
const attached = devices.filter((key) => key.plugged);
const accessible = attached.filter((key) => !key.denied);
if (command[0] === "list") {
  if (serial) {
    console.error("Usage: ykman [OPTIONS] COMMAND [ARGS]...\nTry 'ykman --help' for help.\n\nError: --device can't be used with this command.");
    process.exit(2);
  }
  if (flag("--serials", "-s")) {
    for (const key of accessible) if (key.serial) console.log(key.serial);
  } else {
    for (const key of accessible) console.log(describe(key));
    for (const key of attached) {
      if (key.denied && !accessible.some((d) => interfaces(d).join("+") === "FIDO")) {
        console.log(`${key.model} [FIDO] <access denied>`);
      }
    }
  }
  process.exit(0);
}

if (!serial && attached.length > 1) {
  console.error("Multiple YubiKeys detected:");
  for (const key of accessible) console.error(`- ${describe(key)}`);
  fail("Use --device SERIAL to specify which one to use.");
}
const key = serial ? accessible.find((d) => d.serial === String(Number(serial))) : attached[0];
if (!key) {
  if (!serial) fail("No YubiKey detected!");
  fail(`Failed connecting to a YubiKey with serial: ${serial}.\nMake sure the application has the required permissions.`);
}
if (key.denied) fail("FIDO access on Windows requires running as Administrator.");

const force = flag("--force", "-f");
const lines = stdin.split("\n");
if (lines.at(-1) === "") lines.pop();
function confirm(label: string) {
  while (true) {
    process.stderr.write(`${label} [y/N]:`);
    process.stdout.write(" ");
    const answer = lines.shift()?.trim().toLowerCase();
    if (answer === "y" || answer === "yes") return;
    if (!answer || answer === "n" || answer === "no") {
      console.error("Aborted!");
      process.exit(1);
    }
    console.error("Error: invalid input");
  }
}

if (command[0] === "info") {
  if (key.infoUnavailable) fail("Failed to connect to YubiKey.");
  info(key);
} else if (command[0] === "config" && command[1] === "usb") {
  const enable = option("--enable", "-e");
  const disable = option("--disable", "-d");
  let code = option("--lock-code", "-l");
  if (Number(key.firmware.split(".")[0]) < 5) {
    fail("Configuring applications is not supported on this YubiKey. Use the `mode` command to configure USB interfaces.");
  }
  if (!enable && !disable) fail("No configuration options chosen.");
  if (enable && disable) fail("Invalid options.");
  if (key.otp === "Not available") fail("Yubico OTP not supported over USB on this YubiKey.");
  if (code && !key.lockCode) fail("Configuration is not locked - remove the --lock-code option.");
  const otp = enable ? "Enabled" : "Disabled";
  console.log(`USB configuration changes:\n  ${enable ? "Enable" : "Disable"} Yubico OTP`);
  if (otp !== key.otp) console.log("  The YubiKey will reboot");
  if (!force) confirm("Proceed?");
  if (key.lockCode && !code) {
    if (force) fail("Configuration is locked - supply the --lock-code option.");
    code = lines.shift();
  }
  if (code && !/^(?:[0-9a-f]{2}\s*){16}$/i.test(code)) fail("Lock code has the wrong format.");
  if (code?.replace(/\s/g, "").toLowerCase() !== key.lockCode?.toLowerCase()) {
    fail("Failed to configure USB applications.");
  }
  key.otp = otp;
  writeDevices(devices);
  console.log("USB application configuration updated.");
} else if (command[0] === "otp") {
  if (key.otp === "Not available") {
    if (serial) fail(`Failed connecting to a YubiKey with serial: ${serial}.\nMake sure the application has the required permissions.`);
    fail("Command requires one of the following USB interfaces to be enabled: 'OTP, CCID'.\n\nUse 'ykman config usb' to set the enabled USB interfaces.");
  }
  if (key.otp === "Disabled") {
    fail("The connection type required for this command is not supported/enabled on the YubiKey.");
  }
  const action = command[1];
  if (action === "info") {
    for (const slot of [1, 2] as const) console.log(`Slot ${slot}: ${key.slots[slot] ? "programmed" : "empty"}`);
    process.exit(0);
  }
  if (action === "swap") {
    if (!force) confirm("Swap the two slots of the YubiKey?");
    [key.slots[1], key.slots[2]] = [key.slots[2], key.slots[1]];
    writeDevices(devices);
    console.log("Slots swapped.");
    process.exit(0);
  }
  const pacing = option("--pacing", "-p");
  const layout = (option("--keyboard-layout", "-k") ?? "MODHEX").toUpperCase();
  const enter = !flag("--no-enter");
  flag("--enter");
  const slot = Number(command[2]) as Slot;
  if (slot !== 1 && slot !== 2) throw new Error("fake ykman expected slot 1 or 2");
  if (action === "static") {
    const password = command[3];
    if (password && [...password].length > 38) fail("Password too long (maximum length is 38 characters).");
    if (!password && !stdin) {
      process.stdout.write(" ");
      console.error("Enter a static password:Aborted!");
      process.exit(1);
    }
    const text = password || lines.shift()!;
    const allowed = layout === "US" ? /^[\x20-\x7e\t\n]$/ : /^[cbdefghijklnrtuv]$/i;
    for (const char of text) if (!allowed.test(char)) fail(`Unsupported character: ${char}`);
    // ykman checks positional length first, but stdin reaches yubikit's scancode check.
    if (text.length > 38) fail("Password is too long");
    if (!force && key.slots[slot]) confirm(`Slot ${slot} is already configured. Overwrite configuration?`);
    if (slot === key.failSlot) {
      fail('Failed to write to the YubiKey. Make sure the device does not have restricted access (see "ykman otp --help" for more info).');
    }
    key.slots[slot] = { text, enter, pacing: 0 };
    writeDevices(devices);
    console.log(`Static password stored in slot ${slot}.`);
  } else if (action === "settings") {
    const program = key.slots[slot];
    if (!program) fail("Not possible to update settings on an empty slot.");
    if (pacing !== undefined && !["0", "20", "40", "60"].includes(pacing)) fail(`Invalid value for '-p' / '--pacing': ${pacing}`);
    if (!force) confirm(`Update the settings for slot ${slot}? All existing settings will be overwritten.`);
    if (key.failSettings) {
      fail('Failed to write to the YubiKey. Make sure the device does not have restricted access (see "ykman otp --help" for more info).');
    }
    key.slots[slot] = { text: program.text, enter, pacing: Number(pacing ?? 0) };
    writeDevices(devices);
    console.log(`Settings for slot ${slot} updated.`);
  } else if (action === "delete") {
    if (!force && !key.slots[slot]) fail("Not possible to delete an empty slot.");
    if (!force) confirm(`Do you really want to delete the configuration of slot ${slot}?`);
    key.slots[slot] = null;
    writeDevices(devices);
    console.log(`Configuration slot ${slot} deleted.`);
  } else {
    throw new Error(`unhandled fake ykman command: ${command.join(" ")}`);
  }
} else {
  throw new Error(`unhandled fake ykman command: ${command.join(" ")}`);
}
