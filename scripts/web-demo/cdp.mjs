/**
 * Starts a real Chrome or Edge, headless, with a throwaway profile, and talks to it over its debugging
 * protocol on Node's built-in WebSocket. No package. Used by scripts/smoke-web-demo.mjs.
 *
 * A browser may start itself again and let the process we started end (Edge does, from an administrator window
 * on Windows). So the processes that are ours are the one this module started and every process whose command
 * line has `--user-data-dir` with this run's own profile folder, matched on the folder's own random name. Never
 * a search by program name, and never the prefix `chemdraft-smoke-` alone: another check, or the user's own
 * Chrome or Edge, is never touched.
 *
 * Cleanup is part of the contract: `browser.close()` asks the browser to quit, waits until none of those
 * processes is left, stops what remains, removes the profile, and is safe to call twice. The same stop, in
 * a quick synchronous form, runs after a failed start and when Node exits or gets Ctrl-C, so after a failed or
 * interrupted check the browser is stopped and its profile removed (a profile that cannot be removed at once is
 * left to the system's clearing of temporary files).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function onPath(names) {
  const directories = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const name of names) {
    for (const directory of directories) {
      for (const extension of extensions) {
        const candidate = path.join(directory, name + extension);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

/** Where Chrome or Edge usually is on this platform, in the order tried. `explicit` (--browser) and CHROME_PATH come first. */
export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === "darwin") {
    const apps = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Chromium.app/Contents/MacOS/Chromium"];
    return apps.flatMap(app => [path.posix.join("/Applications", app), path.posix.join(os.homedir(), "Applications", app)]);
  }
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean);
    const parts = [["Google", "Chrome", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"], ["Chromium", "Application", "chrome.exe"]];
    return parts.flatMap(part => roots.map(root => path.win32.join(root, ...part)));
  }
  return [];
}

export function findBrowser(explicit) {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`--browser ${explicit} does not exist`);
    return explicit;
  }
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const found = browserCandidates().find(candidate => existsSync(candidate));
  if (found) return found;
  const onLinux = process.platform === "win32" || process.platform === "darwin" ? undefined
    : onPath(["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "msedge"]);
  if (onLinux) return onLinux;
  throw new Error("no Chrome or Edge found; pass --browser <path to chrome, chromium or msedge>");
}

// ---------------------------------------------------------------- which processes are ours

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The process numbers in `listing` that use the profile folder named `profileName`. `listing` has one process a
 * line, `<number> <command line>` (what `ps` prints with these columns, and what the Windows script below prints;
 * CRLF is fine, and a process with no command line, which Windows allows, has a number and nothing after it). A
 * process is ours when its command line has `--user-data-dir=`, then a path whose last folder is `profileName`
 * (any form of the rest of the path: quoted or not, short 8.3 names, any case of the drive letter). `ownPid`, this
 * Node process, is never in the answer. Windows paths are not case-sensitive; the others are.
 */
export function profileProcessIds(listing, { profileName, ownPid = process.pid, platform = process.platform } = {}) {
  if (!profileName) return [];
  // The path may hold spaces and apostrophes (inside quotes, or not: ps shows no quotes), but it ends at a double quote or at the next flag.
  const uses = new RegExp(`--user-data-dir="?(?:(?! --)[^"])*?[\\\\/]${escapeRegExp(profileName)}(?=$|["\\s\\\\/])`, platform === "win32" ? "i" : "");
  const ids = [];
  for (const line of String(listing).split(/\r?\n/)) {
    const match = /^\s*(\d+)(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid !== ownPid && uses.test(match[2] ?? "")) ids.push(pid);
  }
  return ids;
}

const PROFILE_NAME_VARIABLE = "CHEMDRAFT_SMOKE_PROFILE_NAME";
// Single quotes only, so the text survives Windows' handling of a command line. The folder's name is in the
// environment, not here, so this process's own command line never holds it. CommandLine is null for some processes.
const WINDOWS_LISTING_SCRIPT = [
  "Get-CimInstance Win32_Process",
  `Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:${PROFILE_NAME_VARIABLE}, [StringComparison]::OrdinalIgnoreCase) -ge 0 }`,
  "ForEach-Object { '{0} {1}' -f $_.ProcessId, ($_.CommandLine -replace '[\\r\\n]+', ' ') }"
].join(" | ");
const LISTING_TIMEOUT_MS = 20_000;

/**
 * The program that lists processes in the form `profileProcessIds` reads: `ps` on macOS and Linux (BSD options
 * without a dash, which both accept), PowerShell and CIM on Windows (it prints only the processes whose command
 * line holds the folder's name). Returns { file, args, env }.
 */
export function listingCommand(profileName, platform = process.platform, env = process.env) {
  if (platform === "win32") {
    return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LISTING_SCRIPT], env: { ...env, [PROFILE_NAME_VARIABLE]: profileName } };
  }
  return { file: "ps", args: ["axww", "-o", "pid=", "-o", "command="], env };
}

