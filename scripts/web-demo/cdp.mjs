/**
 * Starts a browser with a temporary profile and connects to its debugging port.
 * Shutdown removes the profile only with proof of closure; otherwise it leaves it and warns once.
 * If the reported process number is our child's, its exit is enough. Otherwise, including when the
 * number is unknown, closure needs a close reply, a dropped connection and our child's exit. A failed
 * launch removes the profile only when no process started. A stop signal always warns. A replacement
 * that answers, drops the connection and keeps running cannot be recognized.
 * An open connection to a frozen browser may keep Node alive after close().
 */
import { spawn } from "node:child_process";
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

/** Start a browser. argsBefore lets tests start a stand-in program. */
export async function launchBrowser({ browserPath, width = 1440, height = 900, extraArgs = [], argsBefore = [], limits = {} } = {}) {
  const { startMs = 30_000, afterExitMs = 15_000, connectMs = 10_000, quitMs = 3_000, closeMs = 8_000, processInfoMs = 1_000 } = limits;
  const executable = findBrowser(browserPath);
  const profile = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
  const say = text => { try { process.stderr.write(text); } catch { /* no stderr */ } };
  const remove = () => {
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch (error) { say(`smoke: could not remove ${profile}: ${error.message}\n`); }
  };
  let warned = false;
  const warn = () => { if (!warned) { warned = true; say(`smoke: a browser may still be running with the profile folder ${profile}; look for it by hand and read its command line before stopping it.\n`); } };
  let child;
  try {
    child = spawn(executable, [...argsBefore, "--headless=new", "--remote-debugging-port=0",
      `--user-data-dir=${profile}`, `--window-size=${width},${height}`, "--no-first-run",
      "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
      "--disable-component-update", "--disable-sync",
      ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []),
      ...extraArgs, "about:blank"], { stdio: "ignore" });
  } catch (error) {
    remove();
    throw new Error(`the browser (${executable}) could not be started: ${error.message}`);
  }
  let startError, endedAt, socket, closing, browserPid;
  let connected = false, dropped = false, cleaned = false, signaled = false, proof = false;
  child.on("error", error => { startError = error; });
  child.once("exit", () => { endedAt = Date.now(); });
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  const stop = () => { if (running()) { try { child.kill("SIGKILL"); } catch { /* already ended */ } } };
  const wait = async (condition, ms) => {
    const deadline = Date.now() + ms;
    while (!condition() && Date.now() < deadline) await sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    return condition();
  };
  const startupCleanup = async () => {
    if (child.pid === undefined) { remove(); return; }
    if (running()) { stop(); await wait(() => endedAt !== undefined, 10_000); }
    warn();
  };
  const detach = () => {
    process.removeListener("exit", onExit);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };
  const onExit = () => {
    if (!cleaned && running()) stop();
    if (!cleaned || !proof || signaled) warn();
  };
  const onSignal = () => {
    warn();
    if (signaled) process.exit(130);
    signaled = true;
    void close().finally(() => process.exit(130));
  };
  process.on("exit", onExit);
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const pending = new Map(), listeners = new Set();
  let nextId = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (dropped || socket?.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: the browser connection was closed`));
    const id = ++nextId;
    pending.set(id, { resolve, reject, method });
    try { socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
    catch { pending.delete(id); reject(new Error(`${method}: the browser connection was closed`)); }
  });
  const finish = () => {
    try { socket?.close(); } catch { /* already closed */ }
    child.unref();
    cleaned = true;
    detach();
  };
  const close = () => {
    closing ??= (async () => {
      try {
        if (!connected) {
          await startupCleanup();
        } else {
          const ownProcess = () => browserPid !== undefined && browserPid === child.pid;
          let answered = false, stopped = false;
          let timer;
          try { await Promise.race([send("Browser.close").then(() => { answered = true; }), new Promise(resolve => { timer = setTimeout(resolve, quitMs); })]); }
          catch { /* the browser may drop the connection first */ }
          clearTimeout(timer);
          const closed = () => ownProcess() ? endedAt !== undefined : !stopped && answered && dropped && endedAt !== undefined;
          await wait(closed, closeMs);
          if ((browserPid === undefined || browserPid === child.pid) && running()) {
            stopped = true;
            stop();
            await wait(() => endedAt !== undefined, 10_000);
          }
          proof = closed();
          if (proof) remove(); else warn();
        }
      } catch { if (!proof) warn(); }
      finally { finish(); }
    })();
    return closing;
  };
  try {
    const startedAt = Date.now();
    let endpoint;
    while (!endpoint) {
      if (startError) throw new Error(`the browser (${executable}) could not be started: ${startError.message}`);
      try {
        const [port, route] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        if (port && route) endpoint = `ws://127.0.0.1:${port.trim()}${route.trim()}`;
      } catch { /* not written yet */ }
      if (endpoint) break;
      const deadline = endedAt === undefined ? startedAt + startMs : Math.min(startedAt + startMs, endedAt + afterExitMs);
      if (Date.now() >= deadline) {
        const reason = endedAt === undefined ? `did not start listening within ${startMs / 1000} s` : `ended with ${child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`} and no debugging port appeared`;
        throw new Error(`the browser (${executable}) ${reason}`);
      }
      await sleep(100);
    }
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out connecting to the browser's debugging port")), connectMs);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("could not connect to the browser's debugging port")); }, { once: true });
    });
    connected = true;
    socket.addEventListener("close", () => {
      dropped = true;
      for (const item of pending.values()) item.reject(new Error(`${item.method}: the browser connection was closed`));
      pending.clear();
    });
    socket.addEventListener("message", event => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const item = pending.get(message.id);
        pending.delete(message.id);
        if (item) message.error ? item.reject(new Error(`${item.method}: ${message.error.message}`)) : item.resolve(message.result ?? {});
      } else for (const listener of listeners) listener(message);
    });
    // The connected process may be a replacement for the child we started; failure only loses that knowledge.
    const processInfo = send("SystemInfo.getProcessInfo").then(result => {
      browserPid = result?.processInfo?.find(item => item.type === "browser")?.id;
    }, () => undefined);
    let processInfoTimer;
    await Promise.race([processInfo, new Promise(resolve => { processInfoTimer = setTimeout(resolve, processInfoMs); })]);
    clearTimeout(processInfoTimer);
  } catch (error) {
    await startupCleanup();
    finish();
    throw error;
  }
  return { send, onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); }, close, executable, profile };
}

/**
 * Holds back the requests whose address matches `urlPattern` (the Fetch domain's pattern: `*` stands for any text) on
 * every session in `sessions` (a Map of session id to a label, which may grow: pass a session that appears later to
 * `watch`). A held request neither arrives nor fails until `release` lets it go or `fail` fails it, so a check can
 * rely on a download that is as slow as it needs to be. `stop` lets everything go and turns the hold off: call it in a
 * finally. A request that is no longer there (its worker has ended) is skipped without an error.
 * `browser` needs `send(method, params, sessionId)` and `onEvent(listener)`, as the object from launchBrowser has.
 */
export async function holdRequests(browser, { urlPattern, sessions }) {
  const paused = [], watched = new Set(), problems = [];
  let letGo = false, stopped = false;
  const settle = (entry, method, params = {}) => {
    entry.done = true;
    return browser.send(method, { requestId: entry.requestId, ...params }, entry.sessionId).catch(() => undefined);
  };
  const unlisten = browser.onEvent(event => {
    if (event.method !== "Fetch.requestPaused" || !watched.has(event.sessionId)) return;
    const entry = { sessionId: event.sessionId, requestId: event.params.requestId, url: event.params.request.url, done: false };
    paused.push(entry);
    if (letGo) void settle(entry, "Fetch.continueRequest");
  });
  /** Starts holding on one more session. Call it before that session's first line runs. */
  const watch = async sessionId => {
    if (stopped || watched.has(sessionId)) return;
    watched.add(sessionId);
    try {
      await browser.send("Fetch.enable", { patterns: [{ urlPattern, requestStage: "Request" }] }, sessionId);
    } catch (error) {
      watched.delete(sessionId);
      problems.push(`${sessions.get(sessionId) ?? sessionId}: ${error.message}`);
    }
  };
  await Promise.all([...sessions.keys()].map(watch));
  const settleAll = async (method, params) => {
    const waiting = paused.filter(entry => !entry.done);
    letGo = true;
    await Promise.all(waiting.map(entry => settle(entry, method, params)));
    return waiting.map(entry => entry.url);
  };
  return {
    watch,
    /** The addresses held so far, in the order they were asked for. */
    requests: () => paused.map(entry => entry.url),
    /** Why a session could not be watched (a worker that was already gone, say). */
    problems: () => [...problems],
    /** Waits until at least one request is held. Says whether it was, within `ms`. */
    async arrived(ms) {
      const deadline = Date.now() + ms;
      while (paused.length === 0 && Date.now() < deadline) await sleep(50);
      return paused.length > 0;
    },
    /** Lets the held requests go on, and every later one that matches. Returns the addresses it released. */
    release: () => settleAll("Fetch.continueRequest"),
    /** Fails the held requests as a dropped connection would, and lets every later one that matches go on. */
    fail: () => settleAll("Fetch.failRequest", { errorReason: "ConnectionFailed" }),
    /** Lets everything go and turns the hold off on every session. Safe to call twice. */
    async stop() {
      if (stopped) return;
      await settleAll("Fetch.continueRequest");
      stopped = true;
      unlisten();
      await Promise.allSettled([...watched].map(sessionId => browser.send("Fetch.disable", {}, sessionId)));
      watched.clear();
    }
  };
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
  let holding;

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
          // A worker that starts while requests are held is watched before its first line runs.
          await Promise.resolve(holding).then(started => started?.watch(child), () => undefined);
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
    /**
     * Holds back every request for an address that matches `urlPattern` (`*` is any text), in the page and in every
     * worker of it, those that start later too. See holdRequests. Only one hold at a time; call `stop()` on it.
     */
    async holdRequests(urlPattern) {
      if (holding) throw new Error("requests are already being held");
      // Set before the first await: a worker that attaches meanwhile waits for it and is watched too.
      const starting = holding = holdRequests(browser, { urlPattern, sessions });
      let started;
      try { started = await starting; } catch (error) { holding = undefined; throw error; }
      return { ...started, stop: async () => { try { await started.stop(); } finally { if (holding === starting) holding = undefined; } } };
    },
    /** Forgets what was seen so far (the lists are emptied in place). */
    forget() {
      for (const list of Object.values(seen)) list.length = 0;
    }
  };
  return page;
}
