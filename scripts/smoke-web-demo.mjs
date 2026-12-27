#!/usr/bin/env node
/**
 * Drives the browser demo in a real Chrome or Edge and prints one line per check.
 *
 *   node scripts/smoke-web-demo.mjs [--url <address>] [--browser <path>] [--release] [--screenshots <folder>]
 *
 * Without --url it serves dist/web-demo-site on 127.0.0.1 itself (the same `_headers` rules Cloudflare
 * applies), after it has compared that folder with dist/web-demo-site.build.json (build-web-demo.mjs writes
 * both) and stopped if there is no record, the folder is not the one the record describes, or the record's
 * label is not the one this run wants (empty with --release, "preview" without). It prints the version and the
 * commit it is checking. With --url it checks a running copy, such as a preview address; the address may be the site's
 * or the page's (https://host/ or https://host/demo/), on any host: the address it is given is the one it checks (so
 * https://www.chemdraft.ai/demo/ works as well as https://chemdraft.ai/demo/). On a workers.dev host it requires
 * X-Robots-Tag: noindex on the page, a hashed file and a missing file; on any other host (this computer included) it
 * requires that header to be absent. Its first check fetches every file of dist/web-demo-site from that address and
 * compares each with the local file, so that a deploy that has not finished, or another build, cannot pass for this one
 * (the folder is first compared with its record, as above; with no build in the checkout, the files are not compared
 * and the output says so).
 *
 * It uses a throwaway browser profile, starts the browser headless, and speaks the browser's debugging
 * protocol over Node's own WebSocket: no package. The demo has no automation bridge, so everything is read
 * from the page itself (text, elements, the clipboard, downloads) and driven by real mouse and key events.
 *
 * Exit 0 when every check passed, 1 when any failed or the check could not run. Shutdown asks the browser to
 * close and removes its profile only with proof it closed. Otherwise it leaves the profile and warns; a stop signal always warns.
 * After Ctrl-C, a stop signal or the 15-minute limit, the download folder remains in the temporary folder.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findBrowser, launchBrowser, openPage } from "./web-demo/cdp.mjs";
import { checkFolderAgainstRecord } from "./web-demo/checks.mjs";
import { forbiddenMenuWord } from "./web-demo/menuWords.mjs";
import { pluginFolder, readPin } from "./web-demo/plugin.mjs";
import { compareServedBuild, describeDifferences } from "./web-demo/served.mjs";
import { headersFor, parseHeadersFile, serveSite } from "./web-demo/serve.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteFolder = path.join(repoRoot, "dist", "web-demo-site");
const recordFile = path.join(repoRoot, "dist", "web-demo-site.build.json");
const USAGE = "usage: node scripts/smoke-web-demo.mjs [--url <address>] [--browser <path>] [--release] [--screenshots <folder>]";

const ASPIRIN = "CC(=O)Oc1ccccc1C(=O)O";
const INSPECTOR = "core.molecularInspector";
const SIZES = [[1440, 780], [1280, 640], [1024, 700], [900, 700]];
// 900x700 is the smallest window that starts the demo. The Main toolbar may not fit there, so at that size only the
// demo bar is measured against the menus and tabs.
const BAR_ONLY_SIZE = [900, 700];
/** The 3D Workshop's settings panel in a browser (apps/desktop/src/documentWindow/workshop3d/Workshop3dPanel.tsx). */
const WORKSHOP_PANEL = '[data-workshop3d-panel="browser"]';
/** The model the Workshop draws on the page (Workshop3dLayer.tsx and model3d/livePaint.ts). */
const WORKSHOP_MODEL = '[data-workshop3d-live] [data-live-model3d="model"]';
/** How the status line and the panel begin when the 3D engine did not work (model3d/liveModel.ts). */
const WORKSHOP_CANT_PULL = "Atoms can't be pulled";
/** The panel of the built-in NMR predictor, and what the page shows while the plugin loads. */
const NMR_PANEL = '.plugin-panel[data-panel-id="panel.nmrPredictor.review"]';
const PLUGIN_LOADING = ".web-demo-plugin-loading";

function parseArguments(argv) {
  const options = { release: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next) throw new Error(`${argument} needs a value`);
      return next;
    };
    if (argument === "--url") options.url = value();
    else if (argument === "--browser") options.browser = value();
    else if (argument === "--screenshots") options.screenshots = path.resolve(value());
    else if (argument === "--release") options.release = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else throw new Error(`unknown argument "${argument}"`);
  }
  return options;
}

// ---------------------------------------------------------------- reporting

const results = [];
let helpShown = false;
function pass(name) {
  results.push({ name, ok: true });
  process.stdout.write(`ok    ${name}\n`);
}
function fail(name, reason) {
  results.push({ name, ok: false });
  process.stdout.write(`FAIL  ${name}: ${reason}\n`);
}
const info = text => process.stdout.write(`info  ${text}\n`);

/** Runs one check. A thrown error is a failure with its message, and the next check still runs. */
async function check(name, run) {
  try {
    const outcome = await run();
    if (outcome === false) fail(name, "it did not hold");
    else if (typeof outcome === "string") fail(name, outcome);
    else pass(name);
  } catch (error) {
    fail(name, error instanceof Error ? error.message : String(error));
  }
}

// ---------------------------------------------------------------- the page, by what a visitor sees

const objectCount = page => page.evaluate("new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size");
const bodyText = page => page.evaluate("document.body.innerText");
const statusText = page => page.evaluate("document.querySelector('[data-status-message]')?.textContent ?? ''");
/** Whether the demo bar's hint is on the page now (one look; a check that needs the hint gone has to wait or look again). */
const hintShown = async page => (await bodyText(page)).includes("Paste a SMILES such as");
const appDrawn = "!!document.querySelector('[role=menubar]') && !!document.querySelector('[data-toolset-id=\"core.main\"]')";

async function modifier(page) {
  // CmdOrCtrl: Command on a Mac, Control elsewhere. Meta is 4, Control 2.
  return (await page.evaluate("/Mac/i.test(navigator.platform)")) ? 4 : 2;
}

/** Clicks a toolbar or tab button by the start of its label, with a real mouse click. */
async function clickControl(page, label) {
  const point = await page.centerOf(
    "button, [role=button], [role=menuitem], [role=tab]",
    `element => ((element.getAttribute('aria-label') || element.title || element.textContent || '').trim()).startsWith(${JSON.stringify(label)})`
  );
  if (!point) throw new Error(`no visible control "${label}"`);
  await page.click(...point);
  await page.sleep(250);
}

/** Opens a menu path, such as ["Edit", "Copy As", "SMILES"]: a click on the bar, then a hover for each step and a click on the last. */
async function chooseMenu(page, ...names) {
  const top = await page.centerOf("[role=menubar] button", `element => element.textContent === ${JSON.stringify(names[0])} && !element.closest('[role=menu]')`);
  if (!top) throw new Error(`no menu "${names[0]}"`);
  await page.click(...top);
  await page.sleep(200);
  for (const name of names.slice(1)) {
    const item = await page.centerOf(
      "[role=menubar] [role=menu] [role^=menuitem]",
      `element => element.textContent.replace(/^✓/, '').trim().startsWith(${JSON.stringify(name)})`
    );
    if (!item) throw new Error(`no menu item "${name}" under ${names.join(" > ")}`);
    await page.mouse("mouseMoved", ...item);
    await page.sleep(200);
    if (name === names[names.length - 1]) await page.click(...item);
    await page.sleep(300);
  }
}

async function closeMenus(page) {
  await page.key("Escape", "Escape", 27);
  await page.sleep(150);
}

const inspectorOpen = `!!document.querySelector('[data-toolset-id="${INSPECTOR}"]')`;

/** Clicks the Inspector's close button (a real click) and waits until it is gone. Throws if there is no such button. */
async function clickInspectorClose(page) {
  await clickControl(page, "Close Molecular Inspector");
  await page.waitFor(`!(${inspectorOpen})`, { timeout: 10_000, what: "the Inspector to close" });
}

/** Closes the Inspector with its button, or does nothing when it is already closed. */
async function closeInspector(page) {
  if (await page.evaluate(inspectorOpen)) await clickInspectorClose(page);
}

/** Where a floating panel is, and how far its content runs past its frame (what an inner scroller clips does not count). */
const measurePanel = id => `(() => {
  const frame = document.querySelector('[data-toolset-id="${id}"]');
  if (!frame) return { error: 'no panel "${id}" on the page' };
  const box = frame.getBoundingClientRect();
  return {
    box: [box.left, box.top, box.right, box.bottom].map(Math.round),
    window: [innerWidth, innerHeight],
    inWindow: box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
    spillX: Math.max(0, frame.scrollWidth - frame.clientWidth),
    spillY: Math.max(0, frame.scrollHeight - frame.clientHeight)
  };
})()`;

/** The Inspector's frame and its close button, each as [left, top, right, bottom] and whether it is inside the window. */
const measureInspectorAndClose = `(() => {
  const frame = document.querySelector('[data-toolset-id="${INSPECTOR}"]');
  const close = frame?.querySelector('button[aria-label="Close Molecular Inspector"]');
  if (!frame) return { error: 'no Inspector on the page' };
  if (!close) return { error: "the Inspector has no close button" };
  const place = element => {
    const box = element.getBoundingClientRect();
    return { box: [box.left, box.top, box.right, box.bottom].map(Math.round), inside: box.width > 0 && box.height > 0 && box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5 };
  };
  return { window: [innerWidth, innerHeight], frame: place(frame), close: place(close) };
})()`;

