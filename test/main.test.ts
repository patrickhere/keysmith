import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import { main } from "../src/main";
import { ui } from "../src/ui";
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

async function pickUpdate(screen: Awaited<ReturnType<typeof createTestRenderer>>) {
  await waitFor(screen, "update now (0.2.0)");
  screen.mockInput.pressEnter();
  await waitFor(screen, "continue?");
  screen.mockInput.pressEnter();
  await waitFor(screen, "what do you want to do");
  screen.mockInput.pressEnter();
  await waitFor(screen, "continue?");
  screen.mockInput.pressArrow("down");
  screen.mockInput.pressEnter();
}

test("update now installs, closes the renderer, then relaunches with the exit code", async () => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.2.0" }));
  const log = spyOn(console, "log").mockImplementation(() => {});
  const screen = await createTestRenderer({ width: 120, height: 40 });
  const steps: string[] = [];
  const flow = main(["bun", "keysmith", "--doctor-not"], async () => screen.renderer, async (exe, args, version) => {
    steps.push(`relaunch ${exe} ${args.join(",")} ${version} destroyed=${screen.renderer.isDestroyed}`);
    return 7;
  }, async (version, progress) => {
    steps.push(`install ${version}`);
    progress(50);
  });
  try {
    await pickUpdate(screen);
    expect(await flow).toBe(7);
    expect(log.mock.calls.some(([line]) => line === "updated to 0.2.0.")).toBe(true);
  } finally {
    screen.renderer.destroy();
    ui.notice("");
    log.mockRestore();
  }
  expect(steps).toEqual(["install 0.2.0", `relaunch ${process.execPath} --doctor-not 0.2.0 destroyed=true`]);
});

test("a relaunch that can't start prints a plain message instead of a stack trace", async () => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.2.0" }));
  const log = spyOn(console, "log").mockImplementation(() => {});
  const screen = await createTestRenderer({ width: 120, height: 40 });
  const flow = main([], async () => screen.renderer, async () => {
    throw new Error("spawn failed");
  }, async () => {});
  try {
    await pickUpdate(screen);
    expect(await flow).toBe(1);
    expect(log.mock.calls.some(([line]) => line === "updated to 0.2.0, but it didn't restart. open keysmith again.")).toBe(true);
  } finally {
    screen.renderer.destroy();
    ui.notice("");
    log.mockRestore();
  }
});

test("a failed update says so and returns to the menu", async () => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.2.0" }));
  const screen = await createTestRenderer({ width: 120, height: 40 });
  let relaunched = false;
  const flow = main([], async () => screen.renderer, async () => ((relaunched = true), 0), async () => {
    throw new Error("download returned 404");
  });
  try {
    await pickUpdate(screen);
    await waitFor(screen, "update failed: download returned 404. your current version still works.");
    screen.mockInput.pressEnter();
    await waitFor(screen, "update now (0.2.0)");
  } finally {
    screen.renderer.destroy();
    ui.notice("");
  }
  expect(await flow).toBe(0);
  expect(relaunched).toBe(false);
});

test("the start after an update skips the update check", async () => {
  delete process.env.KEYSMITH_NO_UPDATE_CHECK;
  process.env.KEYSMITH_JUST_UPDATED = "0.2.0";
  writeFileSync(join(home, "update-check.json"), JSON.stringify({ checkedAt: Date.now(), latest: "0.3.0" }));
  const screen = await createTestRenderer({ width: 120, height: 40 });
  const flow = main([], async () => screen.renderer);
  try {
    await waitFor(screen, "what do you want to do");
    expect(screen.captureCharFrame()).not.toContain("update now");
  } finally {
    delete process.env.KEYSMITH_JUST_UPDATED;
    screen.renderer.destroy();
    ui.notice("");
  }
  expect(await flow).toBe(0);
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
