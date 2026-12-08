import { expect, test } from "bun:test";
import { decryptExport, encryptExport, type SharedProfile } from "../src/share";

const shared: SharedProfile[] = [
  { name: "client a", username: "admin", short: "password", long: "login", enter: true, pacing: 0, pattern: "Word{vlan}Word!" },
];

test("export round trips with the right passphrase", async () => {
  const file = await encryptExport(shared, "correct horse battery");
  expect(file).not.toContain("Word{vlan}");
  expect(await decryptExport(file, "correct horse battery")).toEqual(shared);
});

test("a wrong passphrase is refused", async () => {
  const file = await encryptExport(shared, "correct horse battery");
  await expect(decryptExport(file, "wrong horse battery")).rejects.toThrow("wrong passphrase");
});

test("a tampered file is refused", async () => {
  const parsed = JSON.parse(await encryptExport(shared, "correct horse battery"));
  const blob = Buffer.from(parsed.data, "base64");
  blob[0] ^= 1;
  parsed.data = blob.toString("base64");
  await expect(decryptExport(JSON.stringify(parsed), "correct horse battery")).rejects.toThrow("wrong passphrase");
});

test("absurd scrypt settings are refused instead of eating memory", async () => {
  const parsed = JSON.parse(await encryptExport(shared, "correct horse battery"));
  parsed.kdf.N = 2 ** 20;
  await expect(decryptExport(JSON.stringify(parsed), "correct horse battery")).rejects.toThrow("doesn't accept");
});

test("bad profiles are skipped with reasons and the rest import", async () => {
  const file = await encryptExport([
    shared[0]!,
    { ...shared[0]!, name: "client b", pattern: "x".repeat(50) },
    { ...shared[0]!, name: "client c", pattern: "bad\npassword" },
  ], "correct horse battery");
  const skipped: string[] = [];
  expect(await decryptExport(file, "correct horse battery", skipped)).toEqual(shared);
  expect(skipped).toEqual([
    expect.stringMatching(/^client b: .*50 characters/),
    expect.stringMatching(/^client c: only regular keyboard characters/),
  ]);
});

test("an export with only bad profiles returns nothing to import", async () => {
  const bad = await encryptExport([{ ...shared[0]!, pattern: "x".repeat(50) }], "correct horse battery");
  const skipped: string[] = [];
  expect(await decryptExport(bad, "correct horse battery", skipped)).toEqual([]);
  expect(skipped).toEqual([expect.stringMatching(/^client a: .*50 characters/)]);
});

test("a login press that can't fit its username is skipped", async () => {
  const bad = await encryptExport([{ ...shared[0]!, pattern: "x".repeat(34) }], "correct horse battery");
  const skipped: string[] = [];
  expect(await decryptExport(bad, "correct horse battery", skipped)).toEqual([]);
  expect(skipped).toEqual(["client a: username, tab and password come to 40 characters before any values are filled in. a slot holds 38."]);
});

test("damaged base64 and a short iv are refused before any key work", async () => {
  const parsed = JSON.parse(await encryptExport(shared, "correct horse battery"));
  await expect(decryptExport(JSON.stringify({ ...parsed, data: "not base64!" }), "x")).rejects.toThrow("damaged");
  await expect(decryptExport(JSON.stringify({ ...parsed, cipher: { ...parsed.cipher, iv: "AAAA" } }), "x")).rejects.toThrow("damaged");
});

test("two profiles with the same name are refused", async () => {
  const file = await encryptExport([shared[0]!, shared[0]!], "correct horse battery");
  await expect(decryptExport(file, "correct horse battery")).rejects.toThrow("two profiles named client a");
});

test("an export from before typing speed existed imports with 0, and a bad speed is skipped", async () => {
  const { pacing: _, ...old } = shared[0]!;
  const file = await encryptExport([old as SharedProfile], "correct horse battery");
  expect(await decryptExport(file, "correct horse battery")).toEqual(shared);
  const bad = await encryptExport([{ ...shared[0]!, pacing: 30 as 0 }], "correct horse battery");
  const skipped: string[] = [];
  expect(await decryptExport(bad, "correct horse battery", skipped)).toEqual([]);
  expect(skipped).toEqual([`${shared[0]!.name}: bad typing speed.`]);
});

test("typing speed survives an export round trip", async () => {
  const slow = [{ ...shared[0]!, pacing: 40 as const }];
  expect(await decryptExport(await encryptExport(slow, "correct horse battery"), "correct horse battery")).toEqual(slow);
});
