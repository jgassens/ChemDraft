import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLAG_TEXTS, MAX_FILE_BYTES, MAX_FILE_COUNT, OUTPUT_FOLDER, REPO_ROOT, checkBridge, checkDemoPage, checkFlag, checkLeaks, checkLimits,
  checkSite, checkSourceMaps, fileListSha256, labelFor, leakMatchers, listFiles, parseArguments, parseBuildStamp, sha256
} from "./build-web-demo.mjs";
import demoConfig from "../apps/desktop/vite.demo.config";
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

  describe("a folder or branch name that is an ordinary word", () => {
    const plain = { ...identity, home: "", root: "", realRoot: "", folderName: "site", branch: "main", stamp: undefined, stampSuffix: undefined };
    it("is left alone in ordinary text, which holds the word everywhere", () => {
      expect(scan("composite website opposite site-wide the main site, same-site cookies", plain)).toEqual([]);
      expect(scan('see "protonate/site.py" and example.site/page', plain)).toEqual([]);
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
});

describe("arguments and the build stamp", () => {
  it("takes --release and --allow-dirty, and refuses anything else", () => {
    expect(parseArguments([])).toEqual({ release: false, allowDirty: false });
    expect(parseArguments(["--release", "--allow-dirty"])).toEqual({ release: true, allowDirty: true });
    expect(parseArguments(["--publish"])).toEqual({ error: 'unknown argument "--publish"' });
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

  it("is one Cloudflare can take: at most 100 rules, no line over 2,000 characters, a space after every !", () => {
    expect(parsed.errors).toEqual([]);
    expect(parsed.rules.length).toBeLessThanOrEqual(MAX_RULES);
    expect(Math.max(...text.split(/\r?\n/).map(line => line.length))).toBeLessThan(MAX_LINE_CHARS);
    expect(parseHeadersFile("/demo/*\n  !Cache-Control\n").errors.join()).toMatch(/space after the !/);
    expect(parseHeadersFile(`/demo/*\n  X: ${"a".repeat(2000)}\n`).errors.join()).toMatch(/2000/);
  });
  it("sets each header in one rule only, for every kind of path under /demo/", () => {
    for (const pathname of paths) {
      const matching = parsed.rules.filter(rule => headersFor([rule], pathname).rules.length === 1);
      const names = matching.flatMap(rule => rule.entries.filter(entry => !entry.detach).map(entry => entry.name.toLowerCase()));
      expect(new Set(names).size, `${pathname} gets a header from two rules: ${names.join(", ")}`).toBe(names.length);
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
  it("applies to /demo/ only", () => {
    for (const pathname of ["/", "/index.html", "/assets/app.js", "/demo", "/demonstration/", "/other/demo/", "/blog/demo/index.html"]) {
      expect(headersFor(parsed.rules, pathname).rules, pathname).toEqual([]);
    }
    expect(parsed.rules.every(rule => rule.pattern.startsWith("/demo"))).toBe(true);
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
  it("revalidates the page every time (without joining Cloudflare's default), and keeps hashed files for a year", () => {
    expect(headersFor(parsed.rules, "/demo/").headers.get("cache-control")!.value).toBe("public, max-age=0, must-revalidate, no-transform");
    for (const pathname of ["/demo/assets/index-abc123.js", "/demo/assets/engine-abc.wasm"]) {
      expect(headersFor(parsed.rules, pathname).headers.get("cache-control")!.value).toBe("public, max-age=31536000, immutable");
    }
    // The icon has no content hash: Cloudflare's default (ask again) stays.
    expect(headersFor(parsed.rules, "/demo/chemdraft-icon.png").headers.get("cache-control")!.value).toBe("public, max-age=0, must-revalidate");
  });
  it("keeps no-transform off the files in /demo/assets/, so Cloudflare still compresses them", () => {
    expect(headersFor(parsed.rules, "/demo/assets/index-abc123.js").headers.get("cache-control")!.value).not.toMatch(/no-transform/);
  });
  it("says in a comment why 'unsafe-eval' is there", () => {
    expect(text).toMatch(/#.*'unsafe-eval'[\s\S]*WHY IT IS HERE[\s\S]*RDKit and IsoSpec/);
  });
});

describe("cloudflare/demo.wrangler.jsonc", () => {
  const raw = readFileSync(path.join(REPO_ROOT, "cloudflare", "demo.wrangler.jsonc"), "utf8");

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
  const config = JSON.parse(stripComments(raw));
  const site = JSON.parse(stripComments(readFileSync(path.join(REPO_ROOT, "cloudflare", "wrangler.jsonc"), "utf8")));

  it("parses, and is a second Worker apart from the website's", () => {
    expect(config.name).toBe("chemdraft-demo");
    expect(config.name).not.toBe(site.name);
  });
  it("uses the website's compatibility date", () => {
    expect(config.compatibility_date).toBe(site.compatibility_date);
  });
  it("serves the folder that scripts/build-web-demo.mjs writes", () => {
    expect(path.resolve(path.join(REPO_ROOT, "cloudflare"), config.assets.directory)).toBe(OUTPUT_FOLDER);
    expect(path.relative(REPO_ROOT, OUTPUT_FOLDER).split(path.sep)).toEqual(["dist", "web-demo-site"]);
  });
  it("sends /demo to /demo/ and answers 404 for a missing file", () => {
    expect(config.assets.html_handling).toBe("auto-trailing-slash");
    expect(config.assets.not_found_handling).toBe("none");
  });
  it("is on workers.dev with preview addresses, and has NO active route", () => {
    expect(config.workers_dev).toBe(true);
    expect(config.preview_urls).toBe(true);
    expect(config).not.toHaveProperty("routes");
    expect(config).not.toHaveProperty("route");
    expect(JSON.stringify(config)).not.toMatch(/chemdraft\.ai/);
  });
  it("keeps the four routes in a comment, each with its zone, and says nobody deploys without the owner", () => {
    for (const host of ["chemdraft.ai", "www.chemdraft.ai"]) {
      for (const suffix of ["/demo", "/demo/*"]) {
        expect(raw).toContain(`//     { "pattern": "${host}${suffix}", "zone_name": "chemdraft.ai" }`);
      }
    }
    expect(raw).toMatch(/NOBODY DEPLOYS THIS WITHOUT THE OWNER'S OK/);
    expect(raw).toMatch(/ONLY after the owner has seen the preview/);
  });
});

describe("the local server for the browser check", () => {
  const folders: string[] = [];
  const servers: { close(): Promise<unknown> }[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it("applies _headers, redirects /demo, serves the folder's index, hides _headers, and answers 404", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "web-demo-serve-"));
    folders.push(root);
    mkdirSync(path.join(root, "demo", "assets"), { recursive: true });
    writeFileSync(path.join(root, "demo", "index.html"), GOOD_PAGE);
    writeFileSync(path.join(root, "demo", "assets", "app-abc.js"), "1");
    writeFileSync(path.join(root, "_headers"), readFileSync(path.join(REPO_ROOT, "cloudflare", "demo-headers.txt")));
    const server = await serveSite(root);
    servers.push(server);

    const page = await fetch(`${server.origin}/demo/`, { redirect: "manual" });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate, no-transform");

    const asset = await fetch(`${server.origin}/demo/assets/app-abc.js`);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("content-type")).toMatch(/javascript/);

    const bare = await fetch(`${server.origin}/demo`, { redirect: "manual" });
    expect(bare.status).toBe(307);
    expect(bare.headers.get("location")).toBe("/demo/");

    for (const missing of ["/demo/nope.js", "/_headers", "/", "/demo/assets"]) {
      expect((await fetch(`${server.origin}${missing}`, { redirect: "manual" })).status, missing).toBe(404);
    }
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
});
