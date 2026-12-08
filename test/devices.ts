import { readFileSync, renameSync, writeFileSync } from "node:fs";

export type Slot = 1 | 2;
type Program = { text: string; enter: boolean; pacing?: number };

export type Device = {
  serial: string | null;
  model: string;
  firmware: string;
  formFactor: string;
  otp: "Enabled" | "Disabled" | "Not available";
  lockCode: string | null;
  denied: boolean;
  plugged: boolean;
  slots: Record<Slot, Program | null>;
  failSlot?: Slot;
  failSettings?: boolean;
  infoUnavailable?: boolean;
};

export function device(serial: string | null = "111", overrides: Partial<Device> = {}): Device {
  return {
    serial,
    model: "YubiKey 5 NFC",
    firmware: "5.4.3",
    formFactor: "Keychain (USB-A)",
    otp: "Enabled",
    lockCode: null,
    denied: false,
    plugged: true,
    slots: { 1: null, 2: null },
    ...overrides,
  };
}

export function readDevices(path = process.env.FAKE_YKMAN_DEVICES!): Device[] {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function writeDevices(devices: Device[], path = process.env.FAKE_YKMAN_DEVICES!) {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(devices), { mode: 0o600 });
  renameSync(temp, path);
}

export function touch(serial: string, slot: Slot, path?: string): string {
  const key = readDevices(path).find((d) => d.serial === serial && d.plugged);
  if (!key) throw new Error(`key ${serial} is unplugged`);
  const program = key.slots[slot];
  return key.otp === "Enabled" && program ? program.text + (program.enter ? "\r" : "") : "";
}
