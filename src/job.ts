import type { Profile } from "./store";
import { fill, MAX_SLOT_CHARS, slotText } from "./text";
import { writeStatic } from "./ykman";

export type Job = {
  profile: Profile;
  values: Record<string, string>;
  slots: [string | null, string | null];
};

export function buildJob(profile: Profile, pattern: string, values: Record<string, string>): Job | string {
  const password = fill(pattern, values);
  const slots: [string | null, string | null] = [
    slotText(profile.short, profile.username, password),
    slotText(profile.long, profile.username, password),
  ];
  for (const [i, text] of slots.entries()) {
    if (text !== null && text.length > MAX_SLOT_CHARS) {
      return `the ${i === 0 ? "short" : "long"} press would type ${text.length} characters. a slot holds ${MAX_SLOT_CHARS}.`;
    }
  }
  return { profile, values, slots };
}

export function overwriteText(job: Job): string {
  const parts: string[] = [];
  if (job.slots[0] !== null) parts.push("the short press");
  if (job.slots[1] !== null) parts.push("the long press");
  return parts.join(" and ");
}

export async function writeJob(job: Job, serial: string, write = writeStatic): Promise<string | null> {
  let wrote = false;
  for (const slot of [1, 2] as const) {
    const text = job.slots[slot - 1];
    if (text === null) continue;
    const err = await write(serial, slot, text, job.profile.enter);
    if (err) {
      const which = slot === 1 ? "short press" : "long press";
      return wrote ? `the short press was written but the long press failed: ${err}` : `the ${which} failed: ${err}`;
    }
    wrote = true;
  }
  return null;
}

export function clearJob(job: Job) {
  job.slots = [null, null];
}
