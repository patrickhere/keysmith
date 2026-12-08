export const MAX_SLOT_CHARS = 38;

export type PressMode = "password" | "login" | "none";
export const PRESS_MODES: PressMode[] = ["password", "login", "none"];

export type Pacing = 0 | 20 | 40 | 60;
export const PACINGS: Pacing[] = [0, 20, 40, 60];

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

// the key types US keyboard scancodes, so only printable ascii is allowed
export function isTypeable(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

export function placeholders(pattern: string): string[] {
  const names: string[] = [];
  for (const m of pattern.matchAll(PLACEHOLDER)) {
    if (!names.includes(m[1]!)) names.push(m[1]!);
  }
  return names;
}

export function staticLength(pattern: string): number {
  return pattern.replace(PLACEHOLDER, "").length;
}

export function fill(pattern: string, values: Record<string, string>): string {
  return pattern.replace(PLACEHOLDER, (whole, name: string) => (Object.hasOwn(values, name) ? values[name]! : whole));
}

export function slotText(mode: PressMode, username: string, password: string): string | null {
  if (mode === "password") return password;
  if (mode === "login") return `${username}\t${password}`;
  return null;
}

export function pressLabel(mode: PressMode): string {
  if (mode === "password") return "password";
  if (mode === "login") return "username, tab, password";
  return "left alone";
}

export function checkPattern(pattern: string): string | null {
  if (!pattern) return "the password can't be empty.";
  if (!isTypeable(pattern)) return "only regular keyboard characters work (letters, numbers, symbols, space).";
  const len = staticLength(pattern);
  if (len > MAX_SLOT_CHARS) return `that's ${len} characters before any values are filled in. a slot holds ${MAX_SLOT_CHARS}.`;
  return null;
}

export function checkUsername(username: string): string | null {
  if (!isTypeable(username)) return "only regular keyboard characters work in the username.";
  if (username.length >= MAX_SLOT_CHARS) return "that username is too long to fit with a password.";
  return null;
}

export function checkPresses(short: PressMode, long: PressMode, username: string): string | null {
  if (short === "none" && long === "none") return "at least one press has to type something.";
  if ((short === "login" || long === "login") && !username) return "a press that types the username needs a username.";
  return null;
}

export function checkFit(pattern: string, short: PressMode, long: PressMode, username: string): string | null {
  if (short !== "login" && long !== "login") return null;
  const len = username.length + 1 + staticLength(pattern) + (pattern.match(PLACEHOLDER)?.length ?? 0);
  if (len > MAX_SLOT_CHARS) return `username, tab and password come to ${len} characters before any values are filled in. a slot holds ${MAX_SLOT_CHARS}.`;
  return null;
}

export function checkValue(value: string): string | null {
  if (!value) return "it needs a value.";
  if (!isTypeable(value)) return "only regular keyboard characters work.";
  return null;
}
