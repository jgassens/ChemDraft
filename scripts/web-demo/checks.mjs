/**
 * The checks that scripts/build-web-demo.mjs runs on dist/web-demo-site before it writes its record.
 * Everything here is a function of its arguments and of the folder it is given, so
 * scripts/build-web-demo.test.ts can feed it a small made-up folder. Paths go through `node:path` and
 * are reported with forward slashes, so the same message appears on macOS, Windows and Linux.
 *
 * A check never throws for what it finds. It returns problems: { check, file, message }.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Cloudflare refuses a file over 25 MiB, and a folder of more than 20,000 files (the free plan's limit). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_COUNT = 20_000;

export const CANONICAL_URL = "https://chemdraft.ai/demo/";

/** The names that turn the in-app automation bridge on, or that name it. None may be in the demo. */
export const BRIDGE_GLOBAL = "__CHEMDRAFT_AGENT__";
export const BRIDGE_SWITCHES = ["chemdraft.agentBridge", "chemdraftAgentBridge"];

/**
 * Texts that tell whether `vite.demo.config.ts` really put `flag.demo.ts` in place of `flag.ts`.
 * `vite.demo.config.ts` compares resolved paths, so a checkout reached through a linked folder could
 * miss the swap and quietly build the normal app. Each text is in the app source on one side of the flag only
 * (build-web-demo.test.ts checks that against the source files named here).
 *
 * `on`:  in the app only with the flag on. Every one must be somewhere in the scripts.
 * `off`: in the app only with the flag off. None may be anywhere in the scripts.
 */
export const FLAG_TEXTS = {
  on: [
    { text: "ChemDraft browser demo", source: "apps/desktop/src/appVersionLabel.ts", meaning: "the window title" },
    { text: "Open Issue Page", source: "apps/desktop/src/problemReports.ts", meaning: "the error report prompt" }
  ],
  off: [
    { text: "Would you like to email a crash report?", source: "apps/desktop/src/problemReports.ts", meaning: "the desktop error report prompt" },
    { text: "Send a crash report?", source: "apps/desktop/src/problemReports.ts", meaning: "the desktop error report prompt" }
  ]
};

const TEXT_EXTENSIONS = new Set([
  ".html", ".htm", ".js", ".mjs", ".cjs", ".css", ".json", ".map", ".svg", ".txt", ".xml", ".webmanifest", ".md", ".csv", ".tsv"
]);
const BINARY_EXTENSIONS = new Set([
  ".wasm", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".gz", ".br", ".zip", ".bin", ".data", ".pdf", ".onnx"
]);
const TEXT_NAMES = new Set(["_headers", "_redirects"]);

/** Forward slashes on every platform. */
export const toPosix = value => value.split(path.sep).join("/");

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Every file under `root`, sorted by posix path (code-unit order, never locale order):
 * { path, absolute, size, symlink }. A symbolic link is listed and not followed.
 */
export function listFiles(root) {
  const found = [];
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else {
        const stat = lstatSync(absolute);
        found.push({ path: toPosix(path.relative(root, absolute)), absolute, size: stat.size, symlink: stat.isSymbolicLink() });
      }
    }
  };
  walk(root);
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Text unless the extension says binary, or (for an unknown extension) a zero byte is in the first 8 KiB. */
export function isTextFile(filePath, bytes) {
  const extension = path.posix.extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(extension) || TEXT_NAMES.has(path.posix.basename(filePath))) return true;
  if (BINARY_EXTENSIONS.has(extension)) return false;
  return !bytes.subarray(0, 8192).includes(0);
}

/** The sorted list whose hash goes in the build record: "<sha256 of the file>  <path>\n" for each file. */
export function fileListText(entries) {
  return entries.map(entry => `${entry.sha256}  ${entry.path}\n`).join("");
}

export const fileListSha256 = entries => sha256(Buffer.from(fileListText(entries), "utf8"));

/** A file Cloudflare would refuse is not read: reporting it is enough, and a huge one would only slow this down. */
const isUnread = file => file.symlink || file.size > MAX_FILE_BYTES;

/**
 * Only the file count, the total size and `filesSha256` of a folder: what the build record holds, worked out
 * the same way checkSite works it out (the browser check compares a folder with its record by this).
 */
export function folderFingerprint(root) {
  const files = listFiles(root);
  const entries = files.map(file => ({
    path: file.path, size: file.size, sha256: isUnread(file) ? "unread" : sha256(readFileSync(file.absolute))
  }));
  return { fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0), filesSha256: fileListSha256(entries) };
}

