import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, type PathLike, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdate, cleanOldExe, installUpdate, Refused, updateNotice } from "../src/update";

const day = 24 * 60 * 60 * 1000;
const checkedAt = Date.UTC(2026, 0, 1);
const now = () => checkedAt;
let dir: string;
let cache: string;
let home: string | undefined;
let disabled: string | undefined;

beforeEach(() => {
  home = process.env.KEYSMITH_HOME;
  disabled = process.env.KEYSMITH_NO_UPDATE_CHECK;
  dir = mkdtempSync(join(tmpdir(), "keysmith-update-"));
  cache = join(dir, "update-check.json");
  process.env.KEYSMITH_HOME = dir;
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
});

afterEach(() => {
  if (home === undefined) delete process.env.KEYSMITH_HOME;
  else process.env.KEYSMITH_HOME = home;
  if (disabled === undefined) delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  else process.env.KEYSMITH_NO_UPDATE_CHECK = disabled;
  rmSync(dir, { recursive: true });
});

function releases(...tags: string[]) {
  return mock(async (_url: string, _init: RequestInit) =>
    Response.json(tags.map((tag_name) => ({ tag_name, draft: false }))),
  );
}

test.each([
  ["0.1.0-rc.1", "0.1.0-rc.2"],
  ["0.1.0-rc.2", "0.1.0"],
  ["0.1.0", "0.1.1"],
  ["0.1.0-rc.2", "0.1.0-rc.10"],
  ["0.1.0-2", "0.1.0-rc"],
  ["0.1.0-rc", "0.1.0-rc.1"],
  ["0.1.0-RC", "0.1.0-rc"],
])("orders %s before %s", async (older, newer) => {
  expect(await checkForUpdate(older, releases(`v${newer}`, `v${older}`), now)).toBe(newer);
  expect(await checkForUpdate(newer, releases(), now)).toBeNull();
});

test("stable versions skip prereleases, including a cached prerelease", async () => {
  const request = releases("v0.2.0-rc.1", "v0.1.2", "v0.1.1");
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.2");
  writeFileSync(cache, JSON.stringify({ checkedAt, latest: "0.2.0-rc.1" }));
  expect(await checkForUpdate("0.1.0", request, now)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

test("prerelease versions can see newer prereleases", async () => {
  const request = releases("v0.2.0-rc.2", "v0.1.1", "v0.2.0-rc.10");
  expect(await checkForUpdate("0.1.0-rc.1", request, now)).toBe("0.2.0-rc.10");
});

test("drafts and tags that are not semver are ignored", async () => {
  const request = async () => Response.json([
    { tag_name: "v9.0.0", draft: true },
    { tag_name: "nightly", draft: false },
    { tag_name: "v0.1.1", draft: false },
  ]);
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.1");
});

test("a cache hit within 24 hours makes no request", async () => {
  writeFileSync(cache, JSON.stringify({ checkedAt, latest: "0.1.1" }));
  const request = releases("v0.1.2");
  expect(await checkForUpdate("0.1.0", request, () => checkedAt + day - 1)).toBe("0.1.1");
  expect(request).not.toHaveBeenCalled();
});

test("the first check creates the settings directory", async () => {
  process.env.KEYSMITH_HOME = join(dir, "home");
  expect(await checkForUpdate("0.1.0", releases("v0.1.1"), now)).toBe("0.1.1");
  const file = join(process.env.KEYSMITH_HOME, "update-check.json");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ checkedAt, latest: "0.1.1" });
});

test("an older cache is refreshed with an anonymous request", async () => {
  writeFileSync(cache, JSON.stringify({ checkedAt: checkedAt - day - 1, latest: "0.1.1" }));
  const request = releases("v0.1.2");
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.2");
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe("https://api.github.com/repos/patrickhere/keysmith/releases?per_page=20");
  expect(init.headers).toEqual({ Accept: "application/vnd.github+json", "User-Agent": "keysmith" });
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(readFileSync(cache, "utf8"))).toEqual({ checkedAt, latest: "0.1.2" });
});

test("a damaged cache is ignored", async () => {
  writeFileSync(cache, JSON.stringify({ checkedAt, latest: "not a version" }));
  const request = releases("v0.1.2");
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.2");
  expect(request).toHaveBeenCalledTimes(1);
});

const hour = 60 * 60 * 1000;

test.each([
  ["a network failure", async () => { throw new Error("offline"); }],
  ["a non-200 response", async () => new Response(null, { status: 403 })],
  ["invalid JSON", async () => new Response("bad json")],
])("%s returns null and tries again in an hour", async (_label, request) => {
  expect(await checkForUpdate("0.1.0", request, now)).toBeNull();
  expect(JSON.parse(readFileSync(cache, "utf8"))).toEqual({ checkedAt: checkedAt - day + hour, latest: null });
  const retry = releases("v0.1.1");
  expect(await checkForUpdate("0.1.0", retry, () => checkedAt + hour - 1)).toBeNull();
  expect(retry).not.toHaveBeenCalled();
  expect(await checkForUpdate("0.1.0", retry, () => checkedAt + hour)).toBe("0.1.1");
});

