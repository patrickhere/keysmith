import "./env";
import { createCliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { doctorLines, mainMenu } from "./flows";
import { purgeSettings } from "./store";
import { App, ui } from "./ui";
import { checkForUpdate, cleanOldExe, foundUpdate, type Install, installUpdate, type Relaunch, relaunch as relaunchExe, setFoundUpdate, updateNotice } from "./update";
import { findYkman, installPlan, parseYkmanMajor, useYkman, version } from "./ykman";

// runs before the tui starts so installers get a normal terminal for their own prompts
async function ensureYkman(): Promise<boolean> {
  let path = findYkman();
  if (!path) {
    console.log("keysmith needs ykman (yubikey manager cli) and it isn't installed.");
    const plan = installPlan();
    if (!plan.command) {
      console.log(plan.manual);
      return false;
    }
    const answer = prompt(`install it now with: ${plan.command.join(" ")}? (Y/n)`);
    if (answer === null || (answer.trim() && !/^y(es)?$/i.test(answer.trim()))) {
      console.log(plan.manual);
      return false;
    }
    const terminal = { stdin: "inherit", stdout: "inherit", stderr: "inherit" } as const;
    let code = await Bun.spawn(plan.command, terminal).exited;
    path = findYkman();
    const registered = async () =>
      (await Bun.spawn(["winget", "list", "--id", "Yubico.YubiKeyManagerCLI", "-e"], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
    if (!path && process.platform === "win32" && (await registered())) {
      const reinstall = prompt("winget thinks ykman is installed but the files are missing. reinstall it? (y/N)");
      if (/^y(es)?$/i.test(reinstall?.trim() ?? "")) {
        await Bun.spawn(["winget", "uninstall", "--id", "Yubico.YubiKeyManagerCLI", "-e"], terminal).exited;
        code = await Bun.spawn(plan.command, terminal).exited;
        path = findYkman();
      }
    }
    if (!path) {
      console.log(code === 0
        ? "ykman installed but keysmith can't find it yet. open a new terminal and run keysmith again."
        : "the install didn't finish.");
      console.log(plan.manual);
      return false;
    }
  }
  useYkman(path);
  const found = await version().catch(() => "unknown");
  if (parseYkmanMajor(found) !== 5) {
    console.log(`keysmith needs ykman 5.x for now. found: ${found || "unknown"}`);
    console.log(installPlan().manual);
    return false;
  }
  return true;
}

const HELP = `keysmith programs yubikey static passwords from saved profiles.

flags:
  --version  print the version
  --help     show this text
  --doctor   print health checks and exit
  --purge    remove saved profiles, passwords and settings

environment:
  KEYSMITH_NO_UPDATE_CHECK  set it to skip the check for a newer release
  KEYSMITH_HOME             folder for keysmith's settings instead of the default
  KEYSMITH_YKMAN            path to the ykman to use instead of the one on PATH`;

export async function main(args = process.argv, createRenderer = createCliRenderer, relaunch: Relaunch = relaunchExe, install: Install = installUpdate): Promise<number> {
  cleanOldExe();
  const runningVersion = process.env.KEYSMITH_VERSION ?? "dev";
  if (args.includes("--version")) {
    console.log(`keysmith ${runningVersion}`);
    return 0;
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  if (args.includes("--purge")) return purgeSettings();
  if (args.includes("--doctor")) {
    useYkman(findYkman());
    const lines = await doctorLines();
    for (const line of lines) console.log(`${line.status}: ${line.text}`);
    return lines.some((line) => line.status === "err") ? 1 : 0;
  }

  if (!(await ensureYkman())) {
    if (process.platform === "win32") prompt("press enter to close");
    return 1;
  }

  if (process.stdout.isTTY) process.stdout.write("\x1b]0;keysmith\x07");
  // a click on the log would otherwise steal focus from the prompt and swallow arrow keys
  const renderer = await createRenderer({ exitOnCtrlC: true, autoFocus: false });
  // ctrl+c can destroy the renderer while a flow is still waiting for input.
  const closed = new Promise<void>((resolve) => renderer.once("destroy", resolve));
  let picked: "update" | void;
  let updateVersion: string | null = null;
  try {
    await render(App, renderer);
    // the exe that just replaced itself already knows it's current
    const check = (process.env.KEYSMITH_JUST_UPDATED ? Promise.resolve(null) : checkForUpdate(runningVersion)).then((latest) => {
      if (!latest) return;
      setFoundUpdate(latest);
      ui.notice(updateNotice(latest));
    }).catch(() => {});
    // a cached answer lands in time for the first menu, a slow fetch only shows up as the notice
    await Promise.race([check, Bun.sleep(500)]);
    picked = await Promise.race([mainMenu(install), closed]);
    updateVersion = foundUpdate();
  } finally {
    renderer.destroy();
    setFoundUpdate(null);
  }
  if (picked === "update" && updateVersion) {
    console.log(`updated to ${updateVersion}.`);
    try {
      return await relaunch(process.execPath, args.slice(2), updateVersion);
    } catch {
      console.log(`updated to ${updateVersion}, but it didn't restart. open keysmith again.`);
      return 1;
    }
  }
  return 0;
}

