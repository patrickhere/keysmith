import { randomUUID } from "node:crypto";

const entry = { service: "keysmith-ci", name: randomUUID() };
const value = randomUUID();

try {
  await Bun.secrets.set({ ...entry, value, persist: "local" });
  try {
    if ((await Bun.secrets.get(entry)) !== value) throw new Error("saved value didn't match");
  } finally {
    await Bun.secrets.delete(entry);
  }
  if ((await Bun.secrets.get(entry)) !== null) throw new Error("deleted entry is still readable");
} catch (e) {
  console.error(`keychain smoke test failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