test("a failed check keeps the newer version already known", async () => {
  writeFileSync(cache, JSON.stringify({ checkedAt: checkedAt - day - 1, latest: "0.1.1" }));
  const request = async () => new Response(null, { status: 403 });
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.1");
  expect(JSON.parse(readFileSync(cache, "utf8"))).toEqual({ checkedAt: checkedAt - day + hour, latest: "0.1.1" });
  expect(await checkForUpdate("0.1.0", releases(), () => checkedAt + 1)).toBe("0.1.1");
});

test("a response with no usable releases records the attempt", async () => {
  const request = async () => Response.json([{ tag_name: "v0.1.1" }]);
  expect(await checkForUpdate("0.1.0", request, now)).toBeNull();
  expect(JSON.parse(readFileSync(cache, "utf8"))).toEqual({ checkedAt, latest: null });
  const retry = releases("v0.1.1");
  expect(await checkForUpdate("0.1.0", retry, () => checkedAt + 1)).toBeNull();
  expect(retry).not.toHaveBeenCalled();
});

test("dev skips the check", async () => {
  const request = releases("v0.1.1");
  expect(await checkForUpdate("dev", request, now)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(cache)).toBe(false);
});

test("a non-empty opt-out skips the check and an empty one allows it", async () => {
  process.env.KEYSMITH_NO_UPDATE_CHECK = "0";
  const request = releases("v0.1.1");
  expect(await checkForUpdate("0.1.0", request, now)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(cache)).toBe(false);
  process.env.KEYSMITH_NO_UPDATE_CHECK = "";
  expect(await checkForUpdate("0.1.0", request, now)).toBe("0.1.1");
});

test.each([
  ["win32", "irm https://raw.githubusercontent.com/patrickhere/keysmith/main/install.ps1 | iex"],
  ["linux", "curl -fsSL https://raw.githubusercontent.com/patrickhere/keysmith/main/install.sh | sh"],
  ["darwin", "curl -fsSL https://raw.githubusercontent.com/patrickhere/keysmith/main/install.sh | sh"],
] as const)("notice shows the install command on %s", (platform, command) => {
  expect(updateNotice("0.2.0", platform)).toBe(`keysmith 0.2.0 is out. pick "update now" in the menu, or close keysmith and run: ${command}`);
});

const good = "#!/bin/sh\necho keysmith 0.2.0\n";
const sha = (bytes: string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const base = "https://github.com/patrickhere/keysmith/releases/download/v0.2.0";

function release(asset: string, body: string, sums = `${sha(body)}  ${asset}\n`, status = 200) {
  return mock(async (url: string, _init: RequestInit) => {
    if (url === `${base}/SHA256SUMS`) return new Response(sums);
    if (url === `${base}/${asset}`) return status === 200 ? new Response(body, { headers: { "content-length": String(body.length) } }) : new Response("", { status });
    return new Response("", { status: 404 });
  });
}

function install(name: string) {
  const exe = join(dir, name);
  writeFileSync(exe, "old", { mode: 0o755 });
  return exe;
}

const cases = [
  ["win32", "x64", "keysmith-windows-x64.exe", "keysmith.exe"],
  ["linux", "x64", "keysmith-linux-x64", "keysmith"],
  ["darwin", "arm64", "keysmith-darwin-arm64", "keysmith"],
  ["darwin", "x64", "keysmith-darwin-x64", "keysmith"],
] as const;

test.each(cases)("%s %s downloads, verifies and swaps in %s", async (platform, arch, asset, name) => {
  const exe = install(name);
  const percents: number[] = [];
  await installUpdate("0.2.0", (p) => percents.push(p), { exe, platform, arch, request: release(asset, good) });
  expect(readFileSync(exe, "utf8")).toBe(good);
  expect(existsSync(`${exe}.new`)).toBe(false);
  expect(percents.at(-1)).toBe(100);
  if (platform === "win32") expect(readFileSync(join(dir, "keysmith.old.exe"), "utf8")).toBe("old");
  else {
    expect(statSync(exe).mode & 0o777).toBe(0o755);
    expect(existsSync(join(dir, "keysmith.old.exe"))).toBe(false);
  }
});

test.each([
  ["a checksum that differs", (asset: string) => `${sha("other")}  ${asset}\n`, "the download doesn't match its checksum"],
  ["no line for the asset", () => `${sha(good)}  keysmith-other\n`, "no checksum listed for keysmith-linux-x64"],
])("%s leaves the exe alone", async (_name, sums, reason) => {
  const exe = install("keysmith");
  const request = release("keysmith-linux-x64", good, sums("keysmith-linux-x64"));
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request })).rejects.toThrow(reason);
  expect(readFileSync(exe, "utf8")).toBe("old");
  expect(existsSync(`${exe}.new`)).toBe(false);
});

