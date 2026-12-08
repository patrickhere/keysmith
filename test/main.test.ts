import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import { main } from "../src/main";
import { ui } from "../src/ui";
import { updateArgv } from "../src/update";
import { fixture } from "./fixtures";

const { close, dir, home, reset, restoreEnv, wrapper } = fixture();
const names = ["KEYSMITH_YKMAN", "KEYSMITH_VERSION", "FAKE_YKMAN_VERSION", "KEYSMITH_NO_UPDATE_CHECK", "PATH"] as const;
let previous: (string | undefined)[];

beforeEach(() => {
  previous = names.map((name) => process.env[name]);
  reset();
  process.env.KEYSMITH_YKMAN = wrapper;
  process.env.KEYSMITH_VERSION = "0.1.0";
  process.env.KEYSMITH_NO_UPDATE_CHECK = "1";
  delete process.env.FAKE_YKMAN_VERSION;
});

afterEach(() => {
  restoreEnv();
  for (const [i, name] of names.entries()) {
    if (previous[i] === undefined) delete process.env[name];
    else process.env[name] = previous[i];
  }
});

afterAll(close);

function useMemoryKeychain() {
  const original = Bun.secrets;
  const values = new Map<string, string>();
  const fake: typeof Bun.secrets = {
    set: async (entry) => void values.set(entry.name, entry.value),
    get: async (entry) => values.get(entry.name) ?? null,
    delete: async (entry) => values.delete(entry.name),
  };
  Object.assign(Bun, { secrets: fake });
  return () => Object.assign(Bun, { secrets: original });
}

test("version exits before looking for ykman or opening a terminal", async () => {
  process.env.KEYSMITH_YKMAN = "/does/not/exist";
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await main(["--version"])).toBe(0);
    expect(log.mock.calls).toEqual([["keysmith 0.1.0"]]);
  } finally {
    log.mockRestore();
  }
});

test("--doctor prints the checks without a TTY and exits 0 when nothing failed", async () => {
  const restoreKeychain = useMemoryKeychain();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const question = spyOn(globalThis, "prompt").mockImplementation(() => null);
  try {
    expect(await main(["--doctor"], async () => {
      throw new Error("doctor opened the TUI");
    })).toBe(0);
    const text = log.mock.calls.flat().join("\n");
    expect(text).toContain("ok: ykman: YubiKey Manager (ykman) version: 5.9.2");
    expect(text).toContain("ok: keychain: write, read and delete work");
    expect(text).toContain("warn: update check: turned off");
    expect(text).toContain("ok: keys plugged in: 1");
    expect(question).not.toHaveBeenCalled();
  } finally {
    restoreKeychain();
    log.mockRestore();
    question.mockRestore();
  }
});

test("--doctor reports missing ykman and exits 1 without opening a terminal", async () => {
  process.env.KEYSMITH_YKMAN = "/does/not/exist";
  const restoreKeychain = useMemoryKeychain();
  const log = spyOn(console, "log").mockImplementation(() => {});
  const question = spyOn(globalThis, "prompt").mockImplementation(() => null);
  try {
    expect(await main(["--doctor"], async () => {
      throw new Error("doctor opened the TUI");
    })).toBe(1);
    const text = log.mock.calls.flat().join("\n");
    expect(text).toContain("err: ykman:");
    expect(text).toContain("err: keys plugged in:");
    expect(question).not.toHaveBeenCalled();
  } finally {
    restoreKeychain();
    log.mockRestore();
    question.mockRestore();
  }
});

