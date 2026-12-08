import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { checkForUpdate, launchUpdate, updateArgv, updateNotice, windowsUpdateScript } from "../src/update";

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
  ["win32", "irm https://keysmith.hartforge.dev/install | iex"],
  ["linux", "curl -fsSL https://keysmith.hartforge.dev/install | sh"],
  ["darwin", "curl -fsSL https://keysmith.hartforge.dev/install | sh"],
] as const)("notice and installer argv on %s", (platform, command) => {
  expect(updateNotice("0.2.0", platform)).toBe(`keysmith 0.2.0 is out. pick "update now" in the menu, or close keysmith and run: ${command}`);
  const argv = updateArgv("0.2.0", platform);
  const script = platform === "win32" ? Buffer.from(argv.at(-1)!, "base64").toString("utf16le") : argv.at(-1)!;
  expect(script).toContain("https://keysmith.hartforge.dev/install");
  expect(script).toContain("update failed. your old keysmith is still installed.");
  expect(script).toContain("--version");
  if (platform === "win32") {
    expect(argv.slice(0, 5)).toEqual(["cmd.exe", "/c", "start", "keysmith update", "powershell.exe"]);
    expect(argv.at(-2)).toBe("-EncodedCommand");
    expect(argv.at(-1)).toMatch(/^[A-Za-z0-9+/=]+$/);
    // cmd.exe would split the command line at an unquoted & if any of these got through
    expect(script).not.toContain('"');
    expect(script).toStartWith("$env:KEYSMITH_VERSION='v0.2.0'; ");
    expect(script).toContain("if ($got -eq 'keysmith 0.2.0') { & $exe } else {");
    expect(script).toContain("Read-Host 'press enter to close'");
    expect(script).toContain("try {");
  } else {
    expect(argv.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(script).toContain('exec "$KEYSMITH_EXE"');
    expect(script).toContain("keysmith ${KEYSMITH_VERSION#v}");
    expect(script).toContain("exit 1");
  }
});

test("windows embeds the exe path as a safe powershell literal", () => {
  const script = (exe: string) => windowsUpdateScript("0.2.0", exe);
  const quoted = script("C:\\Users\\o'brien\\keysmith\\keysmith.exe");
  expect(quoted).toContain("$env:KEYSMITH_INSTALL_DIR='C:\\Users\\o''brien\\keysmith'");
  expect(script("C:\\a\\\u2019x\\keysmith.exe")).toContain("$env:KEYSMITH_INSTALL_DIR='C:\\a\\\u2019\u2019x'");
  // a hand-downloaded exe gets the new version in the default folder, so that's the one to check
  const downloaded = script("C:\\Downloads\\keysmith-windows-x64.exe");
  expect(downloaded).not.toContain("$env:KEYSMITH_INSTALL_DIR='");
  expect(downloaded).not.toContain("Downloads");
  expect(downloaded).toContain("Join-Path $env:LOCALAPPDATA 'keysmith'");
  expect(() => script("C:\\a\nb\\keysmith.exe")).toThrow("invalid executable path");
  expect(() => script("C:\\a\0b\\keysmith.exe")).toThrow("invalid executable path");
});

test.each(["linux", "darwin"] as const)("%s never puts the exe path in the script", (platform) => {
  const exe = "/home/o'brien $(touch x)/keysmith";
  expect(updateArgv("0.2.0", platform, exe).join(" ")).not.toContain("brien");
});

test.each(["linux", "darwin"] as const)("installer env pins the announced version on %s", async (platform) => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  const child = { exited: Promise.resolve(0), unref() {} };
  const spawn = spyOn(Bun, "spawn").mockReturnValue(child as unknown as ReturnType<typeof Bun.spawn>);
  try {
    expect(await launchUpdate("0.2.0")).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![0]).toEqual(updateArgv("0.2.0", platform));
    const installed = join(process.env.KEYSMITH_INSTALL_DIR || join(homedir(), ".local", "bin"), "keysmith");
    expect(spawn.mock.calls[0]![1]).toMatchObject({ env: { KEYSMITH_VERSION: "v0.2.0", KEYSMITH_EXE: installed } });
  } finally {
    spawn.mockRestore();
    Object.defineProperty(process, "platform", original);
  }
});

test("the windows updater is detached so it outlives keysmith", async () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32" });
  const child = { exited: Promise.resolve(0), unref() {} };
  const spawn = spyOn(Bun, "spawn").mockReturnValue(child as unknown as ReturnType<typeof Bun.spawn>);
  try {
    expect(await launchUpdate("0.2.0")).toBe(0);
    expect(spawn.mock.calls[0]![1]).toMatchObject({ detached: true });
  } finally {
    spawn.mockRestore();
    Object.defineProperty(process, "platform", original);
  }
});

test("an invalid announced version refuses to launch", async () => {
  const child = { exited: Promise.resolve(0), unref() {} };
  const spawn = spyOn(Bun, "spawn").mockReturnValue(child as unknown as ReturnType<typeof Bun.spawn>);
  try {
    expect(() => updateArgv("0.2.0';invalid'", "win32")).toThrow("invalid update version");
    await expect(launchUpdate("0.2.0';invalid'")).rejects.toThrow("invalid update version");
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    spawn.mockRestore();
  }
});
