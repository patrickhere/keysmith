import type { Profile } from "./store";
import { fill, MAX_SLOT_CHARS, slotText } from "./text";
import { setPacing, writeStatic, YKMAN_TIMEOUT, type SlotState } from "./ykman";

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

export function overwriteText(job: Job, states?: [SlotState, SlotState]): string {
  const parts: string[] = [];
  for (const [i, text] of job.slots.entries()) {
    if (text !== null) parts.push(`the ${i === 0 ? "short" : "long"} press${states ? ` (${states[i]})` : ""}`);
  }
  return parts.join(" and ");
}

export type WriteFailure = { message: string; recover: boolean };

export async function writeJob(job: Job, serial: string, write = writeStatic, pace = setPacing): Promise<WriteFailure | null> {
  let wrote = false;
  for (const slot of [1, 2] as const) {
    const text = job.slots[slot - 1];
    if (text === null) continue;
    const err = await write(serial, slot, text, job.profile.enter);
    const which = slot === 1 ? "short press" : "long press";
    if (err) {
      return {
        message: wrote ? `the short press was written but the long press failed: ${err}` : `the ${which} failed: ${err}`,
        recover: wrote || err === YKMAN_TIMEOUT,
      };
    }
    wrote = true;
    const { pacing, enter } = job.profile;
    const slow = pacing ? await pace(serial, slot, pacing, enter) : null;
    if (slow) return { message: `the ${which} was written but its typing speed couldn't be set: ${slow}`, recover: true };
  }
  return null;
}

export function clearJob(job: Job) {
  job.slots = [null, null];
}
