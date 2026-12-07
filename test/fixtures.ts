import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useYkman } from "../src/ykman";
import { device, writeDevices } from "./devices";

export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "keysmith-test-"));
  const home = join(dir, "home");
  const log = join(dir, "calls.log");
  const wrapper = join(dir, "ykman");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fake-ykman.ts")}" "$@"\n`);
  chmodSync(wrapper, 0o755);
  const env = {
    FAKE_YKMAN_DEVICES: join(dir, "devices.json"),
    FAKE_YKMAN_LOG: log,
    KEYSMITH_HOME: home,
  };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  return {
    dir, home, wrapper,
    reset() {
      Object.assign(process.env, env);
      useYkman(wrapper);
      rmSync(home, { force: true, recursive: true });
      rmSync(log, { force: true });
      mkdirSync(home);
      writeDevices([device()]);
    },
    calls(): { args: string[]; stdin: string }[] {
      return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    },
    restoreEnv() {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
    close() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