/**
 * Whether `folder` is the folder the record at `recordFile` describes, and (the label is the one thing the
 * record knows that the folder does not show) whether it was built for this kind of run: no label with
 * `release`, "preview" without. { record } when all holds, else { problem }, a message that says what to do.
 * Names in the message are relative to `repoRoot`.
 */
export function checkFolderAgainstRecord({ folder, recordFile, release, repoRoot }) {
  const named = file => toPosix(path.relative(repoRoot, file));
  const build = `node scripts/build-web-demo.mjs${release ? " --release" : ""}`;
  let record;
  try {
    record = JSON.parse(readFileSync(recordFile, "utf8"));
  } catch (error) {
    const missing = error?.code === "ENOENT";
    return { problem: `${missing ? "there is no build record" : "the build record cannot be read"} (${named(recordFile)}), so ${named(folder)} cannot be told from an old build. Build it first: ${build}` };
  }
  if (typeof record?.filesSha256 !== "string") {
    return { problem: `the build record (${named(recordFile)}) has no filesSha256. Build it again: ${build}` };
  }
  let actual;
  try {
    actual = folderFingerprint(folder);
  } catch (error) {
    return { problem: `${named(folder)} cannot be read (${error?.code ?? error}). Build it first: ${build}` };
  }
  if (actual.filesSha256 !== record.filesSha256) {
    return { problem: `${named(folder)} is not the build that ${named(recordFile)} describes (its files hash to ${actual.filesSha256.slice(0, 12)}, the record says ${record.filesSha256.slice(0, 12)}): it is an old or changed build. Build it again: ${build}` };
  }
  const wanted = release ? "" : "preview";
  if (record.label !== wanted) {
    return { problem: `the build record's label is ${JSON.stringify(record.label ?? null)}, but ${release ? "--release wants no label" : 'a run without --release wants "preview"'}. Build it again: ${build}` };
  }
  return { record };
}

// ---------------------------------------------------------------- limits and stray files

export function checkLimits(files) {
  const problems = [];
  for (const file of files) {
    if (file.symlink) {
      problems.push({ check: "limits", file: file.path, message: "is a symbolic link; Cloudflare takes only real files" });
    } else if (file.size > MAX_FILE_BYTES) {
      problems.push({
        check: "limits", file: file.path,
        message: `is ${(file.size / 1024 / 1024).toFixed(1)} MiB; Cloudflare refuses a file over ${MAX_FILE_BYTES / 1024 / 1024} MiB`
      });
    }
  }
  if (files.length > MAX_FILE_COUNT) {
    problems.push({ check: "limits", file: "(whole folder)", message: `has ${files.length} files; Cloudflare's free plan takes at most ${MAX_FILE_COUNT}` });
  }
  return problems;
}

export function checkSourceMaps(files) {
  return files
    .filter(file => file.path.toLowerCase().endsWith(".map"))
    .map(file => ({ check: "source-maps", file: file.path, message: "is a source map; the demo ships none (it would show the code's folders and names)" }));
}

// ---------------------------------------------------------------- what must not be in the files

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A name made only of letters is a word the app's own text uses ("site", "main", "molecules"). */
const isOrdinaryWord = name => /^[a-z]+$/i.test(name);

/** The app's own name: a plain `git clone` makes a folder with it, and the app's files hold it everywhere. */
const APP_NAME = "chemdraft";

/** Branches that say nothing about who built the file. */
const DEFAULT_BRANCHES = new Set(["main", "master", "head"]);

/** The forms in which a folder path shows up in code: as is, with forward slashes, and escaped inside a string. */
export function pathForms(folder) {
  const trimmed = folder.replace(/[\\/]+$/, "");
  if (trimmed.length < 5 || /^[A-Za-z]:$/.test(trimmed)) return [];
  const forward = trimmed.replace(/\\/g, "/");
  const forms = new Set([trimmed, forward, trimmed.replace(/\\/g, "\\\\"), encodeURI(forward), `file:///${forward.replace(/^\//, "")}`]);
  return [...forms];
}

/** The path forms as one case-insensitive pattern. The path must not run on into a longer name. */
function pathMatcher(label, folder) {
  const forms = pathForms(folder);
  if (forms.length === 0) return undefined;
  return { label, regex: new RegExp(`(?:${forms.map(escapeRegExp).join("|")})(?![A-Za-z0-9_-])`, "i") };
}

