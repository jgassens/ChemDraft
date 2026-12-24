import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { launchBrowser } from "./cdp.mjs";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-browser.mjs");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (fn: () => boolean) => {
  for (let n = 0; n < 600 && !fn(); n++) await sleep(100);
  expect(fn()).toBe(true);
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
type Started = { role: string; pid: number; profile: string };
const setup = (flags: string[] = [], limits = {}) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "cdp-test-"));
  const file = path.join(folder, "started");
  const stopFile = path.join(folder, "stop");
  const entries = (): Started[] => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
  const cleanup = async () => {
    writeFileSync(stopFile, "stop");
    await until(() => entries().every(entry => !alive(entry.pid)));
    for (const entry of entries()) rmSync(entry.profile, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  };
  return { folder, entries, cleanup, options: { browserPath: process.execPath, argsBefore: [fixture], extraArgs: [...flags, `--fake-pid-file=${file}`, `--fake-stop-file=${stopFile}`], limits } };
};
const stderr = async (fn: () => Promise<void>) => {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
  try { await fn(); } finally { spy.mockRestore(); }
  return lines;
};

describe("browser shutdown", () => {
  it("stops the started browser when Node exits early", async () => {
    const test = setup();
    const modulePath = path.join(path.dirname(fixture), "..", "cdp.mjs");
    const script = `import { launchBrowser } from ${JSON.stringify(pathToFileURL(modulePath).href)}; await launchBrowser(${JSON.stringify(test.options)}); process.exit(1);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk; });
    const ended = new Promise<void>(resolve => child.once("exit", () => resolve()));
    try {
      await ended;
      const entry = test.entries()[0]!;
      await until(() => !alive(entry.pid));
      expect(errors).toBe(`smoke: a browser may still be running with the profile folder ${entry.profile}; look for it by hand and read its command line before stopping it.\n`);
      expect(existsSync(entry.profile)).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await ended;
      await test.cleanup();
    }
  }, 120_000);
  // Windows kill terminates the process immediately, so its signal handlers cannot run.
  it.skipIf(process.platform === "win32").each([1, 2])("warns after %i stop signals", async count => {
    const test = setup(["--fake-ignore-close"], { quitMs: 500, closeMs: 300 });
    const modulePath = path.join(path.dirname(fixture), "..", "cdp.mjs");
    const script = `import { launchBrowser } from ${JSON.stringify(pathToFileURL(modulePath).href)}; await launchBrowser(${JSON.stringify(test.options)}); console.log('ready');`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    const ended = new Promise<void>(resolve => child.once("exit", () => resolve()));
    try {
      await until(() => output.includes("ready"));
      child.kill("SIGINT");
      if (count === 2) { await sleep(100); child.kill("SIGINT"); }
      await ended;
      const profile = test.entries()[0]!.profile;
      expect(errors).toBe(`smoke: a browser may still be running with the profile folder ${profile}; look for it by hand and read its command line before stopping it.\n`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await ended;
      await test.cleanup();
    }
  }, 120_000);
  it("follows a replacement and leaves a bystander running", async () => {
    const other = setup();
    const test = setup(["--fake-relaunch"]);
    let bystander: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    try {
      bystander = await launchBrowser(other.options);
      browser = await launchBrowser(test.options);
      const second = test.entries().find(item => item.role === "second")!;
      expect(second.profile).toBe(browser.profile);
      expect(await browser.send("Test.ping", { n: 1 })).toEqual({ method: "Test.ping", params: { n: 1 } });
      expect(await stderr(() => browser!.close())).toEqual([]);
      await until(() => !alive(second.pid));
      expect(existsSync(browser.profile)).toBe(false);
      expect(alive(other.entries()[0]!.pid)).toBe(true);
    } finally {
      await browser?.close(); await bystander?.close();
      await other.cleanup(); await test.cleanup();
    }
  }, 120_000);

  it("closes an ordinary browser twice", async () => {
    const test = setup();
    try { const browser = await launchBrowser(test.options);
    const lines = await stderr(() => Promise.all([browser.close(), browser.close()]).then(() => undefined));
    expect(lines).toEqual([]);
    await browser.close();
    expect(existsSync(browser.profile)).toBe(false);
    await expect(browser.send("Test.ping")).rejects.toThrow(/connection was closed/);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("leaves a replacement that ignores close and names its profile", async () => {
    const test = setup(["--fake-relaunch", "--fake-ignore-close"], { closeMs: 300 });
    try { const browser = await launchBrowser(test.options);
    const second = test.entries().find(item => item.role === "second")!;
    const lines = await stderr(() => browser.close());
    expect(alive(second.pid)).toBe(true);
    expect(existsSync(browser.profile)).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(browser.profile);
    expect(lines[0]).toContain("command line");
    // Reconnect to the same stand-in and ask it to quit.
    const [port, route] = readFileSync(path.join(browser.profile, "DevToolsActivePort"), "utf8").trim().split("\n");
    const socket = new WebSocket(`ws://127.0.0.1:${port}${route}`);
    await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("connection failed")); });
    socket.send(JSON.stringify({ id: 1, method: "Fake.quit" }));
    await until(() => !alive(second.pid));
    rmSync(browser.profile, { recursive: true, force: true });
    } finally { await test.cleanup(); }
  }, 120_000);

  it("warns when a replacement drops the connection and stays running", async () => {
    const test = setup(["--fake-relaunch", "--fake-drop-close"], { closeMs: 300 });
    let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    try {
      browser = await launchBrowser(test.options);
      const second = test.entries().find(item => item.role === "second")!;
      const lines = await stderr(() => browser!.close());
      expect(alive(second.pid)).toBe(true);
      expect(existsSync(browser.profile)).toBe(true);
      expect(lines).toEqual([`smoke: a browser may still be running with the profile folder ${browser.profile}; look for it by hand and read its command line before stopping it.\n`]);
    } finally {
      if (browser) await browser.close();
      await test.cleanup();
    }
  }, 120_000);

  it("stops an ordinary browser that ignores close", async () => {
    const test = setup(["--fake-ignore-close"], { closeMs: 300 });
    try { const browser = await launchBrowser(test.options);
    await browser.close();
    expect(alive(test.entries()[0]!.pid)).toBe(false);
    expect(existsSync(browser.profile)).toBe(false);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("waits for an ordinary browser after it answers and disconnects", async () => {
    const test = setup(["--fake-answer-drop-close"], { closeMs: 300 });
    try {
      const browser = await launchBrowser(test.options);
      await browser.close();
      expect(alive(test.entries()[0]!.pid)).toBe(false);
      expect(existsSync(browser.profile)).toBe(false);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("leaves an unreachable replacement and names its profile in the error", async () => {
    const test = setup(["--fake-relaunch", "--fake-no-port"]);
    try {
    let message = "";
    const linesPromise = stderr(async () => { message = await launchBrowser({ ...test.options, limits: { afterExitMs: 300 } }).then(() => "", error => String(error.message)); });
    await until(() => test.entries().some(item => item.role === "second"));
    const second = test.entries().find(item => item.role === "second")!;
    const lines = await linesPromise;
    expect(message).toContain("no debugging port appeared");
    expect(lines).toEqual([`smoke: a browser may still be running with the profile folder ${second.profile}; look for it by hand and read its command line before stopping it.\n`]);
    expect(alive(second.pid)).toBe(true);
    expect(existsSync(second.profile)).toBe(true);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("rejects pending and later calls after the connection drops", async () => {
    const test = setup(); try { const browser = await launchBrowser(test.options);
    const pending = expect(browser.send("Fake.hang")).rejects.toThrow(/connection was closed/);
    const quitting = expect(browser.send("Fake.quit")).rejects.toThrow(/connection was closed/);
    await Promise.all([pending, quitting]);
    await expect(browser.send("Test.ping")).rejects.toThrow(/connection was closed/);
    await browser.close();
    } finally { await test.cleanup(); }
  }, 120_000);

  it("cleans a running browser with no port", async () => {
    const test = setup(["--fake-no-port"], { startMs: 10_000 });
    try {
    const launch = expect(launchBrowser(test.options)).rejects.toThrow(/did not start listening/);
    await until(() => test.entries().length > 0);
    await launch;
    const entry = test.entries()[0]!;
    expect(alive(entry.pid)).toBe(false);
    expect(existsSync(entry.profile)).toBe(false);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("cleans a running browser when the debugging connection times out", async () => {
    const test = setup(["--fake-stall-upgrade"], { connectMs: 500 });
    try {
    await expect(launchBrowser(test.options)).rejects.toThrow(/timed out connecting/);
    const entry = test.entries()[0]!;
    expect(alive(entry.pid)).toBe(false);
    expect(existsSync(entry.profile)).toBe(false);
    } finally { await test.cleanup(); }
  }, 120_000);

  it.each([0, 3])("warns after exit code %i before a port", async code => {
    const test = setup([`--fake-exit-now=${code}`], { afterExitMs: 300 });
    try {
      const lines = await stderr(async () => { await expect(launchBrowser(test.options)).rejects.toThrow(`ended with code ${code}`); });
      const profile = test.entries()[0]!.profile;
      expect(existsSync(profile)).toBe(true);
      expect(lines).toEqual([`smoke: a browser may still be running with the profile folder ${profile}; look for it by hand and read its command line before stopping it.\n`]);
    } finally { await test.cleanup(); }
  }, 120_000);

  it("reports a program that cannot start", async () => {
    const test = setup(); const executable = path.join(test.folder, "not-a-program.txt");
    writeFileSync(executable, "not a program", { mode: 0o644 });
    const temp = path.join(test.folder, "tmp"); mkdirSync(temp);
    const saved = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
    process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp;
    try {
      await expect(launchBrowser({ browserPath: executable })).rejects.toThrow(/could not be started/);
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
      rmSync(test.folder, { recursive: true, force: true });
    }
  }, 120_000);

  it("never lists or stops processes by number", () => {
    const source = readFileSync(path.join(path.dirname(fixture), "..", "cdp.mjs"), "utf8");
    for (const forbidden of ["taskkill", "powershell", "process.kill", "Win32_Process"]) expect(source).not.toContain(forbidden);
    expect(source).not.toMatch(/spawn(?:Sync)?\s*\(\s*["']ps["']/);
  });
});
