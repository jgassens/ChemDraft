import { spawnSync } from "node:child_process";
import { request, type IncomingHttpHeaders } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLAG_TEXTS, MAX_FILE_BYTES, MAX_FILE_COUNT, OUTPUT_FOLDER, REPO_ROOT, buildRecord, checkBridge, checkDemoPage, checkFlag,
  checkFolderAgainstRecord, checkLeaks, checkLimits, checkSite, checkSourceMaps, fileListSha256, folderFingerprint, labelFor,
  leakMatchers, listFiles, parseArguments, parseBuildStamp, removeOldBuild, sha256, startedAsScript
} from "./build-web-demo.mjs";
import demoConfig from "../apps/desktop/vite.demo.config";
import { INSTALLED_PLUGIN_WORKER_CSP } from "../apps/desktop/src/plugins/installedPluginAssetPath";
import { browserCandidates } from "./web-demo/cdp.mjs";
import { FORBIDDEN_MENU_WORDS, forbiddenMenuWord } from "./web-demo/menuWords.mjs";
import { headersFor, parseHeadersFile, serveSite, MAX_LINE_CHARS, MAX_RULES } from "./web-demo/serve.mjs";

// The demo config builds on the normal one, which loads the whole app's build setup. Only the demo's part is under test.
vi.mock("../apps/desktop/vite.config", () => ({ default: {} }));

const here = path.dirname(fileURLToPath(import.meta.url));
const identity = {
  home: "/home/chemist",
  root: "/work/chemdraft-agent-7",
  realRoot: "/work/chemdraft-agent-7",
  folderName: "chemdraft-agent-7",
  branch: "agentctl/web-demo/site",
  stamp: "12.01.10.00-quietfox",
  stampSuffix: "quietfox"
};

const GOOD_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>ChemDraft in your browser</title>
    <meta name="description" content="Draw chemical structures in your browser." />
    <link rel="canonical" href="https://chemdraft.ai/demo/" />
    <link rel="icon" type="image/png" href="/demo/chemdraft-icon.png" />
    <meta property="og:image" content="https://chemdraft.ai/assets/workspace-reaction-scheme.webp" />
    <script type="module" crossorigin src="/demo/assets/index-abc123.js"></script>
    <link rel="modulepreload" crossorigin href="/demo/assets/vendor-def456.js">
    <link rel="stylesheet" crossorigin href="/demo/assets/index-abc123.css">
  </head>
  <body>
    <noscript>This demo needs JavaScript. <a href="https://chemdraft.ai/">Get the app</a>.</noscript>
    <!-- <script>alert("a comment is not a script")</script> -->
    <div id="root"></div>
  </body>