async function loadFresh(page, url, { width, height } = {}) {
  if (width) await page.setViewport(width, height);
  await page.navigate(url);
  await page.waitFor(appDrawn, { timeout: 90_000, what: "the drawing window to appear" });
  // The hidden second line and late work (the automation bridge, if it were there) need a moment.
  await page.sleep(1000);
}

async function readClipboardText(page) {
  return page.evaluate("navigator.clipboard.readText()");
}

async function waitForFile(directory, extension, since, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = readdirSync(directory).filter(name => name.endsWith(extension) && !name.endsWith(".crdownload") && !since.has(name));
    for (const name of found) {
      const size = statSync(path.join(directory, name)).size;
      if (size > 0) return { name, size, text: readFileSync(path.join(directory, name), "utf8") };
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`no ${extension} file arrived in ${timeout / 1000} s`);
}

// ---------------------------------------------------------------- checks that read the wire

/** The headers a request gets, from outside the browser. */
async function checkWire(origin) {
  const rules = parseHeadersFile(readFileSync(path.join(repoRoot, "cloudflare", "demo-headers.txt"), "utf8")).rules;
  const get = (pathname, init = {}) => fetch(origin + pathname, { redirect: "manual", ...init });
  const host = new URL(origin).hostname;
  // The preview Worker lives on workers.dev, and it alone is asked to keep search engines away.
  const onPreview = /\.workers\.dev$/i.test(host);

  await check("the page is served with the policy and revalidation (and no-transform)", async () => {
    const response = await get("/demo/");
    if (response.status !== 200) return `/demo/ answered ${response.status}`;
    const want = headersFor(rules, "/demo/", { host }).headers;
    for (const [key, { name, value }] of want) {
      if (key === "cache-control" && !/no-transform/.test(value)) return "demo-headers.txt has no no-transform for the page";
      const got = response.headers.get(name);
      if (got !== value) return `${name} is "${got}", expected "${value}"`;
    }
    const csp = response.headers.get("content-security-policy") ?? "";
    const scriptSrc = csp.split(";").find(part => part.trim().startsWith("script-src")) ?? "";
    return scriptSrc.includes("'unsafe-inline'") ? "script-src allows 'unsafe-inline'" : true;
  });
  await check("/demo goes to /demo/", async () => {
    const response = await get("/demo");
    const location = response.headers.get("location") ?? "";
    if (![301, 302, 307, 308].includes(response.status)) return `/demo answered ${response.status}`;
    return new URL(location, origin).pathname === "/demo/" ? true : `it goes to ${location}`;
  });
  await check("a missing file under /demo/ answers 404", async () => {
    const response = await get(`/demo/no-such-file-${Date.now()}.js`);
    return response.status === 404 ? true : `it answered ${response.status}`;
  });
  // A hashed file is asked about every time (a short 304 when it is unchanged), never kept for a year: a rule
  // cannot tell a 404 from a 200, and a "not found" kept for a year during an update could not be cleared by a reload.
  await check("a hashed file is revalidated every time (not kept for a year) and carries the policy once", async () => {
    const page = await (await get("/demo/")).text();
    const asset = /\/demo\/assets\/[^"']+\.js/.exec(page)?.[0];
    if (!asset) return "the page names no file under /demo/assets/";
    const response = await get(asset);
    const cache = response.headers.get("cache-control") ?? "";
    if (response.status !== 200) return `${asset} answered ${response.status}`;
    if (cache !== "public, max-age=0, must-revalidate") return `${asset} has Cache-Control "${cache}", expected "public, max-age=0, must-revalidate"`;
    const policy = response.headers.get("content-security-policy") ?? "";
    return policy.split("default-src").length === 2 ? true : `${asset} has ${policy.split("default-src").length - 1} policies`;
  });
  // Every returning visitor depends on this: each file is asked about again, and only a 304 keeps that short. The
  // tag goes back exactly as it came (Cloudflare's may be weak, W/"..."), and with the Accept-Encoding of the first
  // request, because the tag can differ for each encoding.
  await check("a hashed file asked about again with its ETag answers 304", async () => {
    const page = await (await get("/demo/")).text();
    const asset = /\/demo\/assets\/[^"']+\.js/.exec(page)?.[0];
    if (!asset) return "the page names no file under /demo/assets/";
    const encoding = { "Accept-Encoding": "gzip, deflate, br" };
    const first = await get(asset, { headers: encoding });
    await first.body?.cancel();
    if (first.status !== 200) return `${asset} answered ${first.status}`;
    const etag = first.headers.get("etag");
    if (!etag) return `${asset} has no ETag, so a browser cannot ask whether it changed and every visit downloads it again`;
    const again = await get(asset, { headers: { ...encoding, "If-None-Match": etag } });
    await again.body?.cancel();
    return again.status === 304 ? true : `${asset} answered ${again.status} to If-None-Match: ${etag}, not 304`;
  });
  await check("a missing file under /demo/assets/ answers 404 and is not kept (no max-age above 0)", async () => {
    const missing = `/demo/assets/no-such-file-${Date.now()}.js`;
    const response = await get(missing);
    if (response.status !== 404) return `${missing} answered ${response.status}`;
    const cache = response.headers.get("cache-control") ?? "";
    const kept = [...cache.matchAll(/(?:^|[\s,])(?:max-age|s-maxage)=(\d+)/gi)].find(match => Number(match[1]) > 0);
    return kept ? `the 404 for ${missing} has Cache-Control "${cache}", so a browser could keep "not found"` : true;
  });
  await check(onPreview
    ? "the preview says X-Robots-Tag: noindex on the page, a hashed file and a missing file"
    : "no answer says X-Robots-Tag (the page, a hashed file, a missing file): only the preview does", async () => {
    const page = await get("/demo/");
    const asset = /\/demo\/assets\/[^"']+\.js/.exec(await page.text())?.[0];
    if (!asset) return "the page names no file under /demo/assets/";
    const answers = [["the page", page], [asset, await get(asset)], ["a missing file", await get(`/demo/no-such-file-${Date.now()}.js`)]];
    for (const [what, response] of answers) {
      const tag = response.headers.get("x-robots-tag");
      if (onPreview && !/(?:^|,)\s*noindex\s*(?:,|$)/i.test(tag ?? "")) return `${what} (${response.status}) has X-Robots-Tag ${tag === null ? "missing" : `"${tag}"`}, expected noindex`;
      if (!onPreview && tag !== null) return `${what} (${response.status}) has X-Robots-Tag "${tag}"; it belongs to the workers.dev preview only`;
    }
    return true;
  });
  const response = await get("/demo/");
  const ours = new Set([...headersFor(rules, "/demo/", { host }).headers.keys()]);
  const extra = [...response.headers.keys()].filter(key => !ours.has(key) && !["content-type", "content-length", "date", "connection", "keep-alive", "transfer-encoding", "etag"].includes(key));
  info(`headers on /demo/ that demo-headers.txt does not set: ${extra.length ? extra.join(", ") : "(none)"}`);
}

/** The paths of the built-in plugin's files that the page or a worker of it has asked for so far. */
function pluginFilesAsked(page, origin) {
  const paths = [...page.seen.requests.map(request => request.url), ...page.seen.workers].flatMap(url => {
    try {
      const address = new URL(url);
      return address.origin === origin && address.pathname.startsWith("/demo/plugins/") ? [address.pathname] : [];
    } catch {
      return [];
    }
  });
  return [...new Set(paths)];
}

/** How many policies a Content-Security-Policy header holds: two that were joined, and a browser then enforces both, are two. */
const policyCount = policy => (policy ?? "").split("default-src").length - 1;

/**
 * Asks for each of the plugin's files from outside the browser, and compares its policy and type with demo-headers.txt.
 * It asks for each again with its ETag, and for one file that is not there: the 304 and the 404 must have that one policy too.
 */
async function pluginHeaderProblems(origin, paths) {
  const rules = parseHeadersFile(readFileSync(path.join(repoRoot, "cloudflare", "demo-headers.txt"), "utf8")).rules;
  const types = { ".js": /^text\/javascript/, ".mjs": /^text\/javascript/, ".wasm": /^application\/wasm$/, ".onnx": /^application\/octet-stream$/, ".json": /^application\/json/, ".md": /^text\/markdown/, "": /^text\/plain/ };
  const problems = [];
  const ask = async (pathname, status, headers) => {
    const response = await fetch(origin + pathname, { redirect: "manual", headers: { "Accept-Encoding": "gzip, deflate, br", ...headers } });
    await response.body?.cancel();
    if (response.status !== status) {
      problems.push(`${pathname} answered ${response.status}, not ${status}`);
      return undefined;
    }
    const wanted = headersFor(rules, pathname, { host: new URL(origin).hostname }).headers.get("content-security-policy")?.value;
    const policy = response.headers.get("content-security-policy");
    if (policyCount(policy) !== 1) problems.push(`${pathname} (${status}) has ${policyCount(policy)} policies`);
    else if (policy !== wanted) problems.push(`${pathname} (${status}) has the policy "${policy}", expected "${wanted}"`);
    return response.headers;
  };
  for (const pathname of paths) {
    const headers = await ask(pathname, 200);
    if (!headers) continue;
    const type = headers.get("content-type") ?? "";
    if (!types[path.posix.extname(pathname)]?.test(type)) problems.push(`${pathname} has the content type "${type}"`);
    const etag = headers.get("etag");
    if (etag) await ask(pathname, 304, { "If-None-Match": etag });
    else problems.push(`${pathname} has no ETag`);
  }
  await ask(`/demo/${pluginFolder(readPin())}no-such-file-${Date.now()}.js`, 404);
  return problems;
}

/** What the report says when the model did not make the prediction (the notices' codes, and their words). */
const NMR_MODEL_FAILED = /NMR_GNN_(?:MODEL_UNAVAILABLE|INFERENCE_FAILED)|GNN model is unavailable|model data could not be loaded|GNN inference failed/;

/**
 * The report in the panel: all its words, the method it names, each shift of its table with the method that gave it, and
 * how many peaks the spectrum shows.
 */
const readNmrReport = `(() => {
  const panel = document.querySelector('${NMR_PANEL}');
  const words = element => element.textContent.trim();
  const tables = [...panel?.querySelectorAll('.plugin-report-table') ?? []].map(section => ({
    columns: [...section.querySelectorAll('th')].map(words), rows: [...section.querySelectorAll('tbody tr')].map(row => [...row.children].map(words))
  }));
  const table = tables.find(({ columns }) => columns.includes('Method') && columns.includes('δ (ppm)'));
  return {
    text: panel?.textContent ?? '',
    method: [...panel?.querySelectorAll('.plugin-report-kv-row') ?? []].find(row => words(row.querySelector('dt')) === 'Method')?.querySelector('dd').textContent ?? '',
    rows: (table?.rows ?? []).map(row => ({
      nucleus: row[table.columns.indexOf('Nucleus')], ppm: Number(row[table.columns.indexOf('δ (ppm)')].replace('≈', '')), method: row[table.columns.indexOf('Method')]
    })),
    peaks: panel?.querySelectorAll('.lf-peak').length ?? 0
  };
})()`;

/**
 * Notes whether a visitor sees the loading line from now on: its words, in a box inside the window that is not hidden,
 * see-through or under something else. Looked at when the page changes and on every frame while the line is there.
 */
const watchLoadingLine = `(() => {
  const state = window.smokeLoading = { seen: false, problem: 'it was never on the page' };
  const look = () => {
    const line = document.querySelector('${PLUGIN_LOADING}');
    if (state.seen || state !== window.smokeLoading || !line) return false;
    const box = line.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    // The line lets the pointer through, so for a moment it takes it: the point then names what is on top.
    line.style.pointerEvents = 'auto';
    const top = document.elementFromPoint(x, y);
    line.style.pointerEvents = '';
    if (!line.textContent.includes('Loading the NMR predictor')) state.problem = 'it says "' + line.textContent + '"';
    else if (box.width < 50 || box.height < 10) state.problem = 'its box is ' + Math.round(box.width) + ' by ' + Math.round(box.height) + ' pixels';
    else if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) state.problem = 'it is not inside the window';
    else if (!line.checkVisibility({ opacityProperty: true, visibilityProperty: true })) state.problem = 'it is hidden';
    else if (!line.contains(top)) state.problem = 'it is under ' + (top ? top.tagName + '.' + (top.getAttribute('class') ?? '') : 'nothing');
    else state.seen = true;
    return true;
  };
  let frame;
  const follow = () => { frame = look() ? requestAnimationFrame(follow) : undefined; };
  new MutationObserver(() => { cancelAnimationFrame(frame); follow(); }).observe(document.body, { childList: true, subtree: true });
})()`;

/**
 * Asks for one prediction of the selected aspirin, and returns true or what is wrong. The model itself has to have made
 * it: without its file the plugin gives values from a lookup table, which are near enough to pass for a prediction.
 * `least` is how many shifts the model must give, and each of `ranges` [low, high] must hold one of them.
 */
async function predictionProblem(page, { item, nucleus, least, ranges, picture }) {
  await page.evaluate(watchLoadingLine);
  await chooseMenu(page, "Analyze", item);
  try {
    await page.waitFor(`!!document.querySelector('${NMR_PANEL} .lf-peak')`, { timeout: 120_000, what: "a spectrum with peaks in the NMR panel" });
  } catch (error) {
    const { text } = await page.evaluate(measureNmrPanel);
    return `${error.message}; the panel says "${(text ?? "(no panel)").slice(0, 160)}", the status line "${(await statusText(page)).slice(0, 160)}"`;
  }
  await picture();
  const { text, method, rows, peaks } = await page.evaluate(readNmrReport);
  info(`${nucleus} shifts: ${rows.map(row => `${row.ppm} (${row.method})`).join(", ") || "(none)"}`);
  const failure = NMR_MODEL_FAILED.exec(text);
  if (failure) return `the model did not make the prediction: the report says "${text.slice(Math.max(0, failure.index - 160), failure.index + 60)}"`;
  if (!method.startsWith("GNN prediction")) return `the report names the method "${method}", not a GNN prediction`;
  const other = rows.find(row => row.nucleus !== nucleus);
  if (other) return `the table has a ${other.nucleus} shift, not only ${nucleus}`;
  const shifts = rows.filter(row => row.method === "GNN prediction").map(row => row.ppm);
  if (shifts.length < least) return `only ${shifts.length} of its ${rows.length} shifts are GNN predictions, expected at least ${least}`;
  const empty = ranges.find(([low, high]) => !shifts.some(ppm => ppm > low && ppm < high));
  if (empty) return `the shifts are not aspirin's: none is between ${empty.join(" and ")} ppm (${shifts.join(", ")})`;
  if (peaks < least) return `the spectrum has ${peaks} peaks for ${rows.length} shifts`;
  const loading = await page.evaluate("window.smokeLoading");
  if (!loading.seen) return `a visitor did not see that the predictor was loading: ${loading.problem}`;
  await page.waitFor(`!document.querySelector('${PLUGIN_LOADING}')`, { timeout: 10_000, what: "the loading line to go away" });
  return true;
}

/** The result panel: its place, and the demo bar's items it covers. */
const measureNmrPanel = `(() => {
  const panel = document.querySelector('${NMR_PANEL}');
  if (!panel) return { error: "the NMR panel is not on the page" };
  const rect = element => element.getBoundingClientRect();
  const box = rect(panel), report = panel.querySelector('.plugin-report'), title = rect(panel.querySelector('.plugin-panel-title'));
  const bar = [...document.querySelectorAll('aside[aria-label="Browser demo"] :is(span, a, button)')].filter(e => rect(e).width > 0 && rect(e).height > 0);
  const inner = rect(report);
  return {
    box: [box.left, box.top, box.right, box.bottom].map(Math.round), window: [innerWidth, innerHeight],
    inside: box.left >= -0.5 && box.top >= -0.5 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
    covers: bar.filter(e => rect(e).left < box.right && rect(e).right > box.left && rect(e).top < box.bottom && rect(e).bottom > box.top).map(e => e.textContent),
    title: [title.left + title.width / 2, title.top + title.height / 2],
    // The report's own left margin: a wheel over the spectrum would zoom it.
    edge: [inner.left + 4, inner.top + inner.height / 2],
    scrolled: report.scrollTop, scrollable: report.scrollHeight - report.clientHeight,
    text: panel.innerText
  };
})()`;

// ---------------------------------------------------------------- the checks that drive the page

async function menuWords(page) {
  const found = [];
  const visibleItems = () => page.evaluate(`(() => [...document.querySelectorAll('[role=menu] [role^=menuitem]')]
    .filter(item => { const box = item.getBoundingClientRect(); return box.width > 0 && box.height > 0; })
    .map(item => ({ text: item.textContent.replace(/^✓/, '').trim(), submenu: item.hasAttribute('aria-haspopup') || item.hasAttribute('aria-expanded') }))
  )()`);
  const tops = await page.evaluate("[...document.querySelectorAll('[role=menubar] button')].filter(b => !b.closest('[role=menu]')).map(b => b.textContent.trim())");
  if (tops.length < 3) throw new Error(`the menu bar has ${tops.length} menus`);
  const scan = (where, text) => {
    const word = forbiddenMenuWord(text);
    if (word) found.push(`${where}: "${text}" has "${word}"`);
  };
  for (const top of tops) {
    scan("menu bar", top);
    const point = await page.centerOf("[role=menubar] button", `element => element.textContent.trim() === ${JSON.stringify(top)} && !element.closest('[role=menu]')`);
    await page.click(...point);
    await page.sleep(250);
    const hovered = new Set();
    for (let pass = 0; pass < 12; pass++) {
      const items = await visibleItems();
      for (const item of items) scan(top, item.text);
      const next = items.find(item => item.submenu && !hovered.has(item.text));
      if (!next) break;
      hovered.add(next.text);
      const target = await page.centerOf("[role=menu] [role^=menuitem]", `element => element.textContent.replace(/^✓/, '').trim() === ${JSON.stringify(next.text)}`);
      if (target) {
        await page.mouse("mouseMoved", ...target);
        await page.sleep(250);
      }
    }
    await closeMenus(page);
  }
  return { found, tops };
}

/** The items of every right-click menu now open (the menu bar's are left out), each in the menu it belongs to. */
const CONTEXT_ITEMS = `(() => [...document.querySelectorAll('[role=menu]')]
  .filter(menu => !menu.closest('[role=menubar]') && menu.getBoundingClientRect().height > 0 && getComputedStyle(menu).visibility !== 'hidden')
  .flatMap(menu => [...menu.querySelectorAll('[role^=menuitem]')]
    .filter(item => item.closest('[role=menu]') === menu)
    .map(item => ({ text: item.textContent.replace(/^✓/, '').replace(/›$/, '').trim(), submenu: item.getAttribute('aria-haspopup') === 'menu', enabled: !item.disabled })))
)()`;

/** How many items the submenu of the right-click item named `text` shows now (0 when it is not open). */
const contextSubmenuItems = text => `(() => {
  const trigger = [...document.querySelectorAll('[role=menu] [role=menuitem][aria-haspopup=menu]')]
    .find(item => !item.closest('[role=menubar]') && item.textContent.replace(/›$/, '').trim() === ${JSON.stringify(text)});
  return trigger?.parentElement.querySelector(':scope > [role=menu]')?.querySelectorAll('[role^=menuitem]').length ?? 0;
})()`;

/** A point on the blank page sheet, where nothing else (an object, a floating toolbar) is on top. */
const blankPagePoint = page => page.evaluate(`(() => {
  const sheet = document.querySelector('.page-stage .page');
  if (!sheet) return null;
  const box = sheet.getBoundingClientRect();
  for (const fy of [0.9, 0.8, 0.7, 0.6]) for (const fx of [0.2, 0.3, 0.8, 0.5]) {
    const x = Math.round(box.left + box.width * fx), y = Math.round(box.top + box.height * fy);
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit && hit.closest('.page-stage .page') && !hit.closest('[data-object-id], [data-floating-palette]')) return [x, y];
  }
  return null;
})()`);

/**
 * Right-clicks each of `targets` ([{ where, point, requires }]). Each must open a menu with items, and one named
 * `requires` when that is given (the blank page's menu has only Paste and Select All, so "Cut" tells the object menu
 * from it). Every enabled submenu in it (and in those) must open and show items, and no item may hold a word the demo
 * leaves out.
 */
async function contextMenuWords(page, targets) {
  const found = [];
  for (const { where, point, requires } of targets) {
    if (!point) {
      found.push(`${where}: there is no point to right-click`);
      continue;
    }
    const [x, y] = point;
    await page.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "right", buttons: 2, clickCount: 1 });
    await page.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "right", buttons: 0, clickCount: 1 });
    try {
      await page.waitFor(`${CONTEXT_ITEMS}.length > 0`, { timeout: 4000, what: "a right-click menu with items" });
    } catch {
      found.push(`${where}: the right-click opened no menu with items`);
      await closeMenus(page);
      continue;
    }
    if (requires) {
      const names = (await page.evaluate(CONTEXT_ITEMS)).map(item => item.text);
      if (!names.includes(requires)) found.push(`${where}: the right-click menu has no "${requires}" (its items: ${names.join(", ")}), so it is not the menu of an object`);
    }
    const opened = new Set();
    for (let round = 0; round < 12; round++) {
      const items = await page.evaluate(CONTEXT_ITEMS);
      for (const item of items) {
        const word = forbiddenMenuWord(item.text);
        if (word) found.push(`right-click menu (${where}): "${item.text}" has "${word}"`);
      }
      const next = items.find(item => item.submenu && item.enabled && !opened.has(item.text));
      if (!next) break;
      opened.add(next.text);
      const target = await page.centerOf(
        "[role=menu] [role=menuitem][aria-haspopup=menu]",
        `element => !element.closest('[role=menubar]') && element.textContent.replace(/›$/, '').trim() === ${JSON.stringify(next.text)}`
      );
      if (!target) {
        found.push(`right-click menu (${where}): "${next.text}" is not on the page to open`);
        break;
      }
      await page.mouse("mouseMoved", ...target);
      await page.sleep(300);
      if (await page.evaluate(contextSubmenuItems(next.text)) === 0) {
        found.push(`right-click menu (${where}): the submenu "${next.text}" opened with no items`);
      }
    }
    await closeMenus(page);
  }
  return found;
}

