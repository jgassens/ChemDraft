/**
 * Starts a real Chrome or Edge, headless, with a throwaway profile, and talks to it over its debugging
 * protocol on Node's built-in WebSocket. No package. Used by scripts/smoke-web-demo.mjs.
 *
 * Cleanup is part of the contract: `browser.close()` ends the one process this module started (and,
 * on Windows, the processes it started), removes the profile, and is safe to call twice. It is also
 * run when Node exits or gets Ctrl-C, so after a failed or interrupted check the browser is stopped and its
 * profile removed (a profile that cannot be removed at once is left to the system's clearing of temporary files).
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

/** Starts the browser and the connection. Returns the browser object (see below). */
export async function launchBrowser({ browserPath, width = 1440, height = 900, extraArgs = [] } = {}) {
  const executable = findBrowser(browserPath);
  const profile = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-"));
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const child = spawn(executable, [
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

  let closed = false;
  let exited = false;
  child.once("exit", () => { exited = true; });
  child.once("error", () => { exited = true; });

  const removeProfile = () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const killChild = () => {
    if (exited || child.pid === undefined) return;
    // Only the process started here (and, on Windows, what it started). Never a search by name.
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGKILL");
  };
  const quickCleanup = () => { killChild(); try { removeProfile(); } catch { /* temp folder; the OS clears it */ } };
  const onSignal = () => { quickCleanup(); process.exit(130); };
  process.once("exit", quickCleanup);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let socket;
  try {
    // With port 0 the browser picks one and writes it to DevToolsActivePort in the profile.
    let endpoint;
    for (let attempt = 0; attempt < 150 && !endpoint; attempt++) {
      if (exited) throw new Error(`the browser (${executable}) exited before it was ready`);
      try {
        const [port, route] = readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n");
        if (port && route) endpoint = `ws://127.0.0.1:${port.trim()}${route.trim()}`;
      } catch { /* not written yet */ }
      if (!endpoint) await sleep(200);
    }
    if (!endpoint) throw new Error(`the browser (${executable}) did not start listening within 30 s`);

    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("could not connect to the browser's debugging port")), { once: true });
    });
  } catch (error) {
    quickCleanup();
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

  const browser = {
    send,
    /** Calls `listener({ method, params, sessionId })` for every event. Returns a function that stops it. */
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      try { await Promise.race([send("Browser.close"), sleep(3000)]); } catch { /* it may drop the connection as it quits */ }
      try { socket.close(); } catch { /* already closed */ }
      for (let waited = 0; !exited && waited < 5000; waited += 100) await sleep(100);
      killChild();
      for (let waited = 0; !exited && waited < 2000; waited += 100) await sleep(100);
      try { removeProfile(); } catch (error) { process.stderr.write(`smoke: could not remove ${profile}: ${error.message}\n`); }
      process.removeListener("exit", quickCleanup);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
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