test.each(["missing", "damaged"] as const)("purge works without ykman when settings are %s", async (state) => {
  delete process.env.KEYSMITH_YKMAN;
  const path = join(home, "settings.json");
  if (state === "damaged") writeFileSync(path, "{ nope");
  const which = spyOn(Bun, "which").mockReturnValue(null);
  const question = spyOn(globalThis, "prompt").mockReturnValue(null);
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await main(["--purge"], async () => {
      throw new Error("purge opened the TUI");
    })).toBe(0);
    expect(which).not.toHaveBeenCalled();
    expect(question).not.toHaveBeenCalled();
    expect(error.mock.calls).toEqual([[state === "missing" ? `settings file is missing: ${path}` : `couldn't read settings file: ${path}`]]);
    expect(log.mock.calls).toEqual([["removed 0 saved password(s)"], [`removed keysmith's files from ${home}`]]);
    expect(existsSync(home)).toBe(false);
  } finally {
    which.mockRestore();
    question.mockRestore();
    log.mockRestore();
    error.mockRestore();
  }
});

test("purge keeps unrelated files in KEYSMITH_HOME", async () => {
  const owned = ["settings.json", "update-check.json", "last-job.json", "settings.json.test.tmp", "update-check.json.test.tmp"];
  for (const name of owned) writeFileSync(join(home, name), '{"profiles":[]}');
  const unrelated = join(home, "unrelated.txt");
  writeFileSync(unrelated, "keep me");
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await main(["--purge"])).toBe(0);
    expect(existsSync(home)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    for (const name of owned) expect(existsSync(join(home, name))).toBe(false);
    expect(log.mock.calls).toEqual([["removed 0 saved password(s)"], [`removed keysmith's files from ${home}`]]);
  } finally {
    log.mockRestore();
  }
});

test("incompatible or unlaunchable ykman fails before starting the TUI", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    process.env.FAKE_YKMAN_VERSION = "YubiKey Manager (ykman) version: 6.0.0";
    expect(await main([])).toBe(1);
    expect(log).toHaveBeenCalledWith("keysmith needs ykman 5.x for now. found: YubiKey Manager (ykman) version: 6.0.0");
    process.env.KEYSMITH_YKMAN = "/does/not/exist";
    expect(await main([])).toBe(1);
    expect(log).toHaveBeenCalledWith("keysmith needs ykman 5.x for now. found: unknown");
  } finally {
    log.mockRestore();
  }
});

test.each(["manual", "declined", "failed", "not on PATH", "installed"] as const)(
  "startup handles a missing ykman: %s", async (scenario) => {
    delete process.env.KEYSMITH_YKMAN;
    process.env.PATH = dir;
    const parked = `${wrapper}.parked`;
    const pipx = join(dir, "pipx");
    const which = spyOn(Bun, "which").mockImplementation((tool) => {
      if (tool === "pipx" && scenario !== "manual") return pipx;
      if (tool === "ykman" && existsSync(wrapper)) return wrapper;
      return null;
    });
    const question = spyOn(globalThis, "prompt").mockReturnValue(scenario === "declined" ? "no" : "");
    const log = spyOn(console, "log").mockImplementation(() => {});
    renameSync(wrapper, parked);
    writeFileSync(pipx, `#!/bin/sh\n${scenario === "installed" ? `/bin/mv "${parked}" "${wrapper}"` : `exit ${scenario === "failed" ? 1 : 0}`}\n`);
    chmodSync(pipx, 0o755);
    try {
      const screen = scenario === "installed" ? await createTestRenderer({ width: 120, height: 40 }) : null;
      const flow = main([], async () => {
        if (!screen) throw new Error("started the TUI without ykman");
        return screen.renderer;
      });
      if (screen) {
        try {
          await waitFor(screen, "what do you want to do");
          for (let i = 0; i < 7; i++) screen.mockInput.pressArrow("down");
          screen.mockInput.pressEnter();
        } finally {
          screen.renderer.destroy();
        }
      }
      const code = await flow;
      expect(code).toBe(scenario === "installed" ? 0 : 1);
      expect(question.mock.calls).toHaveLength(scenario === "manual" ? 0 : 1);
      if (scenario === "failed") expect(log).toHaveBeenCalledWith("the install didn't finish.");
      if (scenario === "not on PATH") expect(log).toHaveBeenCalledWith("ykman installed but keysmith can't find it yet. open a new terminal and run keysmith again.");
      if (scenario !== "installed") expect(log).toHaveBeenCalledWith('run: pipx install "yubikey-manager==5.9.2"');
    } finally {
      if (await Bun.file(parked).exists()) renameSync(parked, wrapper);
      which.mockRestore();
      question.mockRestore();
      log.mockRestore();
    }
  },
);