const MEASURE = `(() => {
  const width = innerWidth, height = innerHeight;
  const main = document.querySelector('[data-toolset-id="core.main"]');
  if (!main) return { error: 'no Main toolbar on the page' };
  const label = element => (element.getAttribute('aria-label') || element.title || element.textContent || '?').trim().slice(0, 32);
  const rect = element => element.getBoundingClientRect();
  const buttons = [...main.querySelectorAll('button')].filter(button => !button.closest('[role=menu]') && rect(button).width > 0 && rect(button).height > 0);
  const outside = buttons.filter(button => { const r = rect(button); return r.left < -0.5 || r.top < -0.5 || r.right > width + 0.5 || r.bottom > height + 0.5; })
    .map(button => { const r = rect(button); return label(button) + ' [' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(',') + ']'; });
  const bar = [...document.querySelectorAll('aside[aria-label="Browser demo"] :is(span, a, button)')].filter(e => rect(e).width > 0 && rect(e).height > 0);
  const under = [...document.querySelectorAll('[role=menubar] button, [role=tab], [role=tablist] button')].filter(e => !e.closest('[role=menu]') && rect(e).width > 0 && rect(e).height > 0);
  const covered = [];
  for (const item of bar) for (const other of under) {
    const a = rect(item), b = rect(other);
    if (a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) covered.push(label(item) + ' covers ' + label(other));
  }
  const historyButtons = [...document.querySelectorAll('.web-demo-history-group button')].filter(e => rect(e).width > 0 && rect(e).height > 0);
  const titles = [...document.querySelectorAll('.menu-bar .menu-section:last-of-type .menu-section-button')];
  const lastTitle = titles.length ? rect(titles[titles.length - 1]) : null;
  const rightPart = [...document.querySelectorAll('.web-demo-version, .web-demo-download')].filter(e => rect(e).width > 0 && rect(e).height > 0);
  const placeProblems = [];
  if (!lastTitle) placeProblems.push('no last menu title');
  for (const [index, button] of historyButtons.entries()) {
    const r = rect(button);
    if (lastTitle) {
      // Undo, first in document order, stands after the last title; Redo stands after Undo.
      const before = index === 0 ? lastTitle : rect(historyButtons[index - 1]);
      const gap = r.left - before.right;
      const from = index === 0 ? 'the last menu title' : label(historyButtons[index - 1]);
      if (gap < -0.5 || gap > 24) placeProblems.push(label(button) + ' is ' + Math.round(gap) + 'px right of ' + from + ', not 0 to 24');
      if (r.top < lastTitle.top - 0.5 || r.bottom > lastTitle.bottom + 0.5) placeProblems.push(label(button) + ' is not on the menu bar row');
    }
    for (const other of rightPart) {
      const o = rect(other);
      if (r.left < o.right - 0.5 && r.right > o.left + 0.5 && r.top < o.bottom - 0.5 && r.bottom > o.top + 0.5) placeProblems.push(label(button) + ' overlaps ' + label(other));
    }
  }
  return { width, height, buttons: buttons.length, outside, covered, barItems: bar.length, historyButtons: historyButtons.length, placeProblems };
})()`;

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    helpShown = true;
    return 0;
  }

  // Fail before anything starts if there is no browser to drive.
  const browserPath = findBrowser(options.browser);

  let server;
  let browser;
  let downloads;
  const watchdog = setTimeout(() => {
    process.stdout.write("FAIL  the whole check took more than 15 minutes; stopping\n");
    const hardStop = setTimeout(() => process.exit(1), 20_000);
    void (async () => { try { if (browser) await browser.close(); } finally { clearTimeout(hardStop); process.exit(1); } })();
  }, 15 * 60_000);
  watchdog.unref();

  try {
    let demoUrl;
    let builtRecord;
    if (options.url) {
      demoUrl = new URL(options.url);
      if (demoUrl.pathname === "/" || demoUrl.pathname === "/demo") demoUrl.pathname = "/demo/";
      demoUrl.search = "";
      demoUrl.hash = "";
      // A checkout with no build at all has nothing to compare with. Anything else is compared, or stops with its problem.
      if (existsSync(siteFolder) || existsSync(recordFile)) {
        const { record, problem } = checkFolderAgainstRecord({ folder: siteFolder, recordFile, release: options.release, repoRoot });
        if (problem) throw new Error(problem);
        builtRecord = record;
      }
    } else {
      // An old build in the folder must not pass for the new one: the record says what the folder was built as.
      const { record, problem } = checkFolderAgainstRecord({ folder: siteFolder, recordFile, release: options.release, repoRoot });
      if (problem) throw new Error(problem);
      builtRecord = record;
      info(`checking ChemDraft ${record.version} (${record.label || "release, no label"}) at commit ${String(record.commit).slice(0, 12)}`);
      server = await serveSite(siteFolder);
      demoUrl = new URL("/demo/", server.origin);
      info(`serving ${path.relative(repoRoot, siteFolder)} at ${server.origin}`);
    }
    const origin = demoUrl.origin;
    const url = demoUrl.href;

    const version = JSON.parse(readFileSync(path.join(repoRoot, "apps", "desktop", "package.json"), "utf8")).version;
    let expectedLabel;
    if (options.release) expectedLabel = "";
    else {
      try { expectedLabel = JSON.parse(readFileSync(recordFile, "utf8")).label; } catch { expectedLabel = undefined; }
    }

    if (options.url) {
      if (builtRecord) {
        info(`comparing the files at ${origin} with ChemDraft ${builtRecord.version} (${builtRecord.label || "release, no label"}) at commit ${String(builtRecord.commit).slice(0, 12)}`);
        await check("the address serves the files of dist/web-demo-site", async () => {
          const result = await compareServedBuild({ folder: siteFolder, origin });
          return result.different.length ? describeDifferences(result, origin) : true;
        });
      } else {
        info("there is no build in dist/web-demo-site, so the files at the address were not compared with a build");
      }
    }

    await checkWire(origin);

    downloads = mkdtempSync(path.join(os.tmpdir(), "chemdraft-smoke-downloads-"));
    browser = await launchBrowser({ browserPath, width: 1440, height: 900 });
    info(`browser: ${browser.executable}`);
    await browser.send("Browser.grantPermissions", { origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
    const page = await openPage(browser, { width: 1440, height: 900, downloadDirectory: downloads });
    const shot = async name => {
      if (!options.screenshots) return;
      mkdirSync(options.screenshots, { recursive: true });
      await page.screenshot(path.join(options.screenshots, `${name}.png`), writeFileSync);
    };

    // ---- start
    await check("the page loads and the drawing window appears", async () => {
      await page.navigate(url);
      await page.waitFor(appDrawn, { timeout: 90_000, what: "the drawing window to appear" });
      await page.sleep(1500);
      await page.waitFor("/ChemDraft browser demo/.test(document.title)", { timeout: 20_000, what: 'the window title to say "ChemDraft browser demo"' });
      return true;
    });
    await shot("start");
    const mod = await modifier(page);

    await check("the demo bar says Browser demo, the version, and that drawings stay on this computer", async () => {
      const text = await bodyText(page);
      for (const wanted of ["Browser demo", `ChemDraft ${version}`, "Your drawings stay on your computer."]) {
        if (!text.includes(wanted)) return `"${wanted}" is not on the page`;
      }
      const bar = await page.evaluate("document.querySelector('.web-demo-version')?.textContent ?? ''");
      if (expectedLabel === "" && /preview/i.test(bar)) return `the release build still says "${bar}"`;
      if (expectedLabel && !bar.includes(expectedLabel)) return `the version line is "${bar}", expected the label "${expectedLabel}"`;
      if (expectedLabel === undefined) info("no build record and no --release: the label after the version was not compared");
      return true;
    });
    await check("the hint shows before the first object", async () => (await bodyText(page)).includes("Paste a SMILES such as") ? true : "the hint is not there at the start");

    // ---- drawing
    await check("drawing a ring with a real mouse click", async () => {
      await clickControl(page, "Benzene Template");
      const [width, height] = await page.evaluate("[innerWidth, innerHeight]");
      await page.click(Math.round(width / 2), Math.round(height * 0.62));
      await page.waitFor("new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size === 1", { timeout: 20_000, what: "one object on the page" });
      return true;
    });
    await shot("ring");
    // The app sends the first-object event from an effect, and the demo bar then draws itself again, so the hint goes
    // 15 to 35 ms after the ring appears (measured). Wait for it, and fail only when it is still there after 10 s.
    await check("the hint is gone after the first object", async () => {
      try {
        await page.waitFor("!document.body.innerText.includes('Paste a SMILES such as')", { timeout: 10_000, what: "the hint to go away" });
      } catch (error) {
        // "Still there" is said only when it is. A page that could not be read keeps the message of that failure.
        if (await hintShown(page)) return "the hint is still there, 10 s after the ring appeared";
        throw error;
      }
      return true;
    });
    await check("undo takes the ring away", async () => {
      await page.key("z", "KeyZ", 90, mod);
      await page.waitFor("new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size === 0", { timeout: 10_000, what: "the page to be empty again" });
      return true;
    });
    // A hint that came back would be drawn a moment after the undo (the demo bar redraws from an effect), so one look
    // at once proves nothing. Look six times over about half a second; any look that finds the hint fails the check.
    await check("the hint stays gone after undo", async () => {
      for (let look = 0; look < 6; look++) {
        if (look > 0) await page.sleep(100);
        if (await hintShown(page)) return "the hint came back";
      }
      return true;
    });

    // The bar's Undo and Redo run the app's own commands and must not take the focus from the drawing. On a Mac,
    // Ctrl+Z also undoes (for a visitor whose browser or extension keeps Cmd+Z from the page); Control is 2 and Meta 4 in a real key event.
    await check("the demo bar's Undo and Redo take the ring away and bring it back without taking the focus, and Ctrl+Z undoes it on a Mac", async () => {
      const ring = n => page.waitFor(`new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size === ${n}`, { timeout: 10_000, what: `${n} objects on the page` });
      const press = async label => {
        const point = await page.centerOf(`aside[aria-label="Browser demo"] button[aria-label="${label}"]`);
        if (!point) throw new Error(`no ${label} button in the demo bar`);
        await page.click(...point);
        await page.sleep(250);
      };
      // The drawing area has the focus before and after: the same element, and none of the bar's.
      await page.evaluate("window.__smokeFocus = document.activeElement, true");
      await press("Redo");
      await ring(1);
      await press("Undo");
      await ring(0);
      const kept = await page.evaluate("document.activeElement === window.__smokeFocus && !document.activeElement.closest('aside[aria-label=\"Browser demo\"]')");
      if (!kept) return "the focus left the drawing area after a click on the demo bar";
      await press("Redo");
      await ring(1);
      if (await page.evaluate("/Mac/i.test(navigator.platform)")) {
        await page.key("z", "KeyZ", 90, 2);
        await ring(0);
      } else {
        await press("Undo");
        await ring(0);
      }
      return true;
    });

    await check(`pasting ${ASPIRIN} by a real paste`, async () => {
      await page.evaluate(`navigator.clipboard.writeText(${JSON.stringify(ASPIRIN)})`);
      await page.key("v", "KeyV", 86, mod, ["paste"]);
      await page.waitFor("new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size === 1", { timeout: 60_000, what: "the pasted structure on the page" });
      return true;
    });
    await shot("pasted");

    await check("the Inspector shows C9H8O4", async () => {
      await chooseMenu(page, "Analyze", "Molecular");
      await page.waitFor("document.body.innerText.includes('C9H8O4')", { timeout: 60_000, what: "C9H8O4 in the Inspector" });
      return true;
    });
    await shot("inspector");

    // ---- the panels' frames and their close buttons (the Inspector is open, with aspirin in it)
    await check("at 1440x780 the open Inspector's content ends inside its frame, and the frame inside the window", async () => {
      await page.setViewport(1440, 780);
      try {
        await page.sleep(600);
        const measured = await page.evaluate(measurePanel(INSPECTOR));
        await shot("inspector-1440x780");
        if (measured.error) return measured.error;
        if (!measured.inWindow) return `the frame [left, top, right, bottom] ${measured.box.join(",")} is not inside the ${measured.window.join("x")} window`;
        if (measured.spillX > 2 || measured.spillY > 2) return `the content runs ${measured.spillX}px past the frame's right edge and ${measured.spillY}px past its bottom`;
        return true;
      } finally {
        await page.setViewport(1440, 900);
        await page.sleep(400);
      }
    });
    await check("at 1024x700 the open Inspector and its close button are inside the window, after the resize and when it is opened there", async () => {
      await page.setViewport(1024, 700);
      try {
        // The Inspector is open from 1440 wide: the resize has to bring it back.
        await page.sleep(600);
        const problemWith = (measured, when) => {
          if (measured.error) return `${when}: ${measured.error}`;
          for (const part of ["frame", "close"]) {
            if (!measured[part].inside) return `${when}: the ${part} [left, top, right, bottom] ${measured[part].box.join(",")} is not inside the ${measured.window.join("x")} window`;
          }
          return undefined;
        };
        const resized = await page.evaluate(measureInspectorAndClose);
        await shot("inspector-1024x700-resized");
        const afterResize = problemWith(resized, "after the resize");
        if (afterResize) return afterResize;
        // Closed and opened again in the small window: it has to come in at once, without a resize.
        await clickInspectorClose(page);
        await chooseMenu(page, "Analyze", "Molecular");
        await page.waitFor(inspectorOpen, { timeout: 10_000, what: "the Inspector to open again" });
        await page.sleep(400);
        const opened = await page.evaluate(measureInspectorAndClose);
        await shot("inspector-1024x700-opened");
        return problemWith(opened, "after opening it") ?? true;
      } finally {
        await page.setViewport(1440, 900);
        await page.sleep(400);
      }
    });
    await check("the Inspector has a close button that closes it, and Main has none", async () => {
      const main = await page.evaluate("document.querySelectorAll('[data-toolset-id=\"core.main\"] .palette-title button').length");
      if (main) return `the Main toolbar's title bar has ${main} button${main === 1 ? "" : "s"}`;
      await clickInspectorClose(page);
      return true;
    });

    await check("Spin 3D starts", async () => {
      await clickControl(page, "Spin 3D");
      // The overlay is what Spin 3D draws. A worker or a control's look also change at other times, so neither counts.
      await page.waitFor("!!document.querySelector('[data-spin3d-overlay]')", { timeout: 45_000, what: "the Spin 3D overlay (data-spin3d-overlay) to appear on the page" });
      info("Spin 3D: the overlay is on the page");
      await page.sleep(1500);
      const status = await statusText(page);
      await shot("spin");
      await page.key("Escape", "Escape", 27);
      await page.sleep(500);
      return /could not|failed|unavailable|error/i.test(status) ? `the status line says "${status.slice(0, 120)}"` : true;
    });

    await check("3D Workshop opens from the Structure menu: its panel and model are on the page, the engine settles the shape, and 2D puts the drawing back from 3D alone and from Both", async () => {
      await page.waitFor("!document.querySelector('[data-spin3d-overlay]')", { timeout: 10_000, what: "the Spin 3D overlay to go" });
      await chooseMenu(page, "Structure", "3D Workshop");
      await page.waitFor(`!!document.querySelector('${WORKSHOP_PANEL}')`, { timeout: 60_000, what: "the 3D Workshop panel" });
      await page.waitFor(`!!document.querySelector('${WORKSHOP_MODEL}')?.firstElementChild`, { timeout: 120_000, what: "the 3D model on the page" });
      // Draw 3D View is enabled only for a model that is finished, stored and at rest.
      const modelFinished = `document.querySelector('${WORKSHOP_PANEL} .workshop3d-draw-view')?.disabled === false`;
      await page.waitFor(modelFinished, { timeout: 120_000, what: "the 3D model to be finished (Draw 3D View enabled)" });
      await shot("workshop-3d");
      const said = `${await statusText(page)} ${await page.evaluate(`document.querySelector('${WORKSHOP_PANEL}').textContent`)}`;
      const refused = said.indexOf(WORKSHOP_CANT_PULL);
      if (refused >= 0) return `the 3D engine did not work: "${said.slice(refused, refused + 160)}"`;
      const choose = async (selector, what) => {
        const point = await page.centerOf(selector);
        if (!point) throw new Error(`the 3D Workshop panel has no ${what}`);
        await page.click(...point);
        await page.sleep(250);
      };
      // The Workshop opens a new model in 3D alone (useWorkshop3d.ts); Both folds back by another way.
      await page.waitFor(`document.querySelector('${WORKSHOP_PANEL} [data-mode="3d"]')?.getAttribute('aria-checked') === 'true'`, { timeout: 5000, what: "the panel to show 3D alone" });
      await choose(`${WORKSHOP_PANEL} [data-mode="2d"]`, "2D button");
      await page.waitFor("!document.querySelector('[data-workshop3d-live]')", { timeout: 15_000, what: "the 3D model to fold back into the drawing from 3D alone" });
      await choose(`${WORKSHOP_PANEL} [data-mode="both"]`, "Both button");
      await page.waitFor(`!!document.querySelector('${WORKSHOP_MODEL}')?.firstElementChild`, { timeout: 120_000, what: "the 3D model beside the drawing (Both)" });
      await page.waitFor(`document.querySelector('${WORKSHOP_PANEL} [data-mode="both"]')?.getAttribute('aria-checked') === 'true'`, { timeout: 5000, what: "the panel to show Both" });
      // 2D chosen while the model is still opening leaves an empty live layer until the next update; from a finished model it goes at once.
      await page.waitFor(modelFinished, { timeout: 120_000, what: "the 3D model beside the drawing to be finished (Draw 3D View enabled)" });
      await choose(`${WORKSHOP_PANEL} [data-mode="2d"]`, "2D button");
      await page.waitFor("!document.querySelector('[data-workshop3d-live]')", { timeout: 15_000, what: "the 3D model to fold back into the drawing from Both" });
      await choose(`${WORKSHOP_PANEL} [aria-label="Close 3D Workshop"]`, "Close button");
      await page.waitFor(`!document.querySelector('${WORKSHOP_PANEL}')`, { timeout: 5000, what: "the 3D Workshop panel to close" });
      return true;
    });

    await check("Copy As SMILES puts the structure's SMILES on the clipboard", async () => {
      await page.evaluate("navigator.clipboard.writeText('x')");
      await chooseMenu(page, "Edit", "Copy As", "SMILES");
      await page.waitFor("navigator.clipboard.readText().then(text => text !== 'x')", { timeout: 20_000, what: "the clipboard to change" });
      const text = (await readClipboardText(page)).trim();
      const letters = text.replace(/[^A-Za-z]/g, "").toUpperCase();
      const counts = { C: (letters.match(/C/g) ?? []).length, O: (letters.match(/O/g) ?? []).length };
      return letters.length === 13 && counts.C === 9 && counts.O === 4 ? true : `the clipboard holds "${text.slice(0, 80)}", not aspirin (9 C, 4 O)`;
    });
    await check("Copy As PNG puts a PNG on the clipboard", async () => {
      await page.evaluate("navigator.clipboard.writeText('x')");
      await chooseMenu(page, "Edit", "Copy As", "PNG");
      const size = await page.waitFor(`navigator.clipboard.read().then(async items => {
        for (const item of items) if (item.types.includes('image/png')) {
          const bytes = new Uint8Array(await (await item.getType('image/png')).arrayBuffer());
          const signature = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
          return signature ? bytes.length : 0;
        }
        return 0;
      })`, { timeout: 30_000, what: "a PNG on the clipboard" });
      return size > 200 ? true : `the PNG has ${size} bytes`;
    });

    const before = () => new Set(readdirSync(downloads));

    // ---- the built-in plugin (aspirin is still selected: Copy As has just copied it)
    await check("nothing under /demo/plugins/ was asked for before a prediction", async () => {
      const asked = pluginFilesAsked(page, origin);
      return asked.length ? `${asked.length} files were, such as ${asked[0]}` : true;
    });
    // Aspirin has nine different carbons: a methyl group near 20 ppm, six in the ring and two carbonyls near 170 ppm.
    const carbon = { item: "Predict ¹³C NMR Shifts", nucleus: "¹³C", least: 9, ranges: [[5, 45], [105, 145], [150, 190]] };
    await check('"Predict ¹³C NMR Shifts" shows that it is loading, and opens a panel with shifts the model predicted', () =>
      predictionProblem(page, { ...carbon, picture: () => shot("nmr") }));
    await check("the NMR panel is inside the window, off the demo bar, and scrolls and moves", async () => {
      const start = await page.evaluate(measureNmrPanel);
      if (start.error) return start.error;
      if (!start.inside) return `the panel [left, top, right, bottom] ${start.box.join(",")} is not inside the ${start.window.join("x")} window`;
      if (start.covers.length) return `it covers the demo bar's "${start.covers[0]}"`;
      if (start.scrollable > 4) {
        await page.mouse("mouseWheel", ...start.edge, { button: "none", buttons: 0, deltaX: 0, deltaY: 200 });
        await page.sleep(500);
        if ((await page.evaluate(measureNmrPanel)).scrolled <= start.scrolled) return "the wheel does not scroll its content";
      } else info("the NMR report fits its panel, so scrolling was not tried");
      const [x, y] = start.title;
      await page.mouse("mouseMoved", x, y);
      await page.mouse("mousePressed", x, y);
      // Up and to the left, past the top of the window: it has to stop below the demo bar.
      for (const step of [0.5, 1]) await page.mouse("mouseMoved", x - 220 * step, y - 300 * step, { button: "left", buttons: 1 });
      await page.mouse("mouseReleased", x - 220, y - 300);
      await page.sleep(300);
      const moved = await page.evaluate(measureNmrPanel);
      if (Math.abs(moved.box[0] - (start.box[0] - 220)) > 3) return `dragging it 220 px to the left moved it ${start.box[0] - moved.box[0]} px`;
      return moved.covers.length ? `dragged up, it covers the demo bar's "${moved.covers[0]}"` : true;
    });
    const clickInNmrPanel = async label => {
      const point = await page.centerOf(`${NMR_PANEL} button`, `element => (element.getAttribute('aria-label') || element.textContent).trim() === ${JSON.stringify(label)}`);
      if (!point) throw new Error(`the NMR panel has no "${label}" button`);
      await page.click(...point);
      await page.sleep(250);
    };
    await check("the NMR panel's Copy puts a PNG on the clipboard, and its Export downloads the spectrum", async () => {
      // Back to the top, where the spectrum's buttons are.
      await page.evaluate(`void (document.querySelector('${NMR_PANEL} .plugin-report').scrollTop = 0)`);
      await page.evaluate("navigator.clipboard.writeText('x')");
      await clickInNmrPanel("Copy");
      await page.waitFor("navigator.clipboard.read().then(items => items.some(item => item.types.includes('image/png')))", { timeout: 30_000, what: "a PNG of the spectrum on the clipboard" });
      for (const [label, extension, start] of [["SVG", ".svg", /<svg[\s>]/], ["PNG", ".png", /PNG/], ["PDF", ".pdf", /^%PDF/], ["JCAMP-DX (.jdx)", ".jdx", /^##TITLE=/]]) {
        const since = before();
        // The button says "Exported" for a moment after each export.
        await page.waitFor(`[...document.querySelectorAll('${NMR_PANEL} button')].some(b => b.textContent.trim() === 'Export')`, { timeout: 10_000, what: "the Export button to be ready" });
        await clickInNmrPanel("Export");
        await clickInNmrPanel(label);
        const file = await waitForFile(downloads, extension, since, 30_000);
        if (!start.test(file.text)) return `${file.name} does not start like ${label}: "${file.text.slice(0, 40)}"`;
      }
      return true;
    });
    await check("the NMR panel closes", async () => {
      await clickInNmrPanel("Close panel");
      await page.waitFor(`!document.querySelector('${NMR_PANEL}')`, { timeout: 5000, what: "the panel to close" });
      return true;
    });
    // The ¹H model file is held back, so the prediction cannot end before the panel is closed, whatever the connection's
    // speed. Closing the panel ends the plugin's worker, so ¹³C, which had worked, has to load again, and so has ¹H
    // itself in the check after this one: both need their files to arrive normally, so the hold is always taken off.
    await check("a prediction whose panel is closed while it loads stays closed, and the next one is made by the model", async () => {
      const hold = await page.holdRequests("*/1H.*.onnx");
      try {
        await chooseMenu(page, "Analyze", "Predict ¹H NMR Shifts");
        await page.waitFor(`!!document.querySelector('${NMR_PANEL}')`, { timeout: 60_000, what: "the NMR panel to open" });
        // The file is fetched in the plugin's worker, so only a hold on that worker's connection sees the request.
        if (!await hold.arrived(30_000)) {
          const why = hold.problems();
          return `no request for the ¹H model file was held, so closing the panel was not tested${why.length ? ` (${why.slice(0, 2).join("; ")})` : ""}; model files the page asked for: ${pluginFilesAsked(page, origin).filter(name => name.endsWith(".onnx")).map(name => name.split("/").at(-1)).join(", ") || "none"}`;
        }
        info(`held for the close: ${hold.requests().map(name => name.split("/").at(-1)).join(", ")}`);
        const state = await page.evaluate(`({ loading: !!document.querySelector('${PLUGIN_LOADING}'), peaks: document.querySelectorAll('${NMR_PANEL} .lf-peak').length })`);
        if (!state.loading || state.peaks) return "the prediction was over before its panel could be closed, though its model file was held";
        await clickInNmrPanel("Close panel");
        await page.sleep(2000);
        if (await page.evaluate(`!!document.querySelector('${NMR_PANEL}')`)) return "the panel is on the page two seconds after it was closed";
        if (await page.evaluate(`!!document.querySelector('${PLUGIN_LOADING}')`)) return "the loading line is still there two seconds after the panel was closed";
        // Let the file fail late, as a hanging download does in the end. Nothing may come back from it.
        await hold.fail();
      } finally {
        await hold.stop();
      }
      const problem = await predictionProblem(page, { ...carbon, picture: () => shot("nmr-after-close") });
      if (problem !== true) return `after the close: ${problem}`;
      await clickInNmrPanel("Close panel");
      await page.waitFor(`!document.querySelector('${NMR_PANEL}')`, { timeout: 5000, what: "the panel to close" });
      return true;
    });
    // A second model file, in the worker that is already running. Aspirin has a methyl group and four different ring
    // protons; the acid's proton is no prediction but a labeled typical value, so it is not counted.
    await check('"Predict ¹H NMR Shifts" does the same with its own model file, and its panel closes', async () => {
      const problem = await predictionProblem(page, {
        item: "Predict ¹H NMR Shifts", nucleus: "¹H", least: 5, ranges: [[1.5, 3], [6.5, 8.5]], picture: () => shot("nmr-proton")
      });
      if (problem !== true) return problem;
      await clickInNmrPanel("Close panel");
      await page.waitFor(`!document.querySelector('${NMR_PANEL}')`, { timeout: 5000, what: "the panel to close" });
      return true;
    });
    await check("each plugin file the predictions loaded has a usable content type and exactly one policy, the installed plugins', also in a 304, and so has a missing file", async () => {
      const asked = pluginFilesAsked(page, origin);
      info(`plugin files loaded: ${asked.map(name => name.split("/").at(-1)).join(", ")}`);
      const folder = `/demo/${pluginFolder(readPin())}`;
      const elsewhere = asked.filter(name => !name.startsWith(folder));
      if (elsewhere.length) return `${elsewhere[0]} is not in ${folder}`;
      for (const extension of [".js", ".mjs", ".wasm", ".onnx"]) {
        if (!asked.some(name => name.endsWith(extension))) return `no ${extension} file of the plugin was loaded, so the prediction did not use its model`;
      }
      const models = asked.filter(name => name.endsWith(".onnx"));
      if (models.length !== 2) return `two predictions loaded ${models.length} model files, not 2: ${models.join(", ")}`;
      const problems = await pluginHeaderProblems(origin, asked);
      return problems.length ? problems.slice(0, 3).join("; ") : true;
    });

    await check("Save downloads a .chemdraft file with the molecule in it", async () => {
      const since = before();
      await chooseMenu(page, "File", "Save");
      const file = await waitForFile(downloads, ".chemdraft", since);
      // The file is XML (a CDXML envelope), not JSON. Aspirin is 13 atoms, four of them oxygen (Element="8"; carbon has none).
      if (!file.text.startsWith('<?xml version="1')) return `${file.name} starts with "${file.text.slice(0, 30)}", not an XML declaration`;
      const atoms = (file.text.match(/<n /g) ?? []).length;
      const oxygens = (file.text.match(/Element="8"/g) ?? []).length;
      return file.text.includes("<fragment") && atoms >= 13 && oxygens >= 4 ? true : `${file.name} (${file.size} bytes) holds ${atoms} atoms and ${oxygens} oxygens, not aspirin (13 and 4)`;
    });
    await check("SVG export downloads an SVG file", async () => {
      const since = before();
      await chooseMenu(page, "File", "Export");
      await page.waitFor("!!document.querySelector('[role=dialog]')", { timeout: 15_000, what: "the Export dialog" });
      await page.evaluate(`(() => {
        const select = [...document.querySelectorAll('[role=dialog] select')].find(s => [...s.options].some(o => o.value === 'svg'));
        if (!select) throw new Error('the Export dialog has no SVG choice');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'svg');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.sleep(300);
      const button = await page.centerOf("[role=dialog] button", "element => element.textContent.trim() === 'Export'");
      if (!button) throw new Error("the Export dialog has no Export button");
      await page.click(...button);
      const file = await waitForFile(downloads, ".svg", since);
      await page.evaluate("[...document.querySelectorAll('[role=dialog] button')].find(b => /^(close|done|cancel)$/i.test((b.getAttribute('aria-label') || b.textContent).trim()))?.click()");
      return /<svg[\s>]/.test(file.text) ? true : `${file.name} has no <svg> in it`;
    });

    // ---- menus
    await check("no open menu holds Preferences, Plugins, Insert Table, Customize, 3D Debugger or Tour, or an item named Settings, and each right-click opens a menu with items and submenus (the molecule's has Cut)", async () => {
      const { found, tops } = await menuWords(page);
      info(`menus: ${tops.join(", ")}`);
      const onMolecule = await page.centerOf(".page-stage [data-object-id]");
      found.push(...await contextMenuWords(page, [
        { where: "on the blank page", point: await blankPagePoint(page) },
        { where: "on the molecule", point: onMolecule && onMolecule.map(Math.round), requires: "Cut" }
      ]));
      return found.length ? found.slice(0, 6).join("; ") : true;
    });

    // ---- leaving the page
    await check("reloading with unsaved work brings up the browser's warning", async () => {
      // The Inspector covers the place where the second ring goes.
      await closeInspector(page);
      await clickControl(page, "Benzene Template");
      const [width, height] = await page.evaluate("[innerWidth, innerHeight]");
      await page.click(Math.round(width * 0.7), Math.round(height * 0.55));
      await page.waitFor("new Set([...document.querySelectorAll('.page-stage [data-object-id]')].map(e => e.getAttribute('data-object-id'))).size >= 2", { timeout: 20_000, what: "a second object" });
      const asked = await page.reloadAndSeeDialog();
      await page.waitFor(appDrawn, { timeout: 90_000, what: "the page after the reload" });
      return asked ? true : "the browser showed no warning";
    });
    await check("reloading a page with no work does not", async () => {
      await page.sleep(800);
      await clickControl(page, "Selection Tool");
      const [width, height] = await page.evaluate("[innerWidth, innerHeight]");
      await page.click(Math.round(width / 2), Math.round(height * 0.7));
      const asked = await page.reloadAndSeeDialog();
      await page.waitFor(appDrawn, { timeout: 90_000, what: "the page after the reload" });
      return asked ? "the browser warned about a page with nothing to lose" : true;
    });
    await check("after a Save, closing the tab asks whether the file was kept, Cancel keeps the tab, and a reload asks", async () => {
      await closeInspector(page);
      await clickControl(page, "Benzene Template");
      const [width, height] = await page.evaluate("[innerWidth, innerHeight]");
      await page.click(Math.round(width * 0.7), Math.round(height * 0.55));
      await page.waitFor("!!document.querySelector('.page-stage [data-object-id]')", { timeout: 20_000, what: "a drawn object" });
      // An earlier Save left a file of the same name; the browser would overwrite it and none would look new.
      for (const name of readdirSync(downloads)) if (name.endsWith(".chemdraft")) rmSync(path.join(downloads, name), { force: true });
      const since = before();
      await chooseMenu(page, "File", "Save");
      await waitForFile(downloads, ".chemdraft", since);
      const close = await page.centerOf(".document-tab-close");
      if (!close) return "the tab has no close button";
      await page.click(...close);
      await page.waitFor("!!document.querySelector('[role=dialog][aria-label=\"Close this drawing?\"]')", { timeout: 10_000, what: "the question about the saved drawing" });
      const cancel = await page.centerOf("[role=dialog] button", "element => element.textContent.trim() === 'Cancel'");
      if (!cancel) return "the question has no Cancel button";
      await page.click(...cancel);
      await page.sleep(300);
      if (await page.evaluate("!!document.querySelector('[role=dialog]') || !document.querySelector('.page-stage [data-object-id]')")) return "Cancel closed the tab or left the question open";
      const asked = await page.reloadAndSeeDialog();
      await page.waitFor(appDrawn, { timeout: 90_000, what: "the page after the reload" });
      return asked ? true : "the browser showed no warning for a drawing saved with a download";
    });

    // ---- the automation bridge
    await check("the automation bridge stays off with ?agentBridge=1", async () => {
      await loadFresh(page, `${url}?agentBridge=1`);
      const present = await page.evaluate("typeof window.__CHEMDRAFT_AGENT__");
      return present === "undefined" ? true : `window.__CHEMDRAFT_AGENT__ is a ${present}`;
    });
    await check('the automation bridge stays off with localStorage["chemdraft.agentBridge"]="enabled"', async () => {
      await page.evaluate("localStorage.setItem('chemdraft.agentBridge', 'enabled')");
      try {
        await loadFresh(page, url);
        const present = await page.evaluate("typeof window.__CHEMDRAFT_AGENT__");
        return present === "undefined" ? true : `window.__CHEMDRAFT_AGENT__ is a ${present}`;
      } finally {
        await page.evaluate("localStorage.removeItem('chemdraft.agentBridge')");
      }
    });

    // ---- the plugin's licenses
    await check("About lists the built-in plugin's code and data licenses, and shows each file", async () => {
      await page.navigate(`${url}?window=about`);
      const pin = readPin();
      await page.waitFor("!!document.querySelector('.web-demo-plugin-notices')", { timeout: 60_000, what: "the plugin's licenses in About" });
      const about = await bodyText(page);
      for (const { file, title } of pin.notices) {
        if (!about.includes(title)) return `About does not list "${title}"`;
        await page.evaluate(`document.querySelector(${JSON.stringify(`.web-demo-plugin-notices button[aria-label="Read the file: ${title}"]`)}).click()`);
        await page.waitFor("(document.querySelector('.web-demo-plugin-notices pre')?.textContent ?? '').length > 200", { timeout: 15_000, what: `the text of ${file}` });
        const text = await page.evaluate("document.querySelector('.web-demo-plugin-notices pre').textContent");
        const answer = await fetch(new URL(pluginFolder(pin) + file, url));
        if (answer.status !== 200 || (await answer.text()) !== text) return `${file} in About is not the file the site serves (${answer.status})`;
      }
      await shot("about");
      const problems = await pluginHeaderProblems(origin, pin.notices.map(notice => `/demo/${pluginFolder(pin)}${notice.file}`));
      return problems.length ? problems[0] : true;
    });

    await check("About shows the build code of the commit in the build record", async () => {
      if (!builtRecord) {
        info("no build record: the build code in About was not compared with a commit");
        return true;
      }
      await page.navigate(`${url}?window=about`);
      await page.waitFor("!!document.querySelector('.about-version')", { timeout: 60_000, what: "About's version line" });
      const line = await page.evaluate("document.querySelector('.about-version').textContent");
      const wanted = `· build ${String(builtRecord.commit).slice(0, 8)}`;
      return line.endsWith(wanted) ? true : `About says "${line}", which does not end with "${wanted}"`;
    });

    // ---- window sizes
    for (const [width, height] of SIZES) {
      await check(`at ${width}x${height} every Main toolbar button is inside the window and the demo bar covers no menu or tab, and Undo and Redo sit right of Help`, async () => {
        await loadFresh(page, url, { width, height });
        const measured = await page.evaluate(MEASURE);
        await shot(`size-${width}x${height}`);
        if (measured.error) return measured.error;
        const barOnly = width === BAR_ONLY_SIZE[0] && height === BAR_ONLY_SIZE[1];
        if (!barOnly && measured.buttons < 10) return `only ${measured.buttons} Main toolbar buttons were found`;
        if (measured.barItems < 2) return `only ${measured.barItems} items of the demo bar were found`;
        if (!barOnly && measured.outside.length) return `${measured.outside.length} outside the ${measured.width}x${measured.height} window: ${measured.outside.slice(0, 4).join("; ")}`;
        if (measured.covered.length) return measured.covered.slice(0, 4).join("; ");
        if (measured.historyButtons !== 2) return `${measured.historyButtons} of the 2 Undo and Redo buttons are showing`;
        if (measured.placeProblems.length) return measured.placeProblems.slice(0, 4).join("; ");
        return true;
      });
    }
    await check("at 390x844 the small-window page shows and the app's code is not requested", async () => {
      const mark = page.seen.requests.length;
      await page.setViewport(390, 844);
      await page.navigate(url);
      await page.waitFor("!!document.querySelector('.web-demo-small')", { timeout: 30_000, what: "the small-window page" });
      await page.sleep(2500);
      await shot("size-390x844");
      const text = await bodyText(page);
      if (!text.includes("ChemDraft needs a wider window")) return `the page says "${text.slice(0, 100).replace(/\n+/g, " / ")}"`;
      if (await page.evaluate("!!document.querySelector('[role=menubar]')")) return "the menu bar is on the small-window page";
      // The page lists the files it loads itself. Any other script or engine file is the app's code.
      const listed = new Set(await page.evaluate("[...document.querySelectorAll('script[src], link[rel=modulepreload]')].map(e => new URL(e.src || e.href).pathname)"));
      const loaded = page.seen.requests.slice(mark)
        .map(request => { try { return new URL(request.url); } catch { return undefined; } })
        .filter(address => address && address.origin === origin && /\.(?:m?js|wasm)$/.test(address.pathname));
      const extra = loaded.filter(address => !listed.has(address.pathname)).map(address => address.pathname);
      return extra.length ? `${extra.length} app files were requested: ${extra.slice(0, 3).join(", ")}` : true;
    });

    // ---- what the whole run saw (the lists in page.seen are never emptied, so every phase is in them)
    await check("no request went to any other site (workers included)", async () => {
      const elsewhere = page.seen.requests.filter(request => {
        try {
          const address = new URL(request.url);
          return /^(?:https?|wss?):$/.test(address.protocol) && address.origin !== origin;
        } catch {
          return false;
        }
      });
      return elsewhere.length ? `${elsewhere.length} requests, such as ${[...new Set(elsewhere.map(request => `${request.url} (${request.source})`))].slice(0, 3).join("; ")}` : true;
    });
    await check("no error in the console, and no uncaught exception (workers included)", async () => {
      const unique = [...new Set(page.seen.problems)];
      return unique.length ? `${unique.length}: ${unique.slice(0, 3).join(" | ")}` : true;
    });
    await check("nothing was blocked by the page's policy (workers included)", async () => {
      const unique = [...new Set(page.seen.blocked)];
      return unique.length ? `${unique.length}: ${unique.slice(0, 3).join(" | ")}` : true;
    });
    const workers = [...new Set(page.seen.workers.map(source => source.startsWith("blob:") ? "blob:(in memory)" : source.replace(origin, "")))];
    // worker-src is 'self': a worker from a blob would be blocked, and the check above would already have failed.
    info(`worker scripts started: ${workers.length ? workers.join(", ") : "(none)"}`);
    if (page.seen.dialogs.length) info(`dialogs the browser showed: ${page.seen.dialogs.map(dialog => dialog.type).join(", ")}`);
  } finally {
    if (browser) await browser.close();
    clearTimeout(watchdog);
    if (server) await server.close();
    if (downloads) rmSync(downloads, { recursive: true, force: true });
  }
  return 0;
}

let crashed = false;
let exitCode = 0;
try {
  exitCode = await main();
} catch (error) {
  crashed = true;
  process.stdout.write(`FAIL  the check could not run: ${error instanceof Error ? error.message : String(error)}\n`);
}
const failed = results.filter(result => !result.ok).length;
// Help and a bad argument run no check, and say no more than their own line.
if (exitCode !== 2 && (results.length > 0 || crashed)) {
  process.stdout.write(`${results.length} checks, ${failed} failed${crashed ? ", and the run stopped early" : ""}\n`);
}
process.exitCode = exitCode === 2 ? 2 : crashed || failed > 0 || (results.length === 0 && !helpShown) ? 1 : 0;
await Promise.all([
  new Promise(resolve => process.stdout.write("", resolve)),
  new Promise(resolve => process.stderr.write("", resolve))
]);
process.exit(process.exitCode);