/**
 * What a leak looks like, as { label, regex } matchers (all case-insensitive):
 *   - the home folder path and the checkout's path, in every form pathForms gives;
 *   - the checkout's folder name and the branch name. A name with a digit, a hyphen, an underscore,
 *     a dot or a slash is searched as a whole token anywhere. A name made only of letters ("site",
 *     "chemdraft", "molecules") is an ordinary word in the app's own text, so it is searched only
 *     where it is part of a path (`/name/`) or of the "name [branch]" label the normal build prints
 *     on its window. The default branch ("main") is not searched at all, and neither is a folder name that is
 *     the app's own name, in any case (the full path above still is);
 *   - the whole `CURRENT_BUILD_STAMP` and its suffix (the session's name), always as whole tokens.
 *
 * identity: { home, root, realRoot, folderName, branch, stamp, stampSuffix }; any of them may be missing.
 */
export function leakMatchers(identity) {
  const matchers = [];
  const add = matcher => { if (matcher) matchers.push(matcher); };

  add(pathMatcher("the home folder path", identity.home ?? ""));
  add(pathMatcher("the checkout's folder path", identity.root ?? ""));
  if (identity.realRoot && identity.realRoot !== identity.root) add(pathMatcher("the checkout's folder path", identity.realRoot));

  const token = name => new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(name)}(?![A-Za-z0-9_])`, "i");
  const inAPath = name => {
    const escaped = escapeRegExp(name);
    // A dot after the name ("protonate/site.py") or before it ("example.site/") is a file or a domain, not a folder.
    // One backslash after it may begin an escape in the code (\n, \. or \" after a word), which is not a path. A path in a
    // string has two, and a path with a folder before the name is found by that folder's slash.
    return new RegExp(`[\\\\/]${escaped}(?![A-Za-z0-9_.-])|(?<![A-Za-z0-9_.-])${escaped}(?:/|\\\\(?!["'\`.nrtbfvxu0-9$]))|(?<![A-Za-z0-9_.-])${escaped} \\[`, "i");
  };
  const addName = (label, name) => {
    if (!name || name.length < 3) return;
    add({ label, regex: isOrdinaryWord(name) ? inAPath(name) : token(name) });
  };

  if (identity.folderName?.toLowerCase() !== APP_NAME) addName("the checkout's folder name", identity.folderName);
  if (identity.branch && !DEFAULT_BRANCHES.has(identity.branch.toLowerCase())) addName("the branch name", identity.branch);
  if (identity.stamp) add({ label: "the build stamp (CURRENT_BUILD_STAMP)", regex: token(identity.stamp) });
  // The suffix names the session that wrote the stamp, however plain a word it is.
  if (identity.stampSuffix && identity.stampSuffix.length >= 3) {
    add({ label: "the build stamp's session suffix", regex: token(identity.stampSuffix) });
  }
  return matchers;
}

/** The matchers that need the text of a file. A problem for each (file, matcher) that hits. */
export function checkLeaks(textFiles, identity) {
  const matchers = leakMatchers(identity);
  const problems = [];
  for (const file of textFiles) {
    for (const matcher of matchers) {
      const hit = matcher.regex.exec(file.text);
      if (hit) {
        problems.push({ check: "leaks", file: file.path, message: `contains ${matcher.label}: "${hit[0].slice(0, 80)}"` });
      }
    }
  }
  return problems;
}

/**
 * A binary file with the home folder or checkout path in it (an engine built on this computer can carry
 * the folder it was built in). Not a failure: the rule is for text files. The build prints these so
 * that a person can decide.
 */
export function binaryPathWarnings(binaryFiles, identity) {
  const needles = [...pathForms(identity.home ?? ""), ...pathForms(identity.root ?? "")].filter(form => !form.startsWith("file:"));
  const warnings = [];
  for (const file of binaryFiles) {
    const hit = needles.find(needle => file.bytes.includes(needle));
    if (hit) warnings.push({ file: file.path, message: `is a binary file with the path "${hit}" inside` });
  }
  return warnings;
}

/** The agent bridge is for the desktop app and for tests. It is not in the public demo, in any form. */
export function checkBridge(textFiles) {
  const problems = [];
  for (const file of textFiles) {
    if (file.text.includes(BRIDGE_GLOBAL)) {
      problems.push({
        check: "bridge", file: file.path,
        message: `contains ${BRIDGE_GLOBAL}: the code that installs the automation bridge is in the build (it is stricter than "assigned": the name alone means the bridge's code stayed)`
      });
    }
    for (const word of BRIDGE_SWITCHES) {
      if (file.text.includes(word)) {
        problems.push({ check: "bridge", file: file.path, message: `contains "${word}", a switch that turns the automation bridge on` });
      }
    }
  }
  return problems;
}

/** Where the built-in plugin's released files are in the site. */
export const PLUGINS_FOLDER = "demo/plugins/";

/** The app's scripts, by name: those the flag check reads. The built-in plugin's own scripts say nothing about the app's flag. */
const isScript = file => /\.(?:m?js|cjs)$/i.test(file.path) && !file.path.startsWith(PLUGINS_FOLDER);

export function checkFlag(textFiles) {
  const scripts = textFiles.filter(isScript);
  const problems = [];
  for (const { text, meaning } of FLAG_TEXTS.on) {
    if (!scripts.some(file => file.text.includes(text))) {
      problems.push({
        check: "demo-flag", file: "(the scripts)",
        message: `lack "${text}" (${meaning}), which the app contains only with the demo flag on: the build is not the demo (flag.demo.ts was not swapped in)`
      });
    }
  }
  for (const { text, meaning } of FLAG_TEXTS.off) {
    for (const file of scripts.filter(candidate => candidate.text.includes(text))) {
      problems.push({
        check: "demo-flag", file: file.path,
        message: `contains "${text}" (${meaning}), which the app contains only with the demo flag off: the normal app was built`
      });
    }
  }
  return problems;
}

// ---------------------------------------------------------------- the built-in plugin

/**
 * The kinds of file a plugin may bring: those that both Cloudflare and scripts/web-demo/serve.mjs answer with a type a
 * browser can use (cloudflare/demo-headers.txt sets it for .onnx and LICENSE, which Cloudflare has none for).
 */
const PLUGIN_FILE_KINDS = /(?:\.(?:m?js|json|wasm|onnx|md)|\/LICENSE)$/;

/**
 * The built-in plugin's files are the pinned release and nothing else, and the app looks for them where they are.
 * `plugin` is what scripts/web-demo/plugin.mjs returns: { pin, folder, files: [{ path, sha256 }] }. Without it no
 * file may be under demo/plugins/.
 */
export function checkPlugin(entries, textFiles, plugin) {
  const problems = [];
  const fail = (file, message) => problems.push({ check: "plugin", file, message });
  const found = new Map(entries.filter(entry => entry.path.startsWith(PLUGINS_FOLDER)).map(entry => [entry.path, entry.sha256]));
  if (!plugin) {
    for (const file of found.keys()) fail(file, "is under demo/plugins/, and this build has no plugin");
    return problems;
  }
  const folder = `demo/${plugin.folder}`;
  for (const file of plugin.files) {
    const at = folder + file.path;
    if (!found.has(at)) fail(at, `is missing; ${plugin.pin.name} ${plugin.pin.version} has it`);
    else if (found.get(at) !== file.sha256) fail(at, `is not the file in the released ${plugin.pin.name} ${plugin.pin.version}`);
    if (!PLUGIN_FILE_KINDS.test(at)) fail(at, "is a kind of file with no known content type: add one to cloudflare/demo-headers.txt, serve.mjs and PLUGIN_FILE_KINDS");
    found.delete(at);
  }
  for (const file of found.keys()) fail(file, `is not in the released ${plugin.pin.name} ${plugin.pin.version}`);
  for (const { file } of plugin.pin.notices) {
    if (!plugin.files.some(candidate => candidate.path === file)) fail(folder + file, "is a license file the pin lists, and the release does not have it");
  }
  if (!textFiles.some(file => isScript(file) && file.text.includes(plugin.folder))) {
    fail("(the scripts)", `do not name "${plugin.folder}", so the app does not have the plugin or looks for it somewhere else`);
  }
  return problems;
}

// ---------------------------------------------------------------- the page

const TAG = /<([A-Za-z][A-Za-z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Tags of a page as { name, attributes } (names lower case), with comments cut out. No dependency, enough for a Vite page. */
export function parseTags(html) {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const tags = [];
  for (const match of withoutComments.matchAll(TAG)) {
    const attributes = {};
    for (const attribute of match[2].matchAll(ATTRIBUTE)) {
      attributes[attribute[1].toLowerCase()] = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
    }
    tags.push({ name: match[1].toLowerCase(), attributes });
  }
  return tags;
}

/** Another site: a full address, or one that starts with two slashes. data: and blob: carry the code inside the address. */
const leavesThisSite = value => /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value);

const ADDRESS_ATTRIBUTES = ["src", "href", "srcset", "action", "poster", "data", "formaction", "ping"];

/**
 * demo/index.html: its title, description and canonical link are there; it has no inline script, no
 * inline event handler, and loads nothing from another site (an `a` link and the canonical link are not loads).
 */
export function checkDemoPage(html, file = "demo/index.html") {
  const problems = [];
  const fail = message => problems.push({ check: "page", file, message });
  const tags = parseTags(html);

  if (!/<title(?:\s[^>]*)?>\s*[^<\s][^<]*<\/title>/i.test(html)) fail("has no <title>, or an empty one");
  const description = tags.find(tag => tag.name === "meta" && (tag.attributes.name ?? "").toLowerCase() === "description");
  if (!description || !(description.attributes.content ?? "").trim()) fail('has no <meta name="description"> with text in it');
  const canonical = tags.find(tag => tag.name === "link" && (tag.attributes.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  if (!canonical) fail('has no <link rel="canonical">');
  else if (canonical.attributes.href !== CANONICAL_URL) fail(`has the canonical link "${canonical.attributes.href ?? ""}", not "${CANONICAL_URL}"`);

  for (const tag of tags) {
    if (tag.name === "script") {
      const source = tag.attributes.src;
      if (source === undefined) fail("has an inline script (the policy allows scripts from this site's files only)");
      else if (leavesThisSite(source)) fail(`has a script from another site: ${source}`);
    }
    if (tag.name === "base") fail("has a <base> tag (the policy forbids it)");
    for (const name of Object.keys(tag.attributes)) {
      if (/^on[a-z]+$/.test(name)) fail(`has an inline event handler (${name} on <${tag.name}>)`);
    }
    const isLoad = tag.name !== "a" && tag.name !== "meta"
      && !(tag.name === "link" && (tag.attributes.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"));
    if (isLoad && tag.name !== "script") {
      for (const name of ADDRESS_ATTRIBUTES) {
        const value = tag.attributes[name];
        if (value !== undefined && leavesThisSite(value)) fail(`loads from another site: <${tag.name} ${name}="${value}">`);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------- all of it

/**
 * Everything, over a folder on disk. Returns { problems, warnings, entries, fileCount, totalBytes, filesSha256 }
 * where `entries` is [{ path, size, sha256 }] sorted by path. `plugin` is the built-in plugin (see checkPlugin).
 */
export function checkSite(root, identity, plugin) {
  const files = listFiles(root);
  const problems = [...checkLimits(files), ...checkSourceMaps(files)];
  const textFiles = [];
  const binaryFiles = [];
  const entries = [];
  let totalBytes = 0;

  for (const file of files) {
    totalBytes += file.size;
    if (isUnread(file)) {
      entries.push({ path: file.path, size: file.size, sha256: "unread" });
      continue;
    }
    const bytes = readFileSync(file.absolute);
    entries.push({ path: file.path, size: file.size, sha256: sha256(bytes) });
    if (isTextFile(file.path, bytes)) textFiles.push({ path: file.path, text: bytes.toString("utf8") });
    else binaryFiles.push({ path: file.path, bytes });
  }

  problems.push(...checkLeaks(textFiles, identity), ...checkBridge(textFiles), ...checkFlag(textFiles), ...checkPlugin(entries, textFiles, plugin));

  const page = textFiles.find(file => file.path === "demo/index.html");
  if (page) problems.push(...checkDemoPage(page.text));
  else problems.push({ check: "page", file: "demo/index.html", message: "is missing" });

  return {
    problems,
    warnings: binaryPathWarnings(binaryFiles, identity),
    entries,
    fileCount: files.length,
    totalBytes,
    filesSha256: fileListSha256(entries)
  };
}

/** `const CURRENT_BUILD_STAMP = "MM.DD.HH.MM-agent";` as { stamp, suffix }. The suffix is what follows the first hyphen. */
export function parseBuildStamp(source) {
  const stamp = /const\s+CURRENT_BUILD_STAMP\s*=\s*"([^"]+)"/.exec(source)?.[1];
  if (!stamp) return undefined;
  const dash = stamp.indexOf("-");
  return { stamp, suffix: dash >= 0 ? stamp.slice(dash + 1) : "" };
}