async function waitFor(screen: Awaited<ReturnType<typeof createTestRenderer>>, text: string) {
  const deadline = Date.now() + 2000;
  do {
    await screen.renderOnce();
    if (screen.captureCharFrame().includes(text)) return;
    await Bun.sleep(20);
  } while (Date.now() < deadline);
  throw new Error(`never saw "${text}"`);
}

test("startup shows a cached release, and renderer destruction ends the menu wait", async () => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.2.0" }));
  const screen = await createTestRenderer({ width: 120, height: 40 });
  const flow = main([], async () => screen.renderer);
  try {
    await waitFor(screen, "keysmith 0.2.0 is out.");
  } finally {
    screen.renderer.destroy();
    ui.notice("");
  }
  expect(await flow).toBe(0);
});

test.each(["win32", "linux"] as const)("update now closes the renderer, then launches the installer on %s", async (platform) => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.2.0" }));
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  const log = spyOn(console, "log").mockImplementation(() => {});
  const screen = await createTestRenderer({ width: 120, height: 40 });
  let opened = false;
  const calls: { version: string; destroyed: boolean }[] = [];
  const flow = main([], async () => screen.renderer, async (version) => {
    calls.push({ version, destroyed: screen.renderer.isDestroyed });
    return 7;
  });
  try {
    await waitFor(screen, "update now (0.2.0)");
    screen.mockInput.pressEnter();
    await waitFor(screen, "continue?");
    screen.mockInput.pressEnter();
    await waitFor(screen, "what do you want to do");
    expect(calls).toHaveLength(0);
    screen.mockInput.pressEnter();
    await waitFor(screen, "continue?");
    screen.mockInput.pressArrow("down");
    screen.mockInput.pressEnter();
    expect(await flow).toBe(7);
    opened = log.mock.calls.some(([line]) => line === "opening the installer in a new window.");
  } finally {
    screen.renderer.destroy();
    ui.notice("");
    Object.defineProperty(process, "platform", original);
    log.mockRestore();
  }
  expect(calls).toHaveLength(1);
  expect(calls[0]!.destroyed).toBe(true);
  expect(calls[0]!.version).toBe("0.2.0");
  const argv = updateArgv("0.2.0", platform);
  const script = platform === "win32" ? Buffer.from(argv.at(-1)!, "base64").toString("utf16le") : argv.join(" ");
  expect(script).toContain("keysmith.hartforge.dev/install");
  expect(opened).toBe(platform === "win32");
});

test.each(["--help", "-h"])("%s prints usage without starting anything", async (flag) => {
  process.env.KEYSMITH_YKMAN = "/does/not/exist";
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await main([flag], async () => {
      throw new Error("help opened the TUI");
    })).toBe(0);
    const text = log.mock.calls.flat().join("\n");
    for (const word of ["--version", "--help", "--doctor", "--purge", "KEYSMITH_NO_UPDATE_CHECK", "KEYSMITH_HOME", "KEYSMITH_YKMAN"]) expect(text).toContain(word);
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

test("startup sets the terminal title before the renderer starts", async () => {
  const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  const write = spyOn(process.stdout, "write").mockImplementation(() => true);
  const screen = await createTestRenderer({ width: 120, height: 40 });
  let before = false;
  const flow = main([], async () => {
    before = write.mock.calls.some(([text]) => text === "\x1b]0;keysmith\x07");
    return screen.renderer;
  });
  try {
    await waitFor(screen, "what do you want to do");
  } finally {
    screen.renderer.destroy();
    write.mockRestore();
    if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
  }
  expect(await flow).toBe(0);
  expect(before).toBe(true);
});