/** The listing, waiting for it (a cleanup at exit cannot). Throws when the program cannot run or fails. */
function listProcessesSync(profileName) {
  const { file, args, env } = listingCommand(profileName);
  const result = spawnSync(file, args, { env, encoding: "utf8", timeout: LISTING_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} ended with ${result.status ?? result.signal}`);
  return result.stdout;
}

/** The same without blocking, so the process we are waiting for can end meanwhile. */
function listProcesses(profileName) {
  return new Promise((resolve, reject) => {
    const { file, args, env } = listingCommand(profileName);
    let lister;
    try {
      lister = spawn(file, args, { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch (error) {
      reject(error);
      return;
    }
    let output = "";
    const timer = setTimeout(() => { lister.kill(); reject(new Error(`${file} took more than ${LISTING_TIMEOUT_MS / 1000} s`)); }, LISTING_TIMEOUT_MS);
    lister.stdout.setEncoding("utf8");
    lister.stdout.on("data", chunk => { output += chunk; });
    lister.once("error", error => { clearTimeout(timer); reject(error); });
    lister.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error(`${file} ended with ${code}`));
    });
  });
}

/** Ends these processes, and on Windows what they started. Never this process, and never a number that could name a group. */
function stopProcesses(pids) {
  const targets = [...new Set(pids)].filter(pid => Number.isInteger(pid) && pid > 1 && pid !== process.pid);
  if (targets.length === 0) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", [...targets.flatMap(pid => ["/PID", String(pid)]), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  for (const pid of targets) {
    try { process.kill(pid, "SIGKILL"); } catch { /* it ended already */ }
  }
}

const seconds = ms => `${Number((ms / 1000).toFixed(1))} s`;

/**
 * Starts the browser and the connection. Returns the browser object (see below).
 *
 * `argsBefore` goes in front of the browser's own arguments, so a test can start a stand-in as
 * `node <stand-in> <the browser's arguments>` (`browserPath: process.execPath`, `argsBefore: [standIn]`).
 * `limits` (milliseconds): `startMs` how long to wait for the debugging port (30 s); `afterExitMs` how long to keep
 * waiting once the process we started has ended (15 s); `quitMs` how long to wait for the answer to Browser.close
 * (3 s); `closeMs` how long `close()` waits for every process to end on its own before it stops what is left (8 s).
 */
export async function launchBrowser({ browserPath, width = 1440, height = 900, extraArgs = [], argsBefore = [], limits = {} } = {}) {
  const { startMs = 30_000, afterExitMs = 15_000, quitMs = 3_000, closeMs = 8_000 } = limits;
  const pollMs = 100;
  const executable = findBrowser(browserPath);
  const profile = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
  // The folder's own random name: Windows may write the rest of the path in another form.
  const profileName = path.basename(profile);
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

  let child;
  try {
    child = spawn(executable, [
      ...argsBefore,
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      // A container runs as root, where Chrome refuses to start with its sandbox.
      ...(isRoot ? ["--no-sandbox"] : []),
      ...extraArgs,
      "about:blank"
    ], { stdio: "ignore" });
  } catch (error) {
    // Some failures to start are thrown, others come as an "error" event; both end here.
    try { removeProfile(); } catch { /* temp folder; the OS clears it */ }
    throw new Error(`the browser (${executable}) could not be started: ${error.message}`);
  }

  let startError;
  let endedAt;
  child.on("error", error => { startError = error; });
  child.once("exit", () => { endedAt = Date.now(); });
  // Not an "exit" flag of our own: exitCode and signalCode are set the moment Node reaps the process, so a
  // number that the system has handed to another process since is never taken for ours.
  const startedIsRunning = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  const startedNumbers = () => (startedIsRunning() ? [child.pid] : []);

  /** The process numbers that are ours right now, or undefined as `found` when the list could not be read. */
  const searchSync = () => {
    try { return profileProcessIds(listProcessesSync(profileName), { profileName }); } catch { return undefined; }
  };
  const oursSync = () => [...new Set([...startedNumbers(), ...(searchSync() ?? [])])];
  const oursNow = async () => {
    let found;
    try { found = profileProcessIds(await listProcesses(profileName), { profileName }); } catch { found = []; }
    return [...new Set([...startedNumbers(), ...found])];
  };

  let cleaned = false;
  const quickCleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stopProcesses(oursSync());
    try { removeProfile(); } catch { /* temp folder; the OS clears it */ }
  };
  const onSignal = () => { quickCleanup(); process.exit(130); };
  const attach = () => {
    process.once("exit", quickCleanup);
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  };
  const detach = () => {
    process.removeListener("exit", quickCleanup);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };
  attach();

  /** Why there is no debugging port, in words that say which case it was. Called once, when the wait is over. */
  const explainNoPort = () => {
    if (endedAt === undefined) return `the browser (${executable}) did not start listening within ${seconds(startMs)}`;
    const how = child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`;
    const waited = seconds(Date.now() - endedAt);
    const others = searchSync();
    if (others === undefined) {
      return `the browser (${executable}) ended with ${how} and no debugging port appeared within ${waited} after that (the list of processes could not be read, so it is not known whether another one took over)`;
    }
    if (others.length > 0) return `the browser (${executable}) ended with ${how}, and the process that took over did not start listening within ${waited}`;
    return `the browser (${executable}) ended with ${how} and nothing took over: no debugging port appeared within ${waited}, and no process uses this run's profile`;
  };

  let socket;
  try {
    // With port 0 the browser picks one and writes it to DevToolsActivePort in the profile. A browser that starts
    // itself again lets the first process end, so the file is awaited after that too, but not for as long.
    const startedAt = Date.now();
    let endpoint;
    while (!endpoint) {
      if (startError) throw new Error(`the browser (${executable}) could not be started: ${startError.message}`);
      try {
        const [port, route] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        if (port && route) endpoint = `ws://127.0.0.1:${port.trim()}${route.trim()}`;
      } catch { /* not written yet */ }
      if (endpoint) break;
      const limit = endedAt === undefined ? startedAt + startMs : Math.min(startedAt + startMs, endedAt + afterExitMs);
      if (Date.now() >= limit) throw new Error(explainNoPort());
      await sleep(pollMs);
    }

    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("could not connect to the browser's debugging port")), { once: true });
    });
  } catch (error) {
    quickCleanup();
    detach();
    throw error;
  }

  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      const wait = pending.get(message.id);
      pending.delete(message.id);
      if (wait) message.error ? wait.reject(new Error(`${wait.method}: ${message.error.message}`)) : wait.resolve(message.result ?? {});
    } else {
      for (const listener of listeners) listener(message);
    }
  });

  /** One protocol call. `sessionId` is a tab or a worker; leave it out to talk to the browser itself. */
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: the browser connection is closed`));
    const id = ++nextId;
    pending.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  const shutDown = async () => {
    // Ask politely over the connection. The browser may drop it as it quits.
    let timer;
    try {
      await Promise.race([send("Browser.close"), new Promise(resolve => { timer = setTimeout(resolve, quitMs); })]);
    } catch { /* it may drop the connection as it quits */ }
    clearTimeout(timer);
    try { socket.close(); } catch { /* already closed */ }
    // Wait, up to a limit, until none of ours is left. One look at the list costs about a second on Windows, so
    // the looks follow each other with a pause and never overlap.
    const deadline = Date.now() + closeMs;
    let left = await oursNow();
    while (left.length > 0 && Date.now() < deadline) {
      await sleep(Math.max(pollMs, 400));
      left = await oursNow();
    }
    // Whatever is left is stopped. The list is read again right before: process numbers are reused.
    if (left.length > 0) {
      stopProcesses(oursSync());
      for (let waited = 0; startedIsRunning() && waited < 2000; waited += 100) await sleep(100);
    }
    try { removeProfile(); } catch (error) { process.stderr.write(`smoke: could not remove ${profile}: ${error.message}\n`); }
    cleaned = true;
    detach();
  };

  let closing;
  const browser = {
    send,
    /** Calls `listener({ method, params, sessionId })` for every event. Returns a function that stops it. */
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Stops the browser and everything that took its place, and removes the profile. A second call waits for the first. */
    close() {
      closing ??= shutDown();
      return closing;
    },
    executable,
    profile
  };
  return browser;
}

/**
 * A tab: opens one, attaches to it and to every worker it starts, and gathers what a check needs to see
 * (requests, console errors, policy blocks, downloads, dialogs, worker scripts). Returns the page object.
 */
export async function openPage(browser, { width = 1440, height = 900, downloadDirectory } = {}) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const call = (method, params = {}) => browser.send(method, params, sessionId);

  const seen = { requests: [], problems: [], blocked: [], workers: [], downloads: [], dialogs: [], failedRequests: [] };
  const sessions = new Map([[sessionId, "page"]]);
  const requestSessions = new Map();

  const describe = (args = []) => args.map(arg => arg.value ?? arg.description ?? arg.type).join(" ");
  const POLICY_WORDS = /content security policy|violates the following|refused to (?:load|connect|create|execute|apply)|blocked by csp|permissions policy|permissions-policy/i;

  browser.onEvent(event => {
    const source = sessions.get(event.sessionId);
    if (!source) return;
    const params = event.params ?? {};
    switch (event.method) {
      case "Network.requestWillBeSent":
        seen.requests.push({ url: params.request.url, source, type: params.type });
        break;
      case "Network.loadingFailed":
        seen.failedRequests.push({ requestId: params.requestId, error: params.errorText, blockedReason: params.blockedReason, source });
        if (params.blockedReason) seen.blocked.push(`${source}: a request was blocked (${params.blockedReason}${params.corsErrorStatus ? `, ${params.corsErrorStatus.corsError}` : ""})`);
        break;
      case "Runtime.exceptionThrown":
        seen.problems.push(`${source}: uncaught ${String(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text).split("\n")[0].slice(0, 300)}`);
        break;
      case "Runtime.consoleAPICalled": {
        const text = describe(params.args);
        if (params.type === "error") seen.problems.push(`${source}: console.error ${text.slice(0, 300)}`);
        else if (params.type === "warning" && POLICY_WORDS.test(text)) seen.blocked.push(`${source}: ${text.slice(0, 300)}`);
        break;
      }
      case "Log.entryAdded": {
        const entry = params.entry;
        const text = `${entry.text}${entry.url ? ` (${entry.url})` : ""}`;
        if (POLICY_WORDS.test(entry.text) || entry.source === "security") seen.blocked.push(`${source}: ${text.slice(0, 300)}`);
        else if (entry.level === "error") seen.problems.push(`${source}: ${entry.source} error ${text.slice(0, 300)}`);
        break;
      }
      case "Audits.issueAdded": {
        const issue = params.issue;
        if (issue.code === "ContentSecurityPolicyIssue") {
          const details = issue.details.contentSecurityPolicyIssueDetails;
          seen.blocked.push(`${source}: policy issue ${details.violatedDirective} blocked ${details.blockedURL ?? "(inline)"}`);
        }
        break;
      }
      case "Page.javascriptDialogOpening":
        seen.dialogs.push({ type: params.type, message: params.message });
        // Answered at once (Leave, OK), or the page would wait for ever. What was asked is kept in seen.dialogs.
        call("Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined);
        break;
      case "Browser.downloadWillBegin":
        seen.downloads.push({ name: params.suggestedFilename, url: params.url });
        break;
      case "Target.attachedToTarget": {
        const info = params.targetInfo;
        const child = params.sessionId;
        if (!["worker", "shared_worker", "service_worker"].includes(info.type)) {
          // Not a worker (an iframe, say): let it run, we do not follow it.
          browser.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => undefined);
          break;
        }
        sessions.set(child, `worker ${info.url.replace(/^.*\//, "").slice(0, 60)}`);
        seen.workers.push(info.url);
        // Listen before its first line runs, then let it run. Whatever fails, it must be let go: it waits for us.
        (async () => {
          await Promise.allSettled(["Runtime.enable", "Log.enable", "Network.enable"].map(method => browser.send(method, {}, child)));
          await browser.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, child).catch(() => undefined);
          await browser.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => undefined);
        })();
        break;
      }
      default:
    }
  });
  // Downloads are a browser-wide event, whichever tab; it has no sessionId.
  browser.onEvent(event => {
    if (event.method === "Browser.downloadWillBegin" && !event.sessionId) {
      seen.downloads.push({ name: event.params.suggestedFilename, url: event.params.url });
    }
  });

  await Promise.all(["Page.enable", "Runtime.enable", "Network.enable", "Log.enable", "Audits.enable"].map(method => call(method)));
  await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  // A headless tab may think it has no focus, and then the clipboard refuses to be read.
  await call("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
  if (downloadDirectory) {
    await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDirectory, eventsEnabled: true });
  }

  const mouse = (type, x, y, extra = {}) =>
    call("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mouseReleased" || type === "mouseMoved" ? 0 : 1, clickCount: 1, ...extra });

  const page = {
    sessionId,
    seen,
    call,
    sleep,
    async evaluate(expression) {
      const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).split("\n")[0]);
      return result.result.value;
    },
    async navigate(url) {
      // Page.navigate answers once the new document has taken over (or failed).
      const result = await call("Page.navigate", { url });
      if (result.errorText) throw new Error(`could not open ${url}: ${result.errorText}`);
      await page.waitFor("document.readyState === 'complete'", { timeout: 60_000, what: "the page to finish loading" });
    },
    /** Polls `expression` (run in the page) until it is truthy. Returns its value, or throws naming `what`. */
    async waitFor(expression, { timeout = 30_000, interval = 150, what = expression } = {}) {
      const deadline = Date.now() + timeout;
      let last;
      while (Date.now() < deadline) {
        try {
          last = await page.evaluate(expression);
          if (last) return last;
        } catch (error) {
          last = error.message;
        }
        await sleep(interval);
      }
      throw new Error(`timed out after ${Math.round(timeout / 1000)} s waiting for ${what}${typeof last === "string" ? ` (last: ${last.slice(0, 120)})` : ""}`);
    },
    /** The centre of the first element for which `predicateSource` (JS text of a function of one element) is true. */
    async centerOf(selector, predicateSource = "() => true") {
      return page.evaluate(`(() => {
        const keep = (${predicateSource});
        const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(candidate => {
          const box = candidate.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && keep(candidate);
        });
        if (!element) return null;
        const box = element.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      })()`);
    },
    async click(x, y, extra) {
      await mouse("mouseMoved", x, y);
      await mouse("mousePressed", x, y, extra);
      await mouse("mouseReleased", x, y, extra);
    },
    mouse,
    /** A key press with a real key event. `modifiers`: 1 Alt, 2 Control, 4 Meta, 8 Shift. */
    async key(key, code, keyCode, modifiers = 0, commands) {
      // An editing command (paste, copy) rides on a keyDown, as in a real press of the chord.
      await call("Input.dispatchKeyEvent", { type: commands ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(commands ? { commands } : {}) });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers });
    },
    async setViewport(newWidth, newHeight) {
      await call("Emulation.setDeviceMetricsOverride", { width: newWidth, height: newHeight, deviceScaleFactor: 1, mobile: false });
    },
    /**
     * Reloads and says whether the browser asked "Leave site?" (a beforeunload dialog). The dialog is
     * answered with Leave by the handler above; Page.reload returns once it has been.
     */
    async reloadAndSeeDialog() {
      const before = seen.dialogs.length;
      await call("Page.reload");
      await sleep(300);
      return seen.dialogs.slice(before).some(dialog => dialog.type === "beforeunload");
    },
    async screenshot(file, writeFile) {
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFile(file, Buffer.from(data, "base64"));
    },
    /** Forgets what was seen so far (the lists are emptied in place). */
    forget() {
      for (const list of Object.values(seen)) list.length = 0;
    }
  };
  return page;
}
