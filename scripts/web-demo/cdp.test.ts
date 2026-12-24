import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { launchBrowser, listingCommand, profileProcessIds } from "./cdp.mjs";

// The browser is a stand-in program (fixtures/fake-browser.mjs) started as `node <stand-in> <browser arguments>`, so these
// tests need no Chrome or Edge and run the same on macOS, Linux and Windows.
const standIn = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-browser.mjs");

describe("which process numbers belong to a profile (a listing in, numbers out)", () => {
  const name = "chemdraft-smoke-AbC123";
  const own = 777;

  it("picks, from a macOS `ps` listing, the browser and its helpers, and nothing else", () => {
    const listing = [
      "    1 /sbin/launchd",
      "  501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=0 --user-data-dir=/var/folders/zz/abc_def/T/chemdraft-smoke-AbC123 --window-size=1440,900 about:blank",
      "  502 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/159.0/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer --user-data-dir=/var/folders/zz/abc_def/T/chemdraft-smoke-AbC123 --lang=en-US",
      // The user's own Chrome, another check's browser, and a folder whose name only starts the same way.
      "  503 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/me/Library/Application Support/Google/Chrome --restore-last-session",
      "  504 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --user-data-dir=/var/folders/zz/abc_def/T/chemdraft-smoke-Other9 about:blank",
      "  505 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --user-data-dir=/var/folders/zz/abc_def/T/chemdraft-smoke-AbC1234 about:blank",
      "  506 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --user-data-dir=/var/folders/zz/abc_def/T/xchemdraft-smoke-AbC123 about:blank",
      // The name without the flag is not a use of the profile.
      "  507 tail -f /var/folders/zz/abc_def/T/chemdraft-smoke-AbC123/Default/log",
      // This Node process, which could hold the flag in its own command line.
      "  777 node scripts/smoke-web-demo.mjs --user-data-dir=/var/folders/zz/abc_def/T/chemdraft-smoke-AbC123",
      "  778 ps axww -o pid= -o command="
    ].join("\n");
    expect(profileProcessIds(listing, { profileName: name, ownPid: own, platform: "darwin" })).toEqual([501, 502]);
  });

  it("picks, from a Linux `ps` listing, the processes with the flag, a path with a space, and the next flag ends the path", () => {
    const listing = [
      "    1 /sbin/init splash",
      " 2210 /opt/google/chrome/chrome --headless=new --remote-debugging-port=0 --user-data-dir=/tmp/chemdraft-smoke-AbC123 --window-size=1440,900 --no-sandbox about:blank",
      " 2214 /opt/google/chrome/chrome --type=zygote --no-zygote-sandbox --user-data-dir=/tmp/chemdraft-smoke-AbC123",
      " 2301 /usr/bin/microsoft-edge --headless=new --user-data-dir=/home/a b/tmp dir/chemdraft-smoke-AbC123 --window-size=1440,900 about:blank",
      // The same letters in another case are another folder on Linux.
      " 2400 /opt/google/chrome/chrome --headless=new --user-data-dir=/tmp/chemdraft-smoke-abc123 about:blank",
      // A flag after ours that happens to end with the name is not ours.
      " 2401 /opt/google/chrome/chrome --user-data-dir=/home/a/.config/chromium --crash-dumps-dir=/tmp/chemdraft-smoke-AbC123",
      " 2402 /opt/google/chrome/chrome --user-data-dir=/home/a/.config/chromium --disk-cache-dir /tmp/chemdraft-smoke-AbC123",
      " 2500 [chrome] <defunct>",
      " 2501 bash",
      "",
      "not a process line"
    ].join("\n");
    expect(profileProcessIds(listing, { profileName: name, ownPid: own, platform: "linux" })).toEqual([2210, 2214, 2301]);
  });

  it("picks, from a Windows listing, the quoted and the short 8.3 forms, any case of the drive letter, and skips a null command line", () => {
    const listing = [
      "4 ", // the system process, whose command line is null
      "0",
      '1204 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --headless=new --remote-debugging-port=0 --user-data-dir="C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123" --window-size=1440,900 about:blank',
      '1310 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=renderer --user-data-dir="c:\\users\\runner~1\\appdata\\local\\temp\\chemdraft-smoke-AbC123" --lang=en-US',
      '1311 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" "--user-data-dir=C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123" --type=gpu-process',
      "1312 C:\\Program Files\\Chrome\\chrome.exe --user-data-dir=C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123 --window-size=1440,900",
      "1313 C:\\Chrome\\crashpad_handler.exe --user-data-dir=C:\\Users\\O'Brien\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123",
      // Windows paths are not case-sensitive.
      "1314 C:\\Chrome\\chrome.exe --user-data-dir=C:\\Users\\a\\AppData\\Local\\Temp\\CHEMDRAFT-SMOKE-ABC123",
      // The user's own Edge, another check's browser, a longer name, and a different folder with the name inside it.
      '1400 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --profile-directory=Default',
      '1401 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="C:\\Users\\Jane Doe\\AppData\\Local\\Microsoft\\Edge\\User Data"',
      '1402 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\chemdraft-smoke-Zz99" about:blank',
      '1403 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\chemdraft-smoke-AbC1234"',
      '1404 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123x\\Default"',
      // The same listing line for this Node process, and a PowerShell that was handed the name in its command line.
      '777 "C:\\Program Files\\nodejs\\node.exe" scripts\\smoke-web-demo.mjs --user-data-dir=C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\chemdraft-smoke-AbC123'
    ].join("\r\n");
    expect(profileProcessIds(listing, { profileName: name, ownPid: own, platform: "win32" })).toEqual([1204, 1310, 1311, 1312, 1313, 1314]);
    // The same text on another platform: the name's case matters there.
    expect(profileProcessIds(listing, { profileName: name, ownPid: own, platform: "linux" })).not.toContain(1314);
  });

  it("picks a folder inside the profile too, never matches an empty name, and leaves out only this process", () => {
    const listing = "10 chrome --user-data-dir=/tmp/chemdraft-smoke-AbC123/Default\n11 chrome --user-data-dir=/tmp/x\n12 chrome --user-data-dir=/tmp/chemdraft-smoke-AbC123\n";
    expect(profileProcessIds(listing, { profileName: name, ownPid: 12, platform: "linux" })).toEqual([10]);
    expect(profileProcessIds(listing, { profileName: "", ownPid: own, platform: "linux" })).toEqual([]);
    expect(profileProcessIds("", { profileName: name })).toEqual([]);
    // A name with characters that mean something in a pattern is taken as it is.
    expect(profileProcessIds("20 chrome --user-data-dir=/tmp/a.b+c\n21 chrome --user-data-dir=/tmp/aXb+c\n", { profileName: "a.b+c", ownPid: own, platform: "linux" })).toEqual([20]);
  });

  it("lists with `ps` on macOS and Linux, and with PowerShell on Windows, which is handed the name in its environment and not in its command line", () => {
    for (const platform of ["darwin", "linux"]) {
      const command = listingCommand(name, platform, { PATH: "/bin" });
      expect(command.file).toBe("ps");
      expect(command.args).toEqual(["axww", "-o", "pid=", "-o", "command="]);
      expect(command.env).toEqual({ PATH: "/bin" });
    }
    const windows = listingCommand(name, "win32", { Path: "C:\\Windows" });
    expect(windows.file).toBe("powershell.exe");
    expect(windows.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
    expect(windows.args.join(" ")).toContain("Get-CimInstance Win32_Process");
    expect(windows.args.join(" ")).not.toContain(name);
    expect(windows.args.join(" ")).not.toContain("chemdraft-smoke");
    // Single quotes only: a double quote would not survive Windows' command line.
    expect(windows.args.join(" ")).not.toContain('"');
    expect(Object.values(windows.env)).toContain(name);
    expect(windows.env.Path).toBe("C:\\Windows");
  });

  it("reads what the real listing program prints on this computer (the stand-in's own command line is found)", async () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
    const child = spawn(process.execPath, [standIn, `--user-data-dir=${scratch}`, "--fake-no-port", "--fake-lifetime-ms=30000"], { stdio: "ignore" });
    try {
      await once(child, "spawn");
      const profileName = path.basename(scratch);
      const { file, args, env } = listingCommand(profileName);
      // The program may need a moment before the stand-in's command line shows in the list (Windows).
      let found: number[] = [];
      for (let attempt = 0; attempt < 20 && !found.includes(child.pid!); attempt++) {
        const result = spawnSync(file, args, { env, encoding: "utf8", windowsHide: true });
        expect(result.status, `${file} ended with ${result.status}: ${result.stderr}`).toBe(0);
        found = profileProcessIds(result.stdout, { profileName });
      }
      expect(found).toEqual([child.pid]);
    } finally {
      child.kill("SIGKILL");
      await once(child, "exit");
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});

// ---------------------------------------------------------------- launchBrowser against the stand-in

type Started = { role: string; pid: number; profile: string };

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
  if (process.platform === "win32") return true;
  // A process that ended but has not been reaped yet still answers signal 0.
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return state !== "" && !state.startsWith("Z");
};

const until = async (condition: () => boolean, ms = 8_000) => {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  return condition();
};

describe("launchBrowser and close, with a stand-in for the browser", () => {
  const scratchFolders: string[] = [];
  const pidFiles: string[] = [];
  let bystander: ChildProcess;
  let bystanderProfile: string;

  /** A browser that belongs to some other check: its own folder, whose name also starts with chemdraft-smoke-. */
  beforeAll(async () => {
    bystanderProfile = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
    bystander = spawn(process.execPath, [standIn, "--headless=new", `--user-data-dir=${bystanderProfile}`, "--fake-no-port", "--fake-lifetime-ms=120000", "about:blank"], { stdio: "ignore" });
    await once(bystander, "spawn");
  });

  /** Stopped by its number, as the only process this test file may stop. */
  afterAll(async () => {
    if (bystander.exitCode === null && bystander.signalCode === null) {
      bystander.kill("SIGKILL");
      await once(bystander, "exit");
    }
    rmSync(bystanderProfile, { recursive: true, force: true });
  });

  /** Whatever a test left running or on disk goes, by process number and by folder, even when the test failed. */
  afterEach(() => {
    for (const file of pidFiles.splice(0)) {
      for (const entry of readStarted(file)) {
        if (isRunning(entry.pid)) {
          try { process.kill(entry.pid, "SIGKILL"); } catch { /* ended meanwhile */ }
        }
        rmSync(entry.profile, { recursive: true, force: true });
      }
    }
    for (const folder of scratchFolders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  const readStarted = (file: string): Started[] => (existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Started)
    : []);

  /** Options for `launchBrowser` that start the stand-in with `flags`; its start-up is written to the returned file. */
  const standInOptions = (flags: string[], limits: Record<string, number> = {}) => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "cdp-test-"));
    scratchFolders.push(folder);
    const pidFile = path.join(folder, "started.jsonl");
    pidFiles.push(pidFile);
    return { pidFile, options: { browserPath: process.execPath, argsBefore: [standIn], extraArgs: [...flags, `--fake-pid-file=${pidFile}`], limits } };
  };

  const bystanderIsRunning = () => bystander.exitCode === null && bystander.signalCode === null && isRunning(bystander.pid!) && existsSync(bystanderProfile);

  it("connects when the process it started ends and a second one with the same profile takes over", async () => {
    const { pidFile, options } = standInOptions(["--fake-relaunch", "--fake-delay-ms=1000"]);
    const browser = await launchBrowser(options);

    const [first, second] = readStarted(pidFile);
    expect(first!.role).toBe("first");
    expect(second!.role).toBe("second");
    expect(second!.pid).not.toBe(first!.pid);
    expect(second!.profile).toBe(browser.profile);
    expect(isRunning(second!.pid)).toBe(true);
    expect(await browser.send("Test.ping", { n: 1 })).toEqual({ method: "Test.ping", params: { n: 1 } });
    expect(existsSync(browser.profile)).toBe(true);

    await browser.close();
    expect(await until(() => !isRunning(second!.pid))).toBe(true);
    expect(existsSync(browser.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("stops the second process even when it ignores Browser.close, after the limit", async () => {
    const { pidFile, options } = standInOptions(["--fake-relaunch", "--fake-ignore-close", "--fake-delay-ms=300"], { closeMs: 1_000 });
    const browser = await launchBrowser(options);
    const second = readStarted(pidFile).find(entry => entry.role === "second")!;
    expect(await browser.send("Test.ping")).toEqual({ method: "Test.ping", params: {} });

    const closing = Date.now();
    await browser.close();
    // It waited for the process to end on its own for the whole limit, and only then stopped it.
    expect(Date.now() - closing).toBeGreaterThanOrEqual(900);
    expect(await until(() => !isRunning(second.pid))).toBe(true);
    expect(existsSync(browser.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("fails within the limit when the second process runs and never writes the port, and stops it and removes the profile", async () => {
    const { pidFile, options } = standInOptions(["--fake-relaunch", "--fake-no-port"], { startMs: 20_000, afterExitMs: 1_500 });
    const started = Date.now();
    await expect(launchBrowser(options)).rejects.toThrow(/ended with code 0, and the process that took over did not start listening within \d+(\.\d+)? s/);
    expect(Date.now() - started).toBeLessThan(12_000);

    const second = readStarted(pidFile).find(entry => entry.role === "second")!;
    expect(second).toBeDefined();
    expect(await until(() => !isRunning(second.pid))).toBe(true);
    expect(existsSync(second.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("fails with its own message when the process it started never listens and never ends, and stops it", async () => {
    const { pidFile, options } = standInOptions(["--fake-no-port"], { startMs: 1_000 });
    await expect(launchBrowser(options)).rejects.toThrow(/did not start listening within 1 s/);
    const [only] = readStarted(pidFile);
    expect(await until(() => !isRunning(only!.pid))).toBe(true);
    expect(existsSync(only!.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("fails with the message for 'ended and nothing followed', after the shorter wait", async () => {
    const { pidFile, options } = standInOptions(["--fake-exit-now=3"], { startMs: 20_000, afterExitMs: 1_000 });
    const started = Date.now();
    await expect(launchBrowser(options)).rejects.toThrow(/ended with code 3 and nothing took over/);
    expect(Date.now() - started).toBeLessThan(12_000);
    const [only] = readStarted(pidFile);
    expect(existsSync(only!.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("fails at once, with its own message, when the program cannot be started", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "cdp-test-"));
    scratchFolders.push(folder);
    // A file that is not a program: Unix refuses it with EACCES (no execute bit), Windows with a bad-format error.
    const notAProgram = path.join(folder, "not-a-browser.txt");
    writeFileSync(notAProgram, "this is not a program\n", { mode: 0o644 });
    // Profiles are made in the temporary folder: point it at an empty one for this test, to see that nothing is left in it.
    const profiles = path.join(folder, "tmp");
    mkdirSync(profiles);
    const saved = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
    process.env.TMPDIR = process.env.TMP = process.env.TEMP = profiles;
    const started = Date.now();
    try {
      await expect(launchBrowser({ browserPath: notAProgram, limits: { startMs: 20_000 } })).rejects.toThrow(/could not be started/);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(readdirSync(profiles)).toEqual([]);
    } finally {
      for (const [key, previous] of Object.entries(saved)) {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    }
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("works as before with an ordinary browser that stays the first process, and close can be called twice", async () => {
    const { pidFile, options } = standInOptions([]);
    const browser = await launchBrowser(options);
    const [only] = readStarted(pidFile);
    expect(only!.role).toBe("first");
    expect(browser.executable).toBe(process.execPath);
    expect(await browser.send("Test.ping", { n: 2 })).toEqual({ method: "Test.ping", params: { n: 2 } });
    expect(isRunning(only!.pid)).toBe(true);

    const twice = [browser.close(), browser.close()];
    await Promise.all(twice);
    await browser.close();
    expect(await until(() => !isRunning(only!.pid))).toBe(true);
    expect(existsSync(browser.profile)).toBe(false);
    // A call after close says so, and does not hang.
    await expect(browser.send("Test.ping")).rejects.toThrow(/connection is closed/);
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);

  it("never touches the other check's browser, whose folder also starts with chemdraft-smoke-", async () => {
    // The stand-in has been running through every test above; it has to be there still, with its folder.
    expect(path.basename(bystanderProfile)).toMatch(/^chemdraft-smoke-/);
    expect(bystanderIsRunning()).toBe(true);
    // And after one more full run, with a second that has to be hunted down.
    const { options } = standInOptions(["--fake-relaunch", "--fake-ignore-close"], { closeMs: 300 });
    const browser = await launchBrowser(options);
    await browser.close();
    expect(bystanderIsRunning()).toBe(true);
  }, 30_000);
});