test.each([
  ["prints the wrong version", "#!/bin/sh\necho keysmith 0.9.9\n"],
  ["exits non-zero", "#!/bin/sh\necho keysmith 0.2.0\nexit 3\n"],
  ["can't be executed", "not a program\n"],
])("a new file that %s is never swapped in", async (_name, body) => {
  const exe = install("keysmith");
  const request = release("keysmith-linux-x64", body);
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request })).rejects.toThrow("the new version didn't start on this machine");
  expect(readFileSync(exe, "utf8")).toBe("old");
  expect(readdirSync(dir)).toEqual(["keysmith"]);
});

test("each update downloads to its own temp name", async () => {
  const exe = install("keysmith");
  const names: string[] = [];
  const run = async (file: string) => (names.push(file), "keysmith 0.2.0");
  const request = release("keysmith-linux-x64", good);
  await installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request, run });
  writeFileSync(exe, "old");
  await installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request, run });
  expect(names[0]).toMatch(/keysmith\.[0-9a-f-]{36}\.new$/);
  expect(names[0]).not.toBe(names[1]);
});

test("a failed download leaves the exe alone", async () => {
  const exe = install("keysmith");
  const missing = release("keysmith-linux-x64", good, undefined, 404);
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request: missing })).rejects.toThrow("download returned 404");
  const offline = mock(async (_url: string, _init: RequestInit): Promise<Response> => {
    throw new TypeError("unable to connect");
  });
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request: offline })).rejects.toThrow("unable to connect");
  expect(readFileSync(exe, "utf8")).toBe("old");
  expect(existsSync(`${exe}.new`)).toBe(false);
});

test("a failed second rename on windows puts the old exe back", async () => {
  const exe = install("keysmith.exe");
  let calls = 0;
  const move = async (from: PathLike, to: PathLike) => {
    if (++calls === 2) throw new Error("locked");
    return rename(from, to);
  };
  const request = release("keysmith-windows-x64.exe", good);
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "win32", arch: "x64", request, move })).rejects.toThrow("locked");
  expect(readFileSync(exe, "utf8")).toBe("old");
  expect(existsSync(`${exe}.new`)).toBe(false);
  expect(existsSync(join(dir, "keysmith.old.exe"))).toBe(false);
});

test("a permission error gets a plain message", async () => {
  const exe = install("keysmith");
  const move = async () => {
    throw Object.assign(new Error("EACCES: permission denied, rename"), { code: "EACCES" });
  };
  const request = release("keysmith-linux-x64", good);
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request, move })).rejects.toThrow(`couldn't replace keysmith in ${dir}. close other keysmith windows and try again`);
  expect(existsSync(`${exe}.new`)).toBe(false);
});

test("only a copy named keysmith replaces itself", async () => {
  const request = release("keysmith-linux-x64", good);
  for (const name of ["keysmith-windows-x64.exe", "bun"]) {
    const exe = install(name);
    await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "x64", request })).rejects.toBeInstanceOf(Refused);
    expect(readFileSync(exe, "utf8")).toBe("old");
  }
  expect(request).not.toHaveBeenCalled();
});

test("an unknown platform refuses and shows the install command", async () => {
  const request = release("keysmith-linux-x64", good);
  const exe = install("keysmith");
  await expect(installUpdate("0.2.0", undefined, { exe, platform: "linux", arch: "arm64", request })).rejects.toThrow("curl -fsSL https://raw.githubusercontent.com/patrickhere/keysmith/main/install.sh | sh");
  expect(request).not.toHaveBeenCalled();
});

test("an invalid announced version never downloads", async () => {
  const request = release("keysmith-linux-x64", good);
  const exe = install("keysmith");
  await expect(installUpdate("0.2.0/../x", undefined, { exe, platform: "linux", arch: "x64", request })).rejects.toThrow("invalid update version");
  expect(request).not.toHaveBeenCalled();
});

test("a leftover keysmith.old.exe is removed at start", () => {
  const exe = install("keysmith.exe");
  writeFileSync(join(dir, "keysmith.old.exe"), "old");
  writeFileSync(join(dir, "keysmith.exe.1234.new"), "half");
  writeFileSync(join(dir, "other.new"), "keep");
  const running = join(dir, "keysmith.exe.5678.new");
  writeFileSync(running, "me");
  cleanOldExe(running);
  expect(existsSync(running)).toBe(true);
  rmSync(running);
  cleanOldExe(exe);
  expect(readdirSync(dir).sort()).toEqual(["keysmith.exe", "other.new"]);
  cleanOldExe(exe);
  writeFileSync(join(dir, "keysmith.old.exe"), "old");
  cleanOldExe(join(dir, "keysmith-windows-x64.exe"));
  expect(existsSync(join(dir, "keysmith.old.exe"))).toBe(true);
});
