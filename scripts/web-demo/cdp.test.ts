import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { launchBrowser, listingCommand, profileProcessIds, taskkillArguments } from "./cdp.mjs";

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

  it("stops on Windows by process number only, never a process tree", () => {
    expect(taskkillArguments([1204, 1310])).toEqual(["/PID", "1204", "/PID", "1310", "/F"]);
    expect(taskkillArguments([7])).toEqual(["/PID", "7", "/F"]);
    for (const argument of taskkillArguments([1204, 1310])) expect(argument.toLowerCase()).not.toBe("/t");
  });

  it("reads what the real listing program prints on this computer (the stand-in's own command line is found)", async () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
    const child = spawn(process.execPath, [standIn, `--user-data-dir=${scratch}`, "--fake-no-port", "--fake-lifetime-ms=600000"], { stdio: "ignore" });
    try {
      await once(child, "spawn");
      const profileName = path.basename(scratch);
      const { file, args, env } = listingCommand(profileName);
      // The program may need a moment before the stand-in's command line shows in the list, and one listing takes one
      // to three seconds on a slow Windows runner: the wait is for as long as that needs, and ends when it is found.
      let found: number[] = [];
      const giveUp = Date.now() + 90_000;
      do {
        const result = spawnSync(file, args, { env, encoding: "utf8", windowsHide: true });
        expect(result.status, `${file} ended with ${result.status}: ${result.stderr}`).toBe(0);
        found = profileProcessIds(result.stdout, { profileName });
      } while (!found.includes(child.pid!) && Date.now() < giveUp);
      expect(found).toEqual([child.pid]);
    } finally {
      child.kill("SIGKILL");
      await once(child, "exit");
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 150_000);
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

const until = async (condition: () => boolean, ms = 30_000) => {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  return condition();
};

/** The listing program's text for this computer, read right now. Throws when the program fails. */
const realListing = (profileName: string): string => {
  const { file, args, env } = listingCommand(profileName);
  const result = spawnSync(file, args, { env, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ended with ${result.status}`);
  return result.stdout;
};

// A slow Windows runner takes one to three seconds, and sometimes more, for one look at the list of processes. So the
// limits that make a launch fail are long (a minute and a half), and "fails soon" means well under them: a launch that
// ignored its short limit would take the whole of the long one. Test timeouts are only a ceiling above all that.
const START_MS = 90_000;
const WELL_UNDER_START = START_MS / 2;
const CEILING_MS = 240_000;

describe("launchBrowser and close, with a stand-in for the browser", () => {
  const scratchFolders: string[] = [];
  const pidFiles: string[] = [];
  let bystander: ChildProcess;
  let bystanderProfile: string;

  /** A browser that belongs to some other check: its own folder, whose name also starts with chemdraft-smoke-. It lives for ten minutes, far longer than this whole file takes. */
  beforeAll(async () => {
    bystanderProfile = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
    bystander = spawn(process.execPath, [standIn, "--headless=new", `--user-data-dir=${bystanderProfile}`, "--fake-no-port", "--fake-lifetime-ms=600000", "about:blank"], { stdio: "ignore" });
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

  /**
   * Whatever a test left running or on disk goes, even when the test failed. The numbers a test recorded are only read
   * for the profile names: a number may belong to some other program by now, so what is stopped is what the list shows
   * right now with that entry's own profile name, and nothing else.
   */
  afterEach(() => {
    const profiles = new Set<string>();
    for (const file of pidFiles.splice(0)) {
      for (const entry of readStarted(file)) profiles.add(entry.profile);
    }
    for (const profile of profiles) {
      try {
        for (const pid of profileProcessIds(realListing(path.basename(profile)), { profileName: path.basename(profile) })) {
          try { process.kill(pid, "SIGKILL"); } catch { /* ended meanwhile */ }
        }
      } catch { /* the list cannot be read: the stand-in ends by itself after its lifetime */ }
      rmSync(profile, { recursive: true, force: true });
    }
    for (const folder of scratchFolders.splice(0)) rmSync(folder, { recursive: true, force: true });
  }, 120_000);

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
  }, 120_000);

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
  }, 120_000);

  it("fails within the limit when the second process runs and never writes the port, and stops it and removes the profile", async () => {
    const { pidFile, options } = standInOptions(["--fake-relaunch", "--fake-no-port", "--fake-lifetime-ms=600000"], { startMs: START_MS, afterExitMs: 1_500 });
    const started = Date.now();
    await expect(launchBrowser(options)).rejects.toThrow(/ended with code 0, and the process that took over did not start listening within \d+(\.\d+)? s/);
    // The shorter limit after the exit ended the wait, not the long one.
    expect(Date.now() - started).toBeLessThan(WELL_UNDER_START);

    const second = readStarted(pidFile).find(entry => entry.role === "second")!;
    expect(second).toBeDefined();
    expect(await until(() => !isRunning(second.pid))).toBe(true);
    expect(existsSync(second.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, CEILING_MS);

  it("fails with its own message when the process it started never listens and never ends, and stops it", async () => {
    const { pidFile, options } = standInOptions(["--fake-no-port"], { startMs: 1_000 });
    await expect(launchBrowser(options)).rejects.toThrow(/did not start listening within 1 s/);
    const [only] = readStarted(pidFile);
    expect(await until(() => !isRunning(only!.pid))).toBe(true);
    expect(existsSync(only!.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("fails with the message for 'ended and nothing followed', after the shorter wait", async () => {
    const { pidFile, options } = standInOptions(["--fake-exit-now=3"], { startMs: START_MS, afterExitMs: 1_000 });
    const started = Date.now();
    await expect(launchBrowser(options)).rejects.toThrow(/ended with code 3 and nothing took over/);
    expect(Date.now() - started).toBeLessThan(WELL_UNDER_START);
    const [only] = readStarted(pidFile);
    expect(existsSync(only!.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, CEILING_MS);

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
      await expect(launchBrowser({ browserPath: notAProgram, limits: { startMs: START_MS } })).rejects.toThrow(/could not be started/);
      expect(Date.now() - started).toBeLessThan(WELL_UNDER_START);
      expect(readdirSync(profiles)).toEqual([]);
    } finally {
      for (const [key, previous] of Object.entries(saved)) {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    }
    expect(bystanderIsRunning()).toBe(true);
  }, CEILING_MS);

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
  }, 120_000);

  // ---- a list of processes that cannot be read is not an empty list

  /** Runs `action` with what it writes to stderr collected, and not shown. */
  const collectingStderr = async (action: () => Promise<unknown>) => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      lines.push(String(chunk));
      return true;
    }) as never);
    try {
      await action();
    } finally {
      spy.mockRestore();
    }
    return lines;
  };
  const unreadable = () => { throw new Error("the list is out of reach"); };

  it("does not take a list that cannot be read for an empty one: close() keeps looking until its limit, even though the browser quit at once, and says so", async () => {
    // This browser ends on Browser.close, so only the unreadable list keeps close() waiting.
    const { options } = standInOptions([], { closeMs: 1_500, settleMs: 400 });
    const browser = await launchBrowser({ ...options, listingOverride: unreadable });

    const closing = Date.now();
    const lines = await collectingStderr(() => browser.close());
    expect(Date.now() - closing).toBeGreaterThanOrEqual(1_400);
    expect(existsSync(browser.profile)).toBe(false);
    const said = lines.filter(line => line.includes(browser.profile));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/may still be running/);
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("stops the process it started through its handle even when the list cannot be read, and says a browser may still be running", async () => {
    const { pidFile, options } = standInOptions(["--fake-ignore-close"], { closeMs: 1_500, settleMs: 400 });
    const browser = await launchBrowser({ ...options, listingOverride: unreadable });
    const [only] = readStarted(pidFile);

    const lines = await collectingStderr(() => browser.close());
    // The process it started goes through its handle, which needs no list.
    expect(await until(() => !isRunning(only!.pid))).toBe(true);
    expect(existsSync(browser.profile)).toBe(false);

    const said = lines.filter(line => line.includes(browser.profile));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/may still be running/);
    expect(said[0]).toMatch(/could not be read/);
    expect(said[0]!.trimEnd()).not.toContain("\n");
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("reads again after a list that cannot be read: one that fails once and then works finds the second process, stops it, and says nothing", async () => {
    const { pidFile, options } = standInOptions(["--fake-relaunch", "--fake-ignore-close", "--fake-delay-ms=300"], { closeMs: 1_500 });
    let reads = 0;
    const failsOnce = (profileName: string) => {
      reads += 1;
      if (reads === 1) throw new Error("the first look fails");
      return realListing(profileName);
    };
    const browser = await launchBrowser({ ...options, listingOverride: failsOnce });
    const second = readStarted(pidFile).find(entry => entry.role === "second")!;
    expect(isRunning(second.pid)).toBe(true);

    const lines = await collectingStderr(() => browser.close());
    // The first look failed, and that was not taken for "none left": there was a second look.
    expect(reads).toBeGreaterThan(1);
    expect(await until(() => !isRunning(second.pid))).toBe(true);
    expect(existsSync(browser.profile)).toBe(false);
    expect(lines.filter(line => line.includes("may still be running"))).toEqual([]);
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("says a browser may still be running when a process is still in the list after the stop", async () => {
    const { options } = standInOptions([], { closeMs: 500, settleMs: 400 });
    // A number that no system hands out, so nothing real is stopped, and that never leaves the list.
    const stuck = (profileName: string) => `2000000000 /opt/browser/browser --headless=new --user-data-dir=/tmp/${profileName}\n`;
    const browser = await launchBrowser({ ...options, listingOverride: stuck });

    const lines = await collectingStderr(() => browser.close());
    const said = lines.filter(line => line.includes(browser.profile));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/may still be running/);
    expect(said[0]).toMatch(/still there after the stop/);
    expect(existsSync(browser.profile)).toBe(false);
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("says the same from the quick cleanup after a failed start, stops the process it started, and does not throw", async () => {
    const { pidFile, options } = standInOptions(["--fake-no-port"], { startMs: 800, settleMs: 400 });
    let failure: unknown;
    const lines = await collectingStderr(async () => {
      try {
        await launchBrowser({ ...options, listingOverride: unreadable });
      } catch (error) {
        failure = error;
      }
    });
    // The failed start is the error that comes out; the cleanup adds a line and no error of its own.
    expect((failure as Error).message).toMatch(/did not start listening/);
    const [only] = readStarted(pidFile);
    expect(await until(() => !isRunning(only!.pid))).toBe(true);
    expect(existsSync(only!.profile)).toBe(false);

    const said = lines.filter(line => line.includes(only!.profile));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/may still be running/);
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("never throws from a cleanup, whatever the replacement listing does", async () => {
    for (const listingOverride of [() => { throw undefined; }, () => 42, () => Promise.resolve("1 x"), () => { throw "text"; }]) {
      const { options } = standInOptions(["--fake-no-port"], { startMs: 500, settleMs: 200 });
      const lines = await collectingStderr(async () => {
        await expect(launchBrowser({ ...options, listingOverride: listingOverride as never })).rejects.toThrow(/did not start listening/);
      });
      expect(lines.filter(line => line.includes("may still be running"))).toHaveLength(1);
    }
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);

  it("never touches the other check's browser, whose folder also starts with chemdraft-smoke-", async () => {
    // The stand-in has been running through every test above; it has to be there still, with its folder.
    expect(path.basename(bystanderProfile)).toMatch(/^chemdraft-smoke-/);
    expect(bystanderIsRunning()).toBe(true);
    // And after one more full run, with a second that has to be hunted down.
    const { options } = standInOptions(["--fake-relaunch", "--fake-ignore-close"], { closeMs: 300 });
    const browser = await launchBrowser(options);
    await browser.close();
    expect(bystanderIsRunning()).toBe(true);
  }, 120_000);
});