</html>`;

const GOOD_APP = `window.title=" — ChemDraft browser demo";const o="Open Issue Page";`;

const checks = (problems: { check: string; file: string; message: string }[]) => problems.map(problem => `${problem.check}:${problem.file}`);

describe("limits", () => {
  it("passes small files and a file of exactly 25 MiB", () => {
    expect(checkLimits([{ path: "demo/a.js", size: 10, symlink: false }, { path: "demo/b.wasm", size: MAX_FILE_BYTES, symlink: false }])).toEqual([]);
  });
  it("fails a file over 25 MiB, naming it", () => {
    const problems = checkLimits([{ path: "demo/assets/engine.wasm", size: MAX_FILE_BYTES + 1, symlink: false }]);
    expect(checks(problems)).toEqual(["limits:demo/assets/engine.wasm"]);
    expect(problems[0]!.message).toMatch(/25 MiB/);
  });
  it("passes 20,000 files and fails 20,001", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `demo/f${index}.js`, size: 1, symlink: false }));
    expect(checkLimits(many(MAX_FILE_COUNT))).toEqual([]);
    expect(checks(checkLimits(many(MAX_FILE_COUNT + 1)))).toEqual(["limits:(whole folder)"]);
  });
  it("fails a symbolic link", () => {
    expect(checks(checkLimits([{ path: "demo/link.js", size: 5, symlink: true }]))).toEqual(["limits:demo/link.js"]);
  });
});

describe("source maps", () => {
  it("fails a .map file, whatever the case", () => {
    expect(checks(checkSourceMaps([{ path: "demo/assets/index-abc.js.map" }, { path: "demo/assets/x.MAP" }]))).toEqual([
      "source-maps:demo/assets/index-abc.js.map", "source-maps:demo/assets/x.MAP"
    ]);
  });
  it("passes a folder without one", () => {
    expect(checkSourceMaps([{ path: "demo/assets/index-abc.js" }, { path: "demo/index.html" }])).toEqual([]);
  });
});

describe("leaks of the checkout, the machine and the session", () => {
  const scan = (text: string, who = identity) => checkLeaks([{ path: "demo/assets/a.js", text }], who);

  it("passes text that holds none of them", () => {
    expect(scan('const a="ChemDraft 1.2.6 preview · browser demo";')).toEqual([]);
  });
  it("fails the checkout's folder name when it is distinctive", () => {
    const problems = scan('x="/builds/chemdraft-agent-7/apps/desktop"');
    expect(checks(problems)).toContain("leaks:demo/assets/a.js");
  });
  it("fails the branch name", () => {
    expect(scan('label="agentctl/web-demo/site"').map(problem => problem.message).join()).toMatch(/branch name/);
  });
  it("fails the home folder path as written, with forward slashes, and escaped inside a string", () => {
    expect(scan('p="/home/chemist/x"').length).toBeGreaterThan(0);
    const windows = { ...identity, home: "C:\\Users\\Chemist", root: "C:\\work\\chemdraft-agent-7", folderName: "other" };
    expect(scan('p="C:\\\\Users\\\\Chemist\\\\AppData"', windows).length).toBeGreaterThan(0);
    expect(scan('p="c:/users/chemist/appdata"', windows).length).toBeGreaterThan(0);
    expect(scan('p="file:///C:/Users/Chemist/x"', windows).length).toBeGreaterThan(0);
  });
  it("does not take a longer name for the home folder", () => {
    expect(scan('p="/home/chemistry/notes"')).toEqual([]);
  });
  it("fails the checkout's path", () => {
    expect(scan('at "/work/chemdraft-agent-7/apps/desktop/src/x.ts"').length).toBeGreaterThan(0);
  });
  it("fails the current build stamp and its suffix", () => {
    expect(scan('const s="12.01.10.00-quietfox"').map(problem => problem.message).join()).toMatch(/build stamp/);
    expect(scan('const s="by quietfox"').map(problem => problem.message).join()).toMatch(/suffix/);
  });
  it("passes a different stamp", () => {
    expect(scan('const s="12.01.10.00-other"')).toEqual([]);
  });

  describe("a checkout in a folder named like the app (what a plain git clone makes)", () => {
    const cloned = { ...identity, home: "/Users/someone", root: "/Users/someone/code/ChemDraft", realRoot: "/Users/someone/code/ChemDraft", folderName: "ChemDraft", branch: "main", stamp: undefined, stampSuffix: undefined };
    const usual = [
      '<a href="https://github.com/jgassens/ChemDraft/issues/new">Report</a>', 'import "@chemdraft/chem-core";', 'p="C:\\\\Program Files\\\\ChemDraft\\\\x"',
      'x="ChemDraft [agentctl/foo]"', 'x="/Applications/ChemDraft.app"', 'x="ChemDraft/apps"'
    ];
    it("passes with the app's usual texts, in any case", () => {
      for (const folderName of ["ChemDraft", "chemdraft", "CHEMDRAFT"]) {
        for (const text of usual) expect(scan(text, { ...cloned, folderName })).toEqual([]);
      }
      expect(leakMatchers(cloned).map(matcher => matcher.label)).toEqual(["the home folder path", "the checkout's folder path"]);
    });
    it("still fails when the checkout's full path, or the home folder, is in a text", () => {
      expect(scan('at "/Users/someone/code/ChemDraft/apps/desktop/src/x.ts"', cloned).map(problem => problem.message).join()).toMatch(/checkout's folder path/);
      expect(scan('at "/Users/someone/notes.txt"', cloned).map(problem => problem.message).join()).toMatch(/home folder path/);
      const windows = { ...cloned, home: "C:\\Users\\Chemist", root: "C:\\work\\ChemDraft", realRoot: "C:\\work\\ChemDraft" };
      expect(scan('p="C:\\\\work\\\\ChemDraft\\\\apps"', windows).length).toBeGreaterThan(0);
    });
    it("still fails a distinctive folder name that only contains the app's name", () => {
      expect(scan('x="/builds/chemdraft-agent-7/apps"', { ...cloned, folderName: "chemdraft-agent-7" }).length).toBeGreaterThan(0);
    });
  });

  describe("a folder or branch name that is an ordinary word", () => {
    const plain = { ...identity, home: "", root: "", realRoot: "", folderName: "site", branch: "main", stamp: undefined, stampSuffix: undefined };
    it("is left alone in ordinary text, which holds the word everywhere", () => {
      expect(scan("composite website opposite site-wide the main site, same-site cookies", plain)).toEqual([]);
      expect(scan('see "protonate/site.py" and example.site/page', plain)).toEqual([]);
    });
    it("is left alone before an escape in the code, and found before the backslash of a path", () => {
      const named = { ...plain, folderName: "plugin" };
      expect(scan(String.raw`throw Error("Plugin \"x\" and its plugin\"")`, named)).toEqual([]);
      expect(scan(String.raw`id:z.regex(/^plugin\.[A-Z]/),t="a plugin\nworker"`, named)).toEqual([]);
      expect(scan(String.raw`see plugin\apps`, named).length).toBeGreaterThan(0);
      expect(scan(String.raw`p="plugin\\apps"`, named).length).toBeGreaterThan(0);
      expect(scan(String.raw`p='say \"D:\\work\\plugin\"'`, named).length).toBeGreaterThan(0);
    });
    it("is found as part of a path or of the window label", () => {
      expect(scan('x="/worktrees/site/apps/desktop"', plain).length).toBeGreaterThan(0);
      expect(scan('x="site/apps/desktop"', plain).length).toBeGreaterThan(0);
      expect(scan('x="site [agentctl/foo]"', plain).length).toBeGreaterThan(0);
    });
    it("is never searched for the default branch", () => {
      const names = leakMatchers({ ...plain, folderName: "", branch: "main" });
      expect(names).toEqual([]);
      expect(leakMatchers({ ...plain, folderName: "", branch: "master" })).toEqual([]);
    });
  });
});

describe("the agent bridge", () => {
  const scan = (text: string) => checkBridge([{ path: "demo/assets/a.js", text }]);
  it("fails the global name", () => {
    expect(scan('window.__CHEMDRAFT_AGENT__=bridge')).toHaveLength(1);
    expect(scan('const n="__CHEMDRAFT_AGENT__";window[n]=b')).toHaveLength(1);
  });
  it("fails each switch that turns it on", () => {
    expect(scan('localStorage.getItem("chemdraft.agentBridge")')).toHaveLength(1);
    expect(scan('params.get("chemdraftAgentBridge")')).toHaveLength(1);
  });
  it("passes a bundle without them", () => {
    expect(scan('params.get("window")==="about"')).toEqual([]);
  });
});

describe("the demo page", () => {
  const withPage = (change: (page: string) => string) => checkDemoPage(change(GOOD_PAGE));

  it("passes a good page, with a script inside a comment and a link to another site", () => {
    expect(checkDemoPage(GOOD_PAGE)).toEqual([]);
  });
  it("fails an inline script", () => {
    const problems = withPage(page => page.replace("</head>", "<script>window.x = 1</script></head>"));
    expect(problems.map(problem => problem.message).join()).toMatch(/inline script/);
    expect(problems[0]!.file).toBe("demo/index.html");
  });
  it("fails a script from another site, with a full address or two slashes", () => {
    expect(withPage(page => page.replace("/demo/assets/index-abc123.js", "https://cdn.example.com/x.js")).map(problem => problem.message).join()).toMatch(/another site/);
    expect(withPage(page => page.replace("/demo/assets/index-abc123.js", "//cdn.example.com/x.js")).map(problem => problem.message).join()).toMatch(/another site/);
  });
  it("fails a stylesheet or preconnect from another site", () => {
    expect(withPage(page => page.replace("</head>", '<link rel="stylesheet" href="https://fonts.example.com/a.css"></head>')).length).toBeGreaterThan(0);
    expect(withPage(page => page.replace("</head>", '<link rel="preconnect" href="https://fonts.example.com"></head>')).length).toBeGreaterThan(0);
  });
  it("fails an inline event handler", () => {
    expect(withPage(page => page.replace('<div id="root">', '<div id="root" onclick="x()">')).map(problem => problem.message).join()).toMatch(/event handler/);
  });
  it("fails a <base> tag", () => {
    expect(withPage(page => page.replace("</head>", '<base href="/x/"></head>')).length).toBeGreaterThan(0);
  });
  it("fails a missing title, description or canonical link", () => {
    expect(withPage(page => page.replace(/<title>.*<\/title>/, "")).map(problem => problem.message).join()).toMatch(/title/);
    expect(withPage(page => page.replace(/<title>.*<\/title>/, "<title> </title>")).map(problem => problem.message).join()).toMatch(/title/);
    expect(withPage(page => page.replace(/<meta name="description"[^>]*>/, "")).map(problem => problem.message).join()).toMatch(/description/);
    expect(withPage(page => page.replace(/<meta name="description"[^>]*>/, '<meta name="description" content="">')).map(problem => problem.message).join()).toMatch(/description/);
    expect(withPage(page => page.replace(/<link rel="canonical"[^>]*>/, "")).map(problem => problem.message).join()).toMatch(/canonical/);
  });
  it("fails a canonical link to the wrong address", () => {
    expect(withPage(page => page.replace("https://chemdraft.ai/demo/", "https://example.com/demo/")).map(problem => problem.message).join()).toMatch(/canonical/);
  });
});

describe("the demo flag", () => {
  const script = (text: string, file = "demo/assets/index-abc.js") => ({ path: file, text });

  it("passes the demo: every flag-on text present and no flag-off text", () => {
    expect(checkFlag([script(GOOD_APP)])).toEqual([]);
  });
  it("fails when the flag-on texts are missing (the normal app was built), naming that no demo was found", () => {
    const problems = checkFlag([script("const title=document.title;")]);
    expect(problems).toHaveLength(FLAG_TEXTS.on.length);
    expect(problems[0]!.message).toMatch(/not the demo/);
  });
  it("fails a text that only the flag-off app has, naming the file", () => {
    const problems = checkFlag([script(GOOD_APP + 'x="Would you like to email a crash report?"', "demo/assets/main-1.js")]);
    expect(checks(problems)).toEqual(["demo-flag:demo/assets/main-1.js"]);
  });
  it("reads scripts only", () => {
    expect(checkFlag([script(GOOD_APP), { path: "demo/index.html", text: "Would you like to email a crash report?" }])).toEqual([]);
  });
  it("does not take the built-in plugin's scripts for the app's", () => {
    expect(checkFlag([script(GOOD_APP, "demo/plugins/org.example/1.0.0/entry.js")])).toHaveLength(FLAG_TEXTS.on.length);
  });
  it("names texts that are still in the app's source, on the flag's side (so a reworded message cannot go unnoticed)", () => {
    for (const { text, source } of [...FLAG_TEXTS.on, ...FLAG_TEXTS.off]) {
      const code = readFileSync(path.join(REPO_ROOT, source), "utf8");
      expect(code, `${source} no longer has "${text}": update FLAG_TEXTS in scripts/web-demo/checks.mjs`).toContain(text);
      expect(code).toMatch(/WEB_DEMO/);
    }
  });
});

describe("a made-up folder", () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

  const makeSite = (changes: Record<string, string | Buffer | null> = {}) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "web-demo-test-"));
    folders.push(root);
    const files: Record<string, string | Buffer> = {
      "demo/index.html": GOOD_PAGE,
      "demo/assets/index-abc123.js": GOOD_APP,
      "demo/assets/engine-abc.wasm": Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
      "demo/chemdraft-icon.png": Buffer.from([137, 80, 78, 71]),
      _headers: "/demo/*\n  X-Frame-Options: DENY\n"
    };
    for (const [name, content] of Object.entries(changes)) {
      if (content === null) delete files[name];
      else files[name] = content;
    }
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(root, ...name.split("/"));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    return root;
  };

  it("passes, and lists its files sorted with forward slashes on every platform", () => {
    const root = makeSite();
    const result = checkSite(root, identity);
    expect(result.problems).toEqual([]);
    expect(result.fileCount).toBe(5);
    expect(listFiles(root).map(file => file.path)).toEqual(["_headers", "demo/assets/engine-abc.wasm", "demo/assets/index-abc123.js", "demo/chemdraft-icon.png", "demo/index.html"]);
    expect(result.totalBytes).toBe(listFiles(root).reduce((sum, file) => sum + file.size, 0));
  });
  it("hashes the sorted list of file hashes and paths, the same for the same content", () => {
    const first = checkSite(makeSite(), identity);
    const second = checkSite(makeSite(), identity);
    expect(first.filesSha256).toBe(second.filesSha256);
    const expected = sha256(Buffer.from(first.entries.map(entry => `${entry.sha256}  ${entry.path}\n`).join(""), "utf8"));
    expect(first.filesSha256).toBe(expected);
    expect(fileListSha256(first.entries)).toBe(expected);
    const changed = checkSite(makeSite({ "demo/assets/index-abc123.js": GOOD_APP + "//" }), identity);
    expect(changed.filesSha256).not.toBe(first.filesSha256);
  });
  it("fails a source map, naming the file", () => {
    const result = checkSite(makeSite({ "demo/assets/index-abc123.js.map": "{}" }), identity);
    expect(checks(result.problems)).toEqual(["source-maps:demo/assets/index-abc123.js.map"]);
  });
  it("fails a leaked name in a script, naming the file", () => {
    const result = checkSite(makeSite({ "demo/assets/index-abc123.js": GOOD_APP + 'const root="/work/chemdraft-agent-7/x";' }), identity);
    expect(result.problems.map(problem => problem.file)).toContain("demo/assets/index-abc123.js");
  });
  it("fails the bridge, an unswapped flag, and a missing page", () => {
    expect(checkSite(makeSite({ "demo/assets/index-abc123.js": GOOD_APP + 'window.__CHEMDRAFT_AGENT__=1' }), identity).problems.map(problem => problem.check)).toContain("bridge");
    expect(checkSite(makeSite({ "demo/assets/index-abc123.js": "const nothing=1;" }), identity).problems.map(problem => problem.check)).toContain("demo-flag");
    expect(checks(checkSite(makeSite({ "demo/index.html": null }), identity).problems)).toContain("page:demo/index.html");
  });
  it("fails an inline script in the page, naming demo/index.html", () => {
    const result = checkSite(makeSite({ "demo/index.html": GOOD_PAGE.replace("</body>", "<script>1</script></body>") }), identity);
    expect(checks(result.problems)).toEqual(["page:demo/index.html"]);
  });
  it("only notes a path inside a binary file (the rule is for text files)", () => {
    const result = checkSite(makeSite({ "demo/assets/engine-abc.wasm": Buffer.from("\0asm\0/home/chemist/build/engine.cpp\0") }), identity);
    expect(result.problems).toEqual([]);
    expect(result.warnings.map(warning => warning.file)).toEqual(["demo/assets/engine-abc.wasm"]);
  });

  describe("compared with its build record, which is what the browser check does before it serves a folder", () => {
    /** The record a build would write for `root`, in a folder of its own (beside the site folder, never in it). */
    function recordOf(root: string, label: string, change: Record<string, unknown> = {}) {
      const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-record-"));
      folders.push(folder);
      const file = path.join(folder, "web-demo-site.build.json");
      writeFileSync(file, JSON.stringify({ ...buildRecord({ version: "1.2.6", label, commit: "0123456789abcdef", result: checkSite(root, identity) }), ...change }));
      return file;
    }
    const compare = (root: string, recordFile: string, release = false) =>
      checkFolderAgainstRecord({ folder: root, recordFile, release, repoRoot: path.dirname(root) });

    it("works out the file count, the size and filesSha256 the way checkSite does", () => {
      const root = makeSite();
      const result = checkSite(root, identity);
      expect(folderFingerprint(root)).toEqual({ fileCount: result.fileCount, totalBytes: result.totalBytes, filesSha256: result.filesSha256 });
    });
    it("passes the folder the record describes, for the label the run wants", () => {
      const root = makeSite();
      const preview = compare(root, recordOf(root, "preview"));
      expect(preview.problem).toBeUndefined();
      expect(preview.record).toMatchObject({ version: "1.2.6", label: "preview", commit: "0123456789abcdef" });
      expect(compare(root, recordOf(root, ""), true).problem).toBeUndefined();
    });
    it("stops when there is no record, or one that cannot be read or has no hash", () => {
      const root = makeSite();
      const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-record-"));
      folders.push(folder);
      expect(compare(root, path.join(folder, "absent.json")).problem).toMatch(/there is no build record/);
      writeFileSync(path.join(folder, "broken.json"), "{ not json");
      expect(compare(root, path.join(folder, "broken.json")).problem).toMatch(/cannot be read/);
      writeFileSync(path.join(folder, "empty.json"), "{}");
      expect(compare(root, path.join(folder, "empty.json")).problem).toMatch(/no filesSha256/);
      expect(compare(path.join(folder, "no-such-folder"), recordOf(root, "preview")).problem).toMatch(/cannot be read/);
    });
    it("stops when a file changed, was added or was taken away since the record (an old build in the folder)", () => {
      const root = makeSite();
      const record = recordOf(root, "preview");
      writeFileSync(path.join(root, "demo", "assets", "index-abc123.js"), GOOD_APP + "//newer");
      expect(compare(root, record).problem).toMatch(/not the build that .* describes/);
      const other = makeSite();
      const otherRecord = recordOf(other, "preview");
      writeFileSync(path.join(other, "demo", "extra.js"), "1");
      expect(compare(other, otherRecord).problem).toMatch(/old or changed build/);
      const third = makeSite();
      const thirdRecord = recordOf(third, "preview");
      rmSync(path.join(third, "demo", "chemdraft-icon.png"));
      expect(compare(third, thirdRecord).problem).toMatch(/old or changed build/);
    });
    it("stops when the label is not the one the run wants: none with --release, preview without", () => {
      const root = makeSite();
      expect(compare(root, recordOf(root, "preview"), true).problem).toMatch(/label is "preview", but --release wants no label/);
      expect(compare(root, recordOf(root, ""), false).problem).toMatch(/label is "", but a run without --release wants "preview"/);
      expect(compare(root, recordOf(root, "beta"), false).problem).toMatch(/label is "beta"/);
    });
    it("says what to run, with --release when the run is one", () => {
      const root = makeSite();
      const folder = mkdtempSync(path.join(os.tmpdir(), "web-demo-record-"));
      folders.push(folder);
      expect(compare(root, path.join(folder, "absent.json")).problem).toMatch(/node scripts\/build-web-demo\.mjs$/);
      expect(compare(root, path.join(folder, "absent.json"), true).problem).toMatch(/node scripts\/build-web-demo\.mjs --release$/);
    });
  });
});

describe("the build script as a program, and an old build", () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

  /** A throwaway repository with the build script and its checks in it (so REPO_ROOT is that folder) and an old build in dist. */
  function makeRepo() {
    const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "web-demo-repo-")));
    folders.push(root);
    mkdirSync(path.join(root, "scripts", "web-demo"), { recursive: true });
    cpSync(path.join(here, "build-web-demo.mjs"), path.join(root, "scripts", "build-web-demo.mjs"));
    cpSync(path.join(here, "web-demo", "checks.mjs"), path.join(root, "scripts", "web-demo", "checks.mjs"));
    // Nothing is committed, so the checkout is dirty: the build refuses it.
    expect(spawnSync("git", ["init", "-q"], { cwd: root, env: cleanEnvironment() }).status).toBe(0);
    mkdirSync(path.join(root, "dist", "web-demo-site", "demo"), { recursive: true });
    writeFileSync(path.join(root, "dist", "web-demo-site", "demo", "index.html"), "old build");
    writeFileSync(path.join(root, "dist", "web-demo-site.build.json"), '{"label":"preview"}');
    return root;
  }
  /** A git that was started from a hook of another repository would work on that one. */
  function cleanEnvironment() {
    const environment = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete environment[name];
    return environment;
  }
  const run = (script: string, cwd: string, args: string[] = []) =>
    spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", timeout: 60_000, env: cleanEnvironment() });
  const oldBuild = (root: string) => [existsSync(path.join(root, "dist", "web-demo-site")), existsSync(path.join(root, "dist", "web-demo-site.build.json"))];
  /** A link to a folder; false where the computer will not make one (Windows without the right). */
  function link(target: string, at: string): boolean {
    try { symlinkSync(target, at, "junction"); return true; } catch { return false; }
  }

  it("removes the old folder and the old record before it can refuse a checkout with uncommitted changes", () => {
    const root = makeRepo();
    const result = run(path.join(root, "scripts", "build-web-demo.mjs"), root);
    expect(result.stderr).toMatch(/the checkout has uncommitted changes/);
    expect(result.status).toBe(1);
    expect(oldBuild(root)).toEqual([false, false]);
  });
  it("leaves the old build alone when it only prints its usage, or is given an argument it does not know", () => {
    const root = makeRepo();
    expect(run(path.join(root, "scripts", "build-web-demo.mjs"), root, ["--help"]).status).toBe(0);
    expect(run(path.join(root, "scripts", "build-web-demo.mjs"), root, ["--publish"]).status).toBe(2);
    expect(oldBuild(root)).toEqual([true, true]);
  });
  it("removeOldBuild takes the folder and the record, and does not mind when they are not there", () => {
    const root = makeRepo();
    removeOldBuild(path.join(root, "dist", "web-demo-site"), path.join(root, "dist", "web-demo-site.build.json"));
    expect(oldBuild(root)).toEqual([false, false]);
    expect(() => removeOldBuild(path.join(root, "dist", "web-demo-site"), path.join(root, "dist", "web-demo-site.build.json"))).not.toThrow();
  });
  it("removeOldBuild takes the record first, so a folder that cannot be removed is not vouched for by it", () => {
    const root = makeRepo();
    // A path with a NUL character makes the folder's removal throw on every platform.
    expect(() => removeOldBuild("bad\0folder", path.join(root, "dist", "web-demo-site.build.json"))).toThrow();
    expect(oldBuild(root)).toEqual([true, false]);
  });

  it("runs when it is started through a linked folder (it did nothing there, and exited 0)", ctx => {
    const root = makeRepo();
    if (!link(path.join(root, "scripts"), path.join(root, "linked-scripts"))) ctx.skip();
    const result = run(path.join(root, "linked-scripts", "build-web-demo.mjs"), root);
    expect(result.stderr).toMatch(/the checkout has uncommitted changes/);
    expect(result.status).toBe(1);
    expect(oldBuild(root)).toEqual([false, false]);
  });
  it("tells the script that was started by its real path, whatever way it was reached", ctx => {
    const root = makeRepo();
    const real = path.join(root, "scripts", "build-web-demo.mjs");
    const url = pathToFileURL(real).href;
    expect(startedAsScript(url, real)).toBe(true);
    expect(startedAsScript(url, path.join(root, "scripts", "..", "scripts", "build-web-demo.mjs"))).toBe(true);
    expect(startedAsScript(url, undefined)).toBe(false);
    expect(startedAsScript(url, path.join(root, "scripts", "web-demo", "checks.mjs"))).toBe(false);
    expect(startedAsScript(url, path.join(root, "scripts", "no-such-file.mjs"))).toBe(false);
    if (!link(path.join(root, "scripts"), path.join(root, "linked-scripts"))) ctx.skip();
    expect(startedAsScript(url, path.join(root, "linked-scripts", "build-web-demo.mjs"))).toBe(true);
  });
});

describe("arguments and the build stamp", () => {
  it("takes --release and --allow-dirty, and refuses anything else", () => {
    expect(parseArguments([])).toEqual({ release: false, allowDirty: false });
    expect(parseArguments(["--release", "--allow-dirty"])).toEqual({ release: true, allowDirty: true });
    expect(parseArguments(["--publish"])).toEqual({ error: 'unknown argument "--publish"' });
  });
  it("takes a local zip of the plugin with --plugin-zip, which needs a file", () => {
    expect(parseArguments(["--plugin-zip", "here.zip", "--release"])).toEqual({ release: true, allowDirty: false, pluginZip: path.resolve("here.zip") });
    expect(parseArguments(["--plugin-zip"])).toEqual({ error: "--plugin-zip needs a file" });
    expect(parseArguments(["--plugin-zip", "--release"])).toEqual({ error: "--plugin-zip needs a file" });
  });
  it("names the plugin, its version and its SHA-256 in the build record", () => {
    const result = { fileCount: 1, totalBytes: 1, filesSha256: "f", warnings: [] };
    const plugin = { pin: { id: "org.example", name: "Example", version: "1.0.0", sha256: "abc" } };
    expect(buildRecord({ version: "1.2.6", label: "", commit: "c", result, plugin }).plugins).toEqual([{ id: "org.example", name: "Example", version: "1.0.0", zipSha256: "abc" }]);
  });
  it('labels a build "preview" until it is a release build', () => {
    expect(labelFor(false)).toBe("preview");
    expect(labelFor(true)).toBe("");
  });
  it("reads the stamp and its suffix from buildStamp.ts", () => {
    expect(parseBuildStamp('const CURRENT_BUILD_STAMP = "12.23.16.50-settingsvalue";\n\nexport { CURRENT_BUILD_STAMP };'))
      .toEqual({ stamp: "12.23.16.50-settingsvalue", suffix: "settingsvalue" });
    expect(parseBuildStamp("nothing here")).toBeUndefined();
    const real = parseBuildStamp(readFileSync(path.join(REPO_ROOT, "apps", "desktop", "src", "buildStamp.ts"), "utf8"));
    expect(real?.stamp).toMatch(/^\d\d\.\d\d\.\d\d\.\d\d-[a-z0-9-]+$/);
  });
});

describe("the demo build's own stamp (apps/desktop/vite.demo.config.ts)", () => {
  type Context = { resolve: (...args: unknown[]) => Promise<{ id: string } | null>; error: (message: string) => never };
  type Hooks = {
    name: string;
    enforce?: string;
    resolveId: (this: Context, source: string, importer: string | undefined, options: object) => Promise<string | null>;
    load: (this: Context, id: string) => string | null | undefined;
  };
  const named = (plugins: unknown) => (plugins as Hooks[]).find(plugin => plugin.name === "chemdraft-web-demo-build-stamp")!;
  const appPlugin = named(demoConfig.plugins);
  const workerPlugin = named((demoConfig.worker!.plugins as () => unknown)());
  const realFile = path.join(REPO_ROOT, "apps", "desktop", "src", "buildStamp.ts");
  const version = JSON.parse(readFileSync(path.join(REPO_ROOT, "apps", "desktop", "package.json"), "utf8")).version as string;
  const importer = path.join(REPO_ROOT, "apps", "desktop", "src", "MainWindow.tsx");
  const context = (resolvesTo: string | null): Context => ({
    resolve: vi.fn(async () => (resolvesTo === null ? null : { id: resolvesTo })),
    error: message => { throw new Error(message); }
  });
  const moduleId = async (plugin: Hooks, source = "./buildStamp") => plugin.resolveId.call(context(realFile), source, importer, {});
  const stampIn = (code: string) => /^export const CURRENT_BUILD_STAMP = ("[^"]+");\n$/.exec(code)?.[1];

  it("is in the app's plugins and the workers', and runs before the others", () => {
    expect(appPlugin).toBeDefined();
    expect(workerPlugin).toBeDefined();
    expect([appPlugin.enforce, workerPlugin.enforce]).toEqual(["pre", "pre"]);
  });

  it("answers an import of src/buildStamp.ts, however it is written, with its own module", async () => {
    for (const plugin of [appPlugin, workerPlugin]) {
      const id = await moduleId(plugin);
      expect(id).toMatch(/^\0/);
      expect(await moduleId(plugin, "../buildStamp.ts")).toBe(id);
      expect(await moduleId(plugin, "/src/buildStamp")).toBe(id);
    }
  });

  it("leaves other files alone, even one with the same name somewhere else", async () => {
    const elsewhere = context(path.join(REPO_ROOT, "apps", "desktop", "src", "perf", "buildStamp.ts"));
    expect(await appPlugin.resolveId.call(elsewhere, "./buildStamp", importer, {})).toBeNull();
    const unrelated = context(realFile);
    expect(await appPlugin.resolveId.call(unrelated, "./flag", importer, {})).toBeNull();
    expect(unrelated.resolve).not.toHaveBeenCalled();
    expect(await appPlugin.resolveId.call(unrelated, "./buildStamp", undefined, {})).toBeNull();
    expect(await appPlugin.resolveId.call(context(null), "./buildStamp", importer, {})).toBeNull();
  });

  it("exports the same name with the version and the short commit, and nothing of the session", async () => {
    const real = parseBuildStamp(readFileSync(realFile, "utf8"))!;
    for (const plugin of [appPlugin, workerPlugin]) {
      const code = plugin.load.call(context(null), (await moduleId(plugin))!)!;
      const stamp = JSON.parse(stampIn(code)!) as string;
      expect(stamp).toMatch(new RegExp(`^${version.replace(/\./g, "\\.")}( [0-9a-f]{7,40})?$`));
      expect(code).not.toContain(real.stamp);
      expect(code).not.toContain(real.suffix);
      expect(String(demoConfig.define!.__BUILD_STAMP__)).toBe(JSON.stringify(stamp));
    }
  });

  it("defines About's build code: exactly 8 characters of the commit, or nothing without git", () => {
    const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
    const code = JSON.parse(String(demoConfig.define!.__WEB_DEMO_BUILD__)) as string;
    expect(code).toBe(git.status === 0 ? git.stdout.trim().slice(0, 8) : "");
    expect(code).toMatch(/^([0-9a-f]{8})?$/);
  });

  it("stops the build if the real file loads anyway, with or without a query", () => {
    for (const id of [realFile, `${realFile}?t=1`, realFile.split(path.sep).join("/")]) {
      expect(() => appPlugin.load.call(context(null), id), id).toThrow(/normal buildStamp\.ts/);
      expect(() => workerPlugin.load.call(context(null), id), id).toThrow(/normal buildStamp\.ts/);
    }
    expect(appPlugin.load.call(context(null), path.join(REPO_ROOT, "apps", "desktop", "src", "main.tsx"))).toBeNull();
  });

  it("is what the leak check looks for, so a stamp that got in anyway still fails the build", () => {
    const real = parseBuildStamp(readFileSync(realFile, "utf8"))!;
    const who = { ...identity, stamp: real.stamp, stampSuffix: real.suffix };
    expect(checkLeaks([{ path: "demo/assets/MainWindow-x.js", text: `const s="${real.stamp}"` }], who).map(problem => problem.message).join()).toMatch(/build stamp/);
  });
});

describe("the browser check's menu words", () => {
  it("refuses an item named Settings, with or without the dots and a shortcut", () => {
    for (const text of ["Settings", "Settings…", "Settings...", "Settings…⌘,", "Settings…Ctrl+,", "Settings Ctrl+,", "Settings⌥⌘,", "  Settings…  ", "settings"]) {
      expect(forbiddenMenuWord(text), text).toBe("Settings");
    }
  });
  it("lets Drawn Structure Settings through: it is a panel that works", () => {
    for (const text of ["Drawn Structure Settings", "Drawn Structure Settings⇧⌘D", "Structure Settings…", "Settings Panel", "Toolbar Settings"]) {
      expect(forbiddenMenuWord(text), text).toBeUndefined();
    }
  });
  it("still refuses the other words wherever they are in an item, in any case", () => {
    expect(FORBIDDEN_MENU_WORDS).toEqual(["Preferences", "Plugins", "Insert Table", "Customize", "3D Debugger", "Tour"]);
    for (const word of FORBIDDEN_MENU_WORDS) {
      expect(forbiddenMenuWord(`Show ${word}…⌘,`), word).toBe(word);
      expect(forbiddenMenuWord(word.toUpperCase()), word).toBe(word);
    }
    expect(forbiddenMenuWord("Molecular Inspector")).toBeUndefined();
  });
});

describe("cloudflare/demo-headers.txt", () => {
  const text = readFileSync(path.join(REPO_ROOT, "cloudflare", "demo-headers.txt"), "utf8");
  const parsed = parseHeadersFile(text);
  const paths = ["/demo/", "/demo/assets/index-abc123.js", "/demo/assets/engine-abc.wasm", "/demo/assets/worker-9f.js", "/demo/chemdraft-icon.png", "/demo/anything/else.json"];
  const securityHeaders = ["Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "Cross-Origin-Opener-Policy", "Permissions-Policy"];
  /** The one rule that names a host: the preview Worker's. `:account` is the account's workers.dev name. */
  const previewPattern = "https://chemdraft-demo-preview.:account.workers.dev/*";
  const previewHost = "chemdraft-demo-preview.example-account.workers.dev";
  const liveHosts = ["chemdraft.ai", "www.chemdraft.ai", "127.0.0.1", "localhost"];
  const robots = (host: string | undefined, pathname: string) => headersFor(parsed.rules, pathname, { host }).headers.get("x-robots-tag")?.value;

  it("is one Cloudflare can take: at most 100 rules, no line over 2,000 characters, a space after every !", () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.rules.length).toBeLessThanOrEqual(MAX_RULES);
    expect(Math.max(...text.split(/\r?\n/).map(line => line.length))).toBeLessThan(MAX_LINE_CHARS);
    expect(parseHeadersFile("/demo/*\n  !Cache-Control\n").errors.join()).toMatch(/space after the !/);
    expect(parseHeadersFile(`/demo/*\n  X: ${"a".repeat(2000)}\n`).errors.join()).toMatch(/2000/);
  });
  it("sets each header in one rule only, for every kind of path under /demo/, on the live hosts and on the preview's", () => {
    for (const host of [undefined, previewHost, ...liveHosts]) {
      for (const pathname of paths) {
        const matching = parsed.rules.filter(rule => headersFor([rule], pathname, { host }).rules.length === 1);
        const names = matching.flatMap(rule => rule.entries.filter(entry => !entry.detach).map(entry => entry.name.toLowerCase()));
        expect(new Set(names).size, `${host} ${pathname} gets a header from two rules: ${names.join(", ")}`).toBe(names.length);
      }
    }
  });
  it("gives every path under /demo/ exactly one policy and the other security headers", () => {
    for (const pathname of paths) {
      const { headers } = headersFor(parsed.rules, pathname);
      for (const name of securityHeaders) {
        const value = headers.get(name.toLowerCase())?.value;
        expect(value, `${pathname} has no ${name}`).toBeTruthy();
      }
      expect(headers.get("content-security-policy")!.value.split("default-src")).toHaveLength(2);
    }
  });
  it("matches the page's folder address with the /demo/* rule too (a splat may be empty): the one assumption about Cloudflare's matching", () => {
    expect(headersFor(parsed.rules, "/demo/").rules).toEqual(["/demo/", "/demo/*"]);
  });
  describe("the built-in plugin's files, /demo/plugins/", () => {
    const folder = "/demo/plugins/org.chemdraft.nmr.predictor/0.5.0/";
    const files = ["entry.js", "nmrWorker-G4Ai3--W.js", "ort-wasm-simd-threaded-xRxoZKkW.mjs", "ort-wasm-simd-threaded-_SXXjhZY.wasm", "13C.fp16-BhkwpXK5.onnx", "LICENSE"];
    it("get exactly the policy the desktop app gives installed plugins, once, and keep the other security headers", () => {
      for (const host of [undefined, previewHost, ...liveHosts]) {
        for (const file of files) {
          const { headers } = headersFor(parsed.rules, folder + file, { host });
          expect(headers.get("content-security-policy")!.value, file).toBe(INSTALLED_PLUGIN_WORKER_CSP);
          const page = headersFor(parsed.rules, "/demo/assets/x.js", { host }).headers;
          for (const name of securityHeaders.slice(1)) expect(headers.get(name.toLowerCase())!.value, `${file} ${name}`).toBe(page.get(name.toLowerCase())!.value);
          expect(headers.get("cache-control")!.value).toBe("public, max-age=0, must-revalidate");
        }
      }
    });
    it("depend on the rule's order and its removal: * sorts before p, and without the removal two policies would be joined", () => {
      expect(headersFor(parsed.rules, `${folder}entry.js`).rules).toEqual(["/demo/*", "/demo/plugins/*"]);
      const rule = parsed.rules.find(candidate => candidate.pattern === "/demo/plugins/*")!;
      expect(rule.entries.map(entry => [entry.detach, entry.name])).toEqual([[true, "Content-Security-Policy"], [false, "Content-Security-Policy"]]);
    });
    it("do not change the policy of the page or of the app's own files", () => {
      for (const pathname of paths) expect(headersFor(parsed.rules, pathname).headers.get("content-security-policy")!.value).toContain("'unsafe-eval'");
      expect(INSTALLED_PLUGIN_WORKER_CSP).not.toContain("'unsafe-eval'");
    });
  });
  it("applies to /demo/ only, apart from the preview's one rule (which has no path of its own)", () => {
    for (const pathname of ["/", "/index.html", "/assets/app.js", "/demo", "/demonstration/", "/other/demo/", "/blog/demo/index.html"]) {
      expect(headersFor(parsed.rules, pathname).rules, pathname).toEqual([]);
      for (const host of liveHosts) expect(headersFor(parsed.rules, pathname, { host }).rules, `${host}${pathname}`).toEqual([]);
    }
    expect(parsed.rules.filter(rule => !rule.pattern.startsWith("/demo")).map(rule => rule.pattern)).toEqual([previewPattern]);
  });
  describe("the preview's rule: a whole address, and one header", () => {
    it("is the last rule, an address that begins with https, with no port and one splat, and sets X-Robots-Tag: noindex and nothing else", () => {
      expect(parsed.rules.at(-1)).toEqual({ pattern: previewPattern, entries: [{ detach: false, name: "X-Robots-Tag", value: "noindex" }] });
      expect(previewPattern.split("*")).toHaveLength(2);
      expect(parsed.errors).toEqual([]);
      for (const rule of parsed.rules.slice(0, -1)) {
        expect(rule.entries.map(entry => entry.name.toLowerCase()), rule.pattern).not.toContain("x-robots-tag");
      }
    });
    it("gives every answer of the preview host noindex, whatever the path, and no answer of any other host", () => {
      for (const host of [previewHost, "chemdraft-demo-preview.other.workers.dev", "CHEMDRAFT-DEMO-PREVIEW.Example-Account.workers.dev"]) {
        for (const pathname of [...paths, "/", "/demo", "/demo/no-such-file.js", "/anything"]) expect(robots(host, pathname), `${host}${pathname}`).toBe("noindex");
      }
      for (const host of [
        ...liveHosts, undefined,
        "chemdraft-demo.example-account.workers.dev", // the live Worker's own workers.dev name, which has "workers_dev": false
        "abc123-chemdraft-demo-preview.example-account.workers.dev", // an address per upload, which "preview_urls": false never makes
        "chemdraft-demo-preview.a.b.workers.dev", // a placeholder is one label of the host, not several
        "chemdraft-demo-preview..workers.dev",
        "chemdraft-demo-preview.example-account.workers.dev.evil.example",
        "evil.example"
      ]) {
        for (const pathname of [...paths, "/", "/demo", "/anything"]) expect(robots(host, pathname), `${host}${pathname}`).toBeUndefined();
      }
    });
    it("sorts after every path rule (\"/\" before \"h\"), so the rules above it run first and it joins nothing", () => {
      const { rules, headers } = headersFor(parsed.rules, "/demo/", { host: previewHost });
      expect(rules).toEqual(["/demo/", "/demo/*", previewPattern]);
      expect(headers.get("x-robots-tag")).toEqual({ name: "X-Robots-Tag", value: "noindex" });
      // The same page on the preview and on the live host differs by that one header.
      const live = headersFor(parsed.rules, "/demo/", { host: "chemdraft.ai" }).headers;
      expect([...headers.keys()].filter(key => !live.has(key))).toEqual(["x-robots-tag"]);
      for (const [key, { value }] of live) expect(headers.get(key)?.value, key).toBe(value);
    });
    it("says in a comment what is known of Cloudflare's matching and what is only assumed", () => {
      expect(text).toMatch(/UTF-8 byte\) order/);
      expect(text).toMatch(/placeholder \(:name\) matches every character but the delimiter/);
      // The 404 and the 307 are measured, not assumed (the real preview, 2026-12-24).
      expect(text).toMatch(/Not in the documentation, but measured on the real preview[\s\S]*404/);
      expect(text).not.toMatch(/so assumed until a preview has answered/);
    });
    it("is read by the parser as Cloudflare words it: an address must begin with https and take no port", () => {
      expect(parseHeadersFile(`${previewPattern}\n  X-Robots-Tag: noindex\n`).errors).toEqual([]);
      expect(parseHeadersFile("http://a.workers.dev/*\n  X: y\n").errors.join()).toMatch(/must begin with https/);
      expect(parseHeadersFile("https://a.workers.dev:8080/*\n  X: y\n").errors.join()).toMatch(/has a port/);
      expect(parseHeadersFile("a.workers.dev/*\n  X: y\n").errors.join()).toMatch(/not a path/);
    });
  });
  it("has a policy that allows no other site, no inline script, and no more than the plan names", () => {
    const policy = headersFor(parsed.rules, "/demo/").headers.get("content-security-policy")!.value;
    const directives = new Map(policy.split(";").map(part => part.trim().split(/\s+/)).map(([name, ...sources]) => [name!, sources]));
    expect(policy).not.toMatch(/https?:|\/\/|\*/);
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'", "'unsafe-eval'"]);
    expect(directives.get("script-src")).not.toContain("'unsafe-inline'");
    expect(directives.get("connect-src")).toEqual(["'self'"]);
    expect(directives.get("base-uri")).toEqual(["'none'"]);
    expect(directives.get("form-action")).toEqual(["'none'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    // A real run started four workers, all from files. A worker from a blob would be refused.
    expect(directives.get("worker-src")).toEqual(["'self'"]);
    const allowedSources = new Set(["'self'", "'none'", "data:", "blob:", "'wasm-unsafe-eval'", "'unsafe-eval'", "'unsafe-inline'"]);
    for (const [name, sources] of directives) {
      for (const source of sources) expect(allowedSources.has(source), `${name} allows ${source}`).toBe(true);
    }
    // 'unsafe-inline' only where it cannot run code.
    expect([...directives].filter(([, sources]) => sources.includes("'unsafe-inline'")).map(([name]) => name)).toEqual(["style-src"]);
    // blob: only for pictures drawn from memory.
    expect([...directives].filter(([, sources]) => sources.includes("blob:")).map(([name]) => name)).toEqual(["img-src"]);
  });
  it("has the other headers the plan names, and leaves the clipboard on", () => {
    const { headers } = headersFor(parsed.rules, "/demo/");
    expect(headers.get("x-content-type-options")!.value).toBe("nosniff");
    expect(headers.get("x-frame-options")!.value).toBe("DENY");
    expect(headers.get("referrer-policy")!.value).toBe("strict-origin-when-cross-origin");
    expect(headers.get("cross-origin-opener-policy")!.value).toBe("same-origin");
    const permissions = headers.get("permissions-policy")!.value;
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb", "serial", "hid"]) expect(permissions).toContain(`${feature}=()`);
    expect(permissions).not.toMatch(/clipboard/);
  });
  it("revalidates the page every time (without joining Cloudflare's default), and asks about every other file each time too, hashed ones included", () => {
    expect(headersFor(parsed.rules, "/demo/").headers.get("cache-control")!.value).toBe("public, max-age=0, must-revalidate, no-transform");
    // Hashed files and the icon keep Cloudflare's default: kept by the browser, asked about each time, a short 304 when unchanged.
    for (const pathname of ["/demo/assets/index-abc123.js", "/demo/assets/engine-abc.wasm", "/demo/chemdraft-icon.png"]) {
      expect(headersFor(parsed.rules, pathname).headers.get("cache-control")!.value, pathname).toBe("public, max-age=0, must-revalidate");
    }
  });
  it("sets no long Cache-Control anywhere, because a rule cannot tell a 404 from a 200 and a kept 'not found' could not be cleared", () => {
    expect(text).not.toMatch(/^[^#\n]*(?:31536000|immutable)/m);
    for (const rule of parsed.rules) {
      for (const entry of rule.entries.filter(candidate => !candidate.detach && /^(?:cdn-cache-control|cloudflare-cdn-cache-control|cache-control|expires)$/i.test(candidate.name))) {
        expect(entry.value, rule.pattern).not.toMatch(/(?:max-age|s-maxage)=(?!0\b)\d|immutable/i);
      }
    }
    // Only the page's rule says anything about Cache-Control, so a missing file under /demo/assets/ gets no long value from a rule.
    expect(parsed.rules.filter(rule => rule.entries.some(entry => /^cache-control$/i.test(entry.name))).map(rule => rule.pattern)).toEqual(["/demo/"]);
    expect(text).toMatch(/#.*do not add "Cache-Control: public, max-age=31536000, immutable"[\s\S]*404/);
    // Measured for a missing file outside /demo/assets/: with no such rule it gets no Cache-Control at all, not Cloudflare's default.
    expect(text).toMatch(/a missing file gets no Cache-Control at all/);
    expect(text).not.toMatch(/missing file[^.\n]*gets (?:the|Cloudflare's) default/i);
  });
  it("keeps no-transform off the files in /demo/assets/, so Cloudflare still compresses them", () => {
    expect(headersFor(parsed.rules, "/demo/assets/index-abc123.js").headers.get("cache-control")!.value).not.toMatch(/no-transform/);
  });
  it("says in a comment why 'unsafe-eval' is there", () => {
    expect(text).toMatch(/#.*'unsafe-eval'[\s\S]*WHY IT IS HERE[\s\S]*RDKit and IsoSpec/);
  });
});

describe("the two demo Workers: cloudflare/demo-preview.wrangler.jsonc and cloudflare/demo.wrangler.jsonc", () => {
  const readRaw = (name: string) => readFileSync(path.join(REPO_ROOT, "cloudflare", name), "utf8");
  const previewRaw = readRaw("demo-preview.wrangler.jsonc");
  const liveRaw = readRaw("demo.wrangler.jsonc");

  /** JSON with the comments cut out, respecting strings. */
  function stripComments(source: string): string {
    let out = "";
    let inString = false;
    for (let index = 0; index < source.length; index++) {
      const char = source[index]!;
      if (inString) {
        out += char;
        if (char === "\\") out += source[++index] ?? "";
        else if (char === '"') inString = false;
      } else if (char === '"') {
        inString = true;
        out += char;
      } else if (char === "/" && source[index + 1] === "/") {
        while (index < source.length && source[index] !== "\n") index++;
        out += "\n";
      } else if (char === "/" && source[index + 1] === "*") {
        index += 2;
        while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index++;
        index++;
      } else {
        out += char;
      }
    }
    return out;
  }
  const preview = JSON.parse(stripComments(previewRaw));
  const live = JSON.parse(stripComments(liveRaw));
  const site = JSON.parse(stripComments(readRaw("wrangler.jsonc")));

  it("are two Workers, each apart from the website's", () => {
    expect(preview.name).toBe("chemdraft-demo-preview");
    expect(live.name).toBe("chemdraft-demo");
    expect(new Set([preview.name, live.name, site.name]).size).toBe(3);
  });

  describe("the preview: one workers.dev address, and no route in any commit", () => {
    it("is on workers.dev with no address per upload", () => {
      expect(preview.workers_dev).toBe(true);
      expect(preview.preview_urls).toBe(false);
    });
    it("has no route of any kind, so deploying it can never reach chemdraft.ai", () => {
      // Only these keys: a "routes", "route", "env" (which can carry its own routes) or "triggers" would be a new one.
      expect(Object.keys(preview).sort()).toEqual(["assets", "compatibility_date", "name", "preview_urls", "workers_dev"]);
      expect(JSON.stringify(preview)).not.toMatch(/chemdraft\.ai|custom_domain|zone_name|"pattern"/);
    });
    it("says so, and points at the live file for the reasons", () => {
      expect(previewRaw).toMatch(/THIS FILE HAS NO ROUTE, IN ANY COMMIT\. Deploying it can never reach chemdraft\.ai/);
      expect(previewRaw).toMatch(/Not locked: anyone who has the address can open it/);
      expect(previewRaw).toMatch(/cloudflare\/demo\.wrangler\.jsonc/);
      // The reasons are written once, in the live file.
      expect(previewRaw).not.toMatch(/trailing \*|next\s+site deploy|precedence over a custom domain/);
    });
  });

  describe("the live Worker: the two routes, active in the file, and no workers.dev address", () => {
    const routes = [{ pattern: "chemdraft.ai/demo*", zone_name: "chemdraft.ai" }, { pattern: "www.chemdraft.ai/demo*", zone_name: "chemdraft.ai" }];
    it("has exactly the two routes, one per host, each ending in *", () => {
      expect(live.routes).toEqual(routes);
      expect(live).not.toHaveProperty("route");
      expect(Object.keys(live).sort()).toEqual(["assets", "compatibility_date", "name", "preview_urls", "routes", "workers_dev"]);
    });
    it("is not on workers.dev and has no address per upload, so the one public copy is chemdraft.ai", () => {
      expect(live.workers_dev).toBe(false);
      expect(live.preview_urls).toBe(false);
    });
    it("starts with a line in capitals: deploying it changes the public page and needs the owner's yes for that very build", () => {
      expect(liveRaw.split("\n")[0]).toBe("// DEPLOYING THIS CHANGES THE PUBLIC PAGE AT CHEMDRAFT.AI/DEMO/ AND NEEDS THE OWNER'S YES FOR THAT VERY BUILD.");
    });
    /** Cloudflare's rule: the pattern is matched against the whole address, the query string included, and * is any run of characters. */
    const matches = (pattern: string, address: string) =>
      new RegExp(`^${pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(address);
    it("has routes that match an address with a query string, as a link shared on social media has", () => {
      for (const { pattern } of live.routes) {
        const host = pattern.split("/")[0]!;
        for (const rest of ["/demo", "/demo/", "/demo?fbclid=abc123", "/demo/?fbclid=abc123", "/demo/assets/index-abc.js"]) {
          expect(matches(pattern, host + rest), `${pattern} against ${host}${rest}`).toBe(true);
        }
        for (const rest of ["/", "/index.html", "/privacy/", "/other/demo/"]) {
          expect(matches(pattern, host + rest), `${pattern} against ${host}${rest}`).toBe(false);
        }
      }
      // What the routes would be without the *: the bare address does not match once a query string follows it.
      expect(matches("chemdraft.ai/demo", "chemdraft.ai/demo?fbclid=abc123")).toBe(false);
    });
    it("keeps the reasons, once: why a Worker of its own, why each pattern ends in *, and what /demo then reserves", () => {
      expect(liveRaw).toMatch(/Why a second Worker/);
      expect(liveRaw).toMatch(/pattern without a\s+\/\/ trailing \* does not match one/);
      expect(liveRaw).toMatch(/EVERY address that starts with \/demo then belongs to this Worker/);
      expect(liveRaw).toMatch(/the website must not use one/);
      expect(liveRaw.match(/EVERY address that starts with/g)).toHaveLength(1);
    });
  });

  describe("the two agree, so the build the owner sees on the preview is the build that goes live", () => {
    it("serve the folder that scripts/build-web-demo.mjs writes", () => {
      for (const config of [preview, live]) expect(path.resolve(path.join(REPO_ROOT, "cloudflare"), config.assets.directory)).toBe(OUTPUT_FOLDER);
      expect(path.relative(REPO_ROOT, OUTPUT_FOLDER).split(path.sep)).toEqual(["dist", "web-demo-site"]);
    });
    it("have the same asset settings: /demo goes to /demo/, and a missing file answers 404", () => {
      expect(preview.assets).toEqual(live.assets);
      expect(live.assets.html_handling).toBe("auto-trailing-slash");
      expect(live.assets.not_found_handling).toBe("none");
    });
    it("have the website's compatibility date", () => {
      expect(preview.compatibility_date).toBe(live.compatibility_date);
      expect(live.compatibility_date).toBe(site.compatibility_date);
    });
  });
});

describe("docs/releasing/web-demo.md: the Wrangler commands", () => {
  const guide = readFileSync(path.join(REPO_ROOT, "docs", "releasing", "web-demo.md"), "utf8");
  /** Every `npx wrangler@4 ...` in the guide, but the login, which names no Worker. */
  const commands = guide.split("\n").flatMap(line => (line.match(/npx wrangler@4 [^`]*/g) ?? []).map(command => command.trim())).filter(command => !/ login$/.test(command));

  it("puts a --config on every command, and one of the two files", () => {
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command, command).toMatch(/--config cloudflare\/demo(?:-preview)?\.wrangler\.jsonc$/);
  });
  it("deploys the preview with the preview file and goes live with the live file, and never deletes the live Worker", () => {
    expect(commands).toContain("npx wrangler@4 deploy --config cloudflare/demo-preview.wrangler.jsonc");
    expect(commands).toContain("npx wrangler@4 deploy --config cloudflare/demo.wrangler.jsonc");
    expect(commands).toContain("npx wrangler@4 delete --config cloudflare/demo-preview.wrangler.jsonc");
    expect(commands.filter(command => /wrangler@4 delete/.test(command))).toEqual(["npx wrangler@4 delete --config cloudflare/demo-preview.wrangler.jsonc"]);
    expect(commands.filter(command => /wrangler@4 rollback/.test(command)).every(command => /rollback <[^>]+> --config cloudflare\/demo\.wrangler\.jsonc$/.test(command))).toBe(true);
  });
  it("has no command that is safe or not depending on the commit: no `versions upload`, no look-up of which job this is", () => {
    expect(guide).not.toMatch(/versions upload|git grep|out of (?:the|a) comment|routes are (?:still )?in a comment|has both the released app and the routes/i);
  });
  it("says plainly that the preview is not locked, and that no public page links to it or writes its address", () => {
    const plain = guide.replaceAll("`", "").replace(/\s+/g, " ");
    expect(plain).toMatch(/anyone who has the address can open it/i);
    expect(plain).toMatch(/not linked from chemdraft\.ai, the README, a pull request or anywhere else public, and its address is written in none of them/i);
  });
});

describe("the local server for the browser check", () => {
  const folders: string[] = [];
  const servers: { close(): Promise<unknown> }[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A folder like the demo's (a page, a hashed file, a `_headers`), served. `headers` is the text of its `_headers`. */
  const serveFolder = async (headers: string | Buffer) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "web-demo-serve-"));
    folders.push(root);
    mkdirSync(path.join(root, "demo", "assets"), { recursive: true });
    writeFileSync(path.join(root, "demo", "index.html"), GOOD_PAGE);
    writeFileSync(path.join(root, "demo", "assets", "app-abc.js"), "1");
    writeFileSync(path.join(root, "_headers"), headers);
    const server = await serveSite(root);
    servers.push(server);
    return server;
  };
  const realHeaders = () => readFileSync(path.join(REPO_ROOT, "cloudflare", "demo-headers.txt"));

  /** A request to this server that says it is for `host` (what a browser sends; fetch would not let a test set it). */
  const asking = (server: { origin: string }, host: string, pathname: string) => new Promise<{ status: number; headers: IncomingHttpHeaders }>((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port: Number(new URL(server.origin).port), path: pathname, headers: { Host: host } }, response => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers }));
    });
    sent.on("error", reject);
    sent.end();
  });

  it("applies _headers, redirects /demo, serves the folder's index, hides _headers, and answers 404", async () => {
    const server = await serveFolder(realHeaders());

    const page = await fetch(`${server.origin}/demo/`, { redirect: "manual" });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");

    const asset = await fetch(`${server.origin}/demo/assets/app-abc.js`);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    expect(asset.headers.get("content-type")).toMatch(/javascript/);

    const bare = await fetch(`${server.origin}/demo`, { redirect: "manual" });
    expect(bare.status).toBe(307);
    expect(bare.headers.get("location")).toBe("/demo/");

    for (const missing of ["/demo/nope.js", "/_headers", "/", "/demo/assets", "/demo/assets/not-yet-abc123.js"]) {
      expect((await fetch(`${server.origin}${missing}`, { redirect: "manual" })).status, missing).toBe(404);
    }
  });

  it("gives the built-in plugin's files the installed-plugin policy and a type a browser can use, and never the page's policy", async () => {
    const server = await serveFolder(realHeaders());
    const folder = path.join(folders.at(-1)!, "demo", "plugins", "org.example", "1.0.0");
    mkdirSync(path.join(folder, "data"), { recursive: true });
    const types: Record<string, string> = {
      "entry.js": "text/javascript; charset=utf-8", "loader.mjs": "text/javascript; charset=utf-8", "engine.wasm": "application/wasm",
      "model.onnx": "application/octet-stream", "manifest.json": "application/json", LICENSE: "text/plain; charset=utf-8", "data/DATA_LICENSE.md": "text/markdown; charset=utf-8"
    };
    for (const [name, type] of Object.entries(types)) {
      writeFileSync(path.join(folder, ...name.split("/")), "1");
      const answer = await fetch(`${server.origin}/demo/plugins/org.example/1.0.0/${name}`);
      expect(answer.status, name).toBe(200);
      expect(answer.headers.get("content-type"), name).toBe(type);
      expect(answer.headers.get("content-security-policy"), name).toBe(INSTALLED_PLUGIN_WORKER_CSP);
      expect(answer.headers.get("x-content-type-options"), name).toBe("nosniff");
      // Asked about again, it has the same one policy.
      const again = await fetch(answer.url, { headers: { "If-None-Match": answer.headers.get("etag")! } });
      expect(again.status, name).toBe(304);
      expect(again.headers.get("content-security-policy"), name).toBe(INSTALLED_PLUGIN_WORKER_CSP);
    }
    // So has a file that is not there: an old worker's file after an update, say.
    for (const name of ["gone.js", "gone.onnx", "gone/LICENSE"]) {
      const gone = await fetch(`${server.origin}/demo/plugins/org.example/1.0.0/${name}`);
      expect(gone.status, name).toBe(404);
      expect(gone.headers.get("content-security-policy"), name).toBe(INSTALLED_PLUGIN_WORKER_CSP);
    }
    expect((await fetch(`${server.origin}/demo/assets/app-abc.js`)).headers.get("content-security-policy")).toContain("'unsafe-eval'");
  });

  describe("a 404 and a 307 (measured on the real preview, 2026-12-24)", () => {
    it("carry the headers of every rule that matches, and not Cloudflare's own default Cache-Control", async () => {
      const server = await serveFolder(realHeaders());
      // A missing file under /demo/ gets the /demo/* security headers, and no Cache-Control at all: no rule sets one for it.
      for (const missing of ["/demo/nope.js", "/demo/assets/not-yet-abc123.js"]) {
        const gone = await fetch(`${server.origin}${missing}`);
        expect(gone.status, missing).toBe(404);
        expect(gone.headers.get("content-security-policy"), missing).toContain("default-src 'none'");
        expect(gone.headers.get("x-frame-options"), missing).toBe("DENY");
        expect(gone.headers.get("cache-control"), missing).toBeNull();
      }
      // Outside /demo/ no demo rule matches.
      const elsewhere = await fetch(`${server.origin}/nope`);
      expect(elsewhere.status).toBe(404);
      expect(elsewhere.headers.get("content-security-policy")).toBeNull();
      expect(elsewhere.headers.get("cache-control")).toBeNull();
      // The forward from /demo has no default either.
      const bare = await fetch(`${server.origin}/demo`, { redirect: "manual" });
      expect(bare.status).toBe(307);
      expect(bare.headers.get("cache-control")).toBeNull();
    });

    it("carry a rule's Cache-Control, so a long max-age for /demo/assets/* coming back would show in the 404 (the test above then fails)", async () => {
      const server = await serveFolder("/demo/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n");
      const gone = await fetch(`${server.origin}/demo/assets/not-yet-abc123.js`);
      expect(gone.status).toBe(404);
      expect(gone.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(gone.headers.get("cache-control")).toMatch(/max-age=[1-9]/);
      // Only where the rule's path matches.
      expect((await fetch(`${server.origin}/demo/nope.js`)).headers.get("cache-control")).toBeNull();
      // A file that is there carries it joined to Cloudflare's default, as for any rule.
      expect((await fetch(`${server.origin}/demo/assets/app-abc.js`)).headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, public, max-age=31536000, immutable");
    });

    it("send /demo/index.html to /demo/ with a 307, like /demo, with the headers of the rules that match", async () => {
      const server = await serveFolder(realHeaders());
      const index = await fetch(`${server.origin}/demo/index.html`, { redirect: "manual" });
      expect(index.status).toBe(307);
      expect(index.headers.get("location")).toBe("/demo/");
      expect(index.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(index.headers.get("cache-control")).toBeNull();
      expect((await index.text())).toBe("");
      // The folder itself is still the page, and a file that is not there stays a 404.
      expect((await fetch(`${server.origin}/demo/`, { redirect: "manual" })).status).toBe(200);
      expect((await fetch(`${server.origin}/demo/assets/index.html`, { redirect: "manual" })).status).toBe(404);
    });

    it("send /demo/index.html on to the folder's own address, whatever the text of the request path (never to another host)", async () => {
      const server = await serveFolder(realHeaders());
      // `fetch` and `new URL` clean a path up first. `node:http` sends it as written, which is what an attacker's client does.
      const raw = (pathname: string) => asking(server, "chemdraft.ai", pathname);
      const sent = [
        "/demo/index.html",
        "/demo//index.html",
        "/./demo/index.html",
        "/demo/%2e%2e/demo/index.html",
        "/.//evil.example/..%2fdemo/index.html",
        "/%2f%2fevil.example/..%2fdemo/index.html",
        "/.//evil.example///..%2fdemo/index.html",
        "/demo/..%2fdemo/index.html",
        "/demo/\\index.html"
      ];
      for (const pathname of sent) {
        const answer = await raw(pathname);
        // Wherever it finds the file, the answer is the forward to the folder, and one slash begins it: a Location that
        // began with two would be read as another host.
        expect(answer.status, pathname).toBe(307);
        expect(answer.headers.location, pathname).toBe("/demo/");
        expect(answer.headers.location, pathname).toMatch(/^\/(?!\/)/);
      }
      // A request that finds nothing, or climbs out of the site, is still a 404, and the folder itself is still the page.
      expect((await raw("/.//evil.example/nothing.js")).status).toBe(404);
      expect((await raw("/.//evil.example//..%2f..%2fdemo/index.html")).status).toBe(404);
      expect((await raw("/demo/")).status).toBe(200);
    });

    it("forwards an index.html at the top of the site to /, and a folder with an unusual name with its name written out", async () => {
      const server = await serveFolder(realHeaders());
      const root = folders.at(-1)!;
      writeFileSync(path.join(root, "index.html"), GOOD_PAGE);
      mkdirSync(path.join(root, "a b", "c"), { recursive: true });
      writeFileSync(path.join(root, "a b", "c", "index.html"), GOOD_PAGE);
      const top = await asking(server, "chemdraft.ai", "/index.html");
      expect(top.status).toBe(307);
      expect(top.headers.location).toBe("/");
      const nested = await asking(server, "chemdraft.ai", "/.//a%20b//c/index.html");
      expect(nested.status).toBe(307);
      expect(nested.headers.location).toBe("/a%20b/c/");
    });

    it("carry the preview's X-Robots-Tag on the preview host only, whatever the path", async () => {
      const server = await serveFolder(realHeaders());
      const port = Number(new URL(server.origin).port);
      const previewHost = "chemdraft-demo-preview.example-account.workers.dev";
      for (const [pathname, status] of [["/demo/no-such-file.js", 404], ["/demo/assets/not-yet-abc123.js", 404], ["/nope", 404], ["/demo", 307], ["/demo/index.html", 307]] as const) {
        const onPreview = await asking(server, previewHost, pathname);
        expect(onPreview.status, pathname).toBe(status);
        expect(onPreview.headers["x-robots-tag"], `${previewHost}${pathname}`).toBe("noindex");
        for (const host of ["chemdraft.ai", "www.chemdraft.ai", `127.0.0.1:${port}`]) {
          const answer = await asking(server, host, pathname);
          expect(answer.status, `${host}${pathname}`).toBe(status);
          expect(answer.headers["x-robots-tag"], `${host}${pathname}`).toBeUndefined();
        }
      }
    });
  });

  describe("a 200 has an ETag, and that one tag in If-None-Match gets a 304; a list or * gets the file (measured on the real preview, 2026-12-24)", () => {
    const ask = (url: string, ifNoneMatch: string) => fetch(url, { headers: { "If-None-Match": ifNoneMatch } });

    it("answers 304 with no body, and says what the browser keeps", async () => {
      const server = await serveFolder(realHeaders());
      const url = `${server.origin}/demo/assets/app-abc.js`;
      const first = await fetch(url);
      const etag = first.headers.get("etag")!;
      expect(etag).toMatch(/^"[0-9a-f]+"$/);
      expect(await first.text()).toBe("1");

      const again = await ask(url, etag);
      expect(again.status).toBe(304);
      expect(await again.text()).toBe("");
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
      expect(again.headers.get("content-security-policy")).toContain("default-src 'none'");
    });

    it("takes one tag as it came, strong or weak, with a 304", async () => {
      const server = await serveFolder(realHeaders());
      const url = `${server.origin}/demo/assets/app-abc.js`;
      const etag = (await fetch(url)).headers.get("etag")!;
      for (const sent of [etag, `W/${etag}`]) expect((await ask(url, sent)).status, sent).toBe(304);
    });

    it("sends the file with a 200 for a list of tags (the right one in it included), for *, and for another tag", async () => {
      const server = await serveFolder(realHeaders());
      const url = `${server.origin}/demo/assets/app-abc.js`;
      const etag = (await fetch(url)).headers.get("etag")!;
      const sentLists = [`"other", ${etag}`, `${etag} , "other"`, `${etag},${etag}`, `W/${etag}, ${etag}`, "*"];
      for (const sent of [...sentLists, '"other"', 'W/"other"', "", `${etag}x`]) {
        const answer = await ask(url, sent);
        expect(answer.status, sent).toBe(200);
        expect(answer.headers.get("etag"), sent).toBe(etag);
        expect(await answer.text(), sent).toBe("1");
      }
    });

    it("gives each file its own tag, and the page one too, which follows its content", async () => {
      const server = await serveFolder(realHeaders());
      const script = (await fetch(`${server.origin}/demo/assets/app-abc.js`)).headers.get("etag");
      const page = await fetch(`${server.origin}/demo/`);
      const pageTag = page.headers.get("etag");
      expect(script).toBeTruthy();
      expect(pageTag).toBeTruthy();
      expect(pageTag).not.toBe(script);
      expect((await ask(`${server.origin}/demo/`, pageTag!)).status).toBe(304);
      expect((await ask(`${server.origin}/demo/`, script!)).status).toBe(200);
    });

    it("never answers 304 for a file that is not there", async () => {
      const server = await serveFolder(realHeaders());
      expect((await ask(`${server.origin}/demo/nope.js`, "*")).status).toBe(404);
    });
  });

  it("applies the preview's address rule (X-Robots-Tag: noindex) only to a request for that host", async () => {
    const server = await serveFolder(realHeaders());
    const port = Number(new URL(server.origin).port);

    for (const pathname of ["/demo/", "/demo/assets/app-abc.js"]) {
      for (const host of ["chemdraft-demo-preview.example-account.workers.dev", "chemdraft-demo-preview.example-account.workers.dev:443"]) {
        const answer = await asking(server, host, pathname);
        expect(answer.headers["x-robots-tag"], `${host}${pathname}`).toBe("noindex");
        expect(answer.headers["content-security-policy"], `${host}${pathname} keeps the policy`).toContain("default-src 'none'");
      }
      for (const host of ["chemdraft.ai", "www.chemdraft.ai", `127.0.0.1:${port}`, "chemdraft-demo.example-account.workers.dev"]) {
        const answer = await asking(server, host, pathname);
        expect(answer.headers["x-robots-tag"], `${host}${pathname}`).toBeUndefined();
        expect(answer.headers["content-security-policy"], `${host}${pathname} has the policy`).toContain("default-src 'none'");
      }
    }
    // And a plain fetch, which says 127.0.0.1: what the browser check gets when it serves the folder itself.
    expect((await fetch(`${server.origin}/demo/`)).headers.get("x-robots-tag")).toBeNull();
  });
});

describe("finding a browser", () => {
  it("lists Chrome and Edge in the usual places on each platform", () => {
    expect(browserCandidates("darwin")[0]).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(browserCandidates("darwin").some(candidate => candidate.endsWith("Microsoft Edge.app/Contents/MacOS/Microsoft Edge"))).toBe(true);
    const windows = browserCandidates("win32", { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" });
    expect(windows).toContain("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(windows).toContain("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
    expect(windows).toContain("C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe");
    expect(browserCandidates("linux")).toEqual([]);
  });
});

describe("the scripts' own wiring", () => {
  it("keeps the two entry scripts where the docs say", () => {
    for (const name of ["build-web-demo.mjs", "smoke-web-demo.mjs"]) {
      expect(readFileSync(path.join(here, name), "utf8")).toMatch(/^#!\/usr\/bin\/env node/);
    }
  });
  it("makes the browser check require Cut in the molecule's right-click menu, which the blank page's menu does not have", () => {
    const model = readFileSync(path.join(REPO_ROOT, "apps", "desktop", "src", "canvasContextMenuModel.ts"), "utf8");
    const pageMenu = /export const pageCanvasMenu[^;]*;/.exec(model)?.[0] ?? "";
    expect(pageMenu).toContain('"Paste"');
    expect(pageMenu).not.toContain('"Cut"');
    expect(model).toContain('command("clipboard.cut", "Cut")');
    const smoke = readFileSync(path.join(here, "smoke-web-demo.mjs"), "utf8");
    // The build code in About is compared with the record's commit, in a local run too.
    expect(smoke).toContain("builtRecord = record;\n      info(`checking");
    expect(smoke).toContain("`· build ${String(builtRecord.commit).slice(0, 8)}`");
    expect(smoke).toMatch(/where: "on the molecule"[^\n]*requires: "Cut"/);
    expect(smoke).not.toMatch(/where: "on the blank page"[^\n]*requires/);
  });
  it("gives the browser check names and words that the app and the plugin still have", () => {
    const smoke = readFileSync(path.join(here, "smoke-web-demo.mjs"), "utf8");
    const app = (...parts: string[]) => readFileSync(path.join(REPO_ROOT, "apps", "desktop", "src", ...parts), "utf8");
    expect(app("documentWindow", "canvas", "Spin3dOverlayView.tsx")).toContain("data-spin3d-overlay");
    expect(app("appMenu.ts")).toContain('"3D Workshop…"');
    const panel = app("documentWindow", "workshop3d", "Workshop3dPanel.tsx");
    for (const name of ['data-workshop3d-panel="browser"', "data-mode={show}", "aria-checked={value === show}", 'className="workshop3d-draw-view"',
      'aria-label="Close 3D Workshop"']) {
      expect(panel).toContain(name);
    }
    // Each mode the script chooses, and the 3D alone it expects a new model to open in.
    for (const mode of [...smoke.matchAll(/\[data-mode="([^"]+)"\]/g)].map(match => match[1]!)) expect(panel).toContain(`["${mode}", "`);
    expect(smoke).toContain('[data-mode="both"]');
    expect(app("documentWindow", "workshop3d", "useWorkshop3d.ts")).toContain('ask = current ?? "3d";');
    expect(app("documentWindow", "workshop3d", "Workshop3dLayer.tsx")).toContain("data-workshop3d-live={model.id}");
    expect(app("model3d", "livePaint.ts")).toContain('{ "data-live-model3d": "model"');
    const refused = /WORKSHOP_CANT_PULL = "([^"]+)"/.exec(smoke)![1]!;
    expect(panel).toContain(refused);
    expect(app("model3d", "liveModel.ts")).toContain(refused);
    const loading = /PLUGIN_LOADING = "\.([^"]+)"/.exec(smoke)![1]!;
    expect(app("webDemo", "demoPluginLoading.tsx")).toContain(`className="${loading}">Loading the NMR predictor…`);
    // The NMR panel's spectrum is drawn by NmrSpectrumBody, which LinkedFigureSpectrum renders for the NMR look.
    expect(app("plugins", "NmrSpectrumBody.tsx")).toContain("`lf-peak${");
    expect(app("plugins", "LinkedFigureSpectrum.tsx")).toContain("return <NmrSpectrumBody {...body} />;");
    for (const name of ["plugin-report-table", "plugin-report-kv-row"]) {
      expect(smoke).toContain(`.${name}`);
      expect(app("plugins", "PluginReportRenderer.tsx")).toContain(name);
    }
    expect(app("plugins", "PluginPanelSurface.tsx")).toContain("data-panel-id={panel.panelId}");
  });
  it("makes the browser check tell a prediction by the model from the plugin's fallback values", () => {
    const smoke = readFileSync(path.join(here, "smoke-web-demo.mjs"), "utf8");
    const failed = new RegExp(/NMR_MODEL_FAILED = \/(.+)\/;/.exec(smoke)![1]!);
    // The notices version 0.5.0 writes.
    for (const notice of [
      "The ¹³C GNN model is unavailable (missing); ¹³C shifts are HOSE lookup values. The ¹³C model file could not be read: Failed to fetch (NMR_GNN_MODEL_UNAVAILABLE)",
      "The ¹⁹F model data could not be loaded; no ¹⁹F shift is shown. (NMR_GNN_MODEL_UNAVAILABLE)",
      "GNN inference failed for ¹H; ¹H shifts are HOSE lookup values. (NMR_GNN_INFERENCE_FAILED)"
    ]) {
      expect(failed.test(notice), notice).toBe(true);
      expect(failed.test(notice.replace(/ \(NMR_\w+\)$/, "")), `${notice}, in words only`).toBe(true);
    }
    expect(failed.test("¹³C atoms 5: model and reference lookup disagree. (NMR_MODEL_LOOKUP_DISAGREEMENT)")).toBe(false);
  });
  it("makes the browser check ask for noindex on a workers.dev host and for its absence on any other", () => {
    const smoke = readFileSync(path.join(here, "smoke-web-demo.mjs"), "utf8");
    expect(smoke).toContain("const onPreview = /\\.workers\\.dev$/i.test(host);");
    expect(smoke).toContain("onPreview && !/(?:^|,)");
    expect(smoke).toContain("!onPreview && tag !== null");
    // Nothing compares the address it was given with the canonical one, so https://www.chemdraft.ai/demo/ is checked as it is.
    expect(smoke).not.toContain("CANONICAL_URL");
  });
});
