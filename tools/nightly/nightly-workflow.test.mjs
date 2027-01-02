import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { nightlyOverlay } from "../../scripts/nightly-overlay.mjs";
import { isStableAppOnlyBuild } from "../release/macos-build-plist.mjs";
import { releaseBody } from "./release-body.mjs";
import { MAC_BUILDS } from "./select.mjs";
import { nightlyKeys, sha, temporaryFolder } from "./nightly-test-fixtures.mjs";
import { nightlyFiles, PLATFORMS } from "./nightly-files.mjs";
import { checkOverlay, main as overlay } from "./overlay.mjs";
import { fetchSigner, signerPackages, signPackages } from "./tauri-signer.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/nightly.yml");
const jobs = new Map([...workflow.split(/^jobs:\n/m)[1].matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|$(?![\s\S]))/gm)].map(([, name, body]) => [name, body]));
const code = (body) => body.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
const VERSION = "1.2.7-nightly.20270102";

test("the nightly runs at 22:00 in Chicago, by hand, or for a pushed rehearsal, one at a time", () => {
  const on = code(workflow.split("\non:\n")[1].split("\npermissions:")[0]);
  assert.deepEqual([...on.matchAll(/^  (\w+):/gm)].map(([, name]) => name), ["schedule", "push", "workflow_dispatch"]);
  assert.match(on, /- cron: '0 22 \* \* \*'\n\s+timezone: "America\/Chicago"/);
  assert.match(on, /push:\n\s+branches: \[nightly-rehearsal\]\n/);
  assert.doesNotMatch(code(workflow), /pull_request|secrets: inherit/);
  assert.match(workflow, /\nconcurrency:\n  group: \$\{\{[^\n]+\}\}\n  cancel-in-progress: false\n/);
  assert.match(jobs.get("select"), /if: github\.repository == 'jgassens\/ChemDraft' && !github\.event\.repository\.fork\n/);
});

test("rehearsals have their own concurrency group, so they never replace a waiting nightly", () => {
  const expression = /\n {2}group: \$\{\{ (.+) \}\}\n/.exec(workflow)[1];
  // The expression's operators mean the same in JavaScript.
  const group = (event_name, rehearsal) => new Function("github", "inputs", `return ${expression}`)({ event_name }, { rehearsal });
  assert.equal(group("schedule", undefined), "nightly");
  assert.equal(group("workflow_dispatch", false), "nightly");
  assert.equal(group("workflow_dispatch", true), "nightly-rehearsal");
  assert.equal(group("push", undefined), "nightly-rehearsal");
});

test("each Mac app must open and stay open, signed or rehearsed, before any feed is written", () => {
  const open = code(jobs.get("macos-open"));
  assert.match(open, /^ {4}needs: \[select, macos-sign, macos-rehearse\]\n/);
  const condition = /^ {4}if: >-\n((?: {6}.*\n)+)/m.exec(open)[1].replace(/\s+/g, " ").trim();
  assert.equal(condition, "!failure() && !cancelled() && contains(needs.select.outputs.build, 'macos') && " +
    "(needs.macos-sign.result == 'success' || needs.macos-rehearse.result == 'success')");
  assert.match(open, /\n {8}include: \$\{\{ fromJSON\(needs\.select\.outputs\.mac_matrix\) \}\}\n/);
  assert.match(open, /\n {4}runs-on: \$\{\{ matrix\.runner \}\}\n/);
  assert.deepEqual(MAC_BUILDS.map(({ arch, runner }) => [arch, runner]), [["aarch64", "macos-15"], ["x86_64", "macos-15-intel"]]);
  assert.doesNotMatch(open, /secrets\.|environment:|: write\b|github\.token/);
  assert.match(open, /name: \$\{\{ needs\.select\.outputs\.rehearsal == 'true' && 'nightly-UNSIGNED-' \|\| 'nightly-' \}\}\$\{\{ matrix\.platform \}\}\n/);
  assert.match(open, /open-check\.mjs --dmg "\$\{dmg\}_UNSIGNED\.dmg"\n/);
  assert.match(open, /open-check\.mjs --dmg "\$dmg\.dmg" --signed\n/);
  assert.match(open, /if: needs\.select\.outputs\.rehearsal == 'false'\n[\s\S]+'assessments enabled'/);
  const feeds = code(jobs.get("feeds"));
  assert.match(feeds, /needs: \[[^\]]*\bmacos-open\]/);
  assert.match(feeds, /\(needs\.macos-open\.result == 'success' \|\| !contains\(needs\.select\.outputs\.build, 'macos'\)\)\n/);
});

test("only the signing jobs read a secret, in their signing steps only, and they run only the workflow commit's code", () => {
  const withSecrets = [...jobs].filter(([, body]) => /secrets\./.test(code(body))).map(([name]) => name);
  const withEnvironment = [...jobs].filter(([, body]) => /^ {4}environment:/m.test(body)).map(([name]) => name);
  assert.deepEqual(withSecrets, ["macos-sign", "sign-updates"]);
  assert.deepEqual(withEnvironment, withSecrets);
  const steps = {
    "macos-sign": ["Require the signing secrets and team", "Create the temporary signing keychain", "Sign the app, make the DMG, notarize and staple it", "Sign the final DMG for Sparkle"],
    "sign-updates": ["Sign the packages for the in-app updater"]
  };
  for (const name of withSecrets) {
    const body = code(jobs.get(name));
    assert.match(body, /\n {4}environment: nightly-signing\n/);
    const [head, ...rest] = body.split("\n      - ");
    assert.doesNotMatch(head, /secrets\./, name);
    assert.deepEqual(rest.filter((step) => step.includes("secrets.")).map((step) => step.split("\n")[0]), steps[name].map((step) => `name: ${step}`), name);
    assert.doesNotMatch(body, /needs\.select\.outputs\.commit \}\}\n\s+fetch-depth|^ {10}ref: .*outputs/m, name);
  }
  assert.deepEqual([...new Set(code(workflow).match(/secrets\.\w+/g))].sort(), ["APPLE_CERTIFICATE_P12", "APPLE_CERTIFICATE_PASSWORD",
    "APPLE_NOTARY_ISSUER_ID", "APPLE_NOTARY_KEY_ID", "APPLE_NOTARY_KEY_P8", "NIGHTLY_TAURI_PRIVATE_KEY", "SPARKLE_PRIVATE_KEY"].map((name) => `secrets.${name}`));
});

test("the Mac apps are built without secrets, signed only on main outside a rehearsal, and cleaned up after", () => {
  const build = code(jobs.get("macos-build"));
  assert.match(build, /\n {10}ref: \$\{\{ needs\.select\.outputs\.commit \}\}\n/);
  for (const line of ["CHEMDRAFT_STABLE_BUILD: '1'", "CHEMDRAFT_DEFER_MACOS_SIGNING: '1'", "CHEMDRAFT_NIGHTLY: '1'", "--platform macos --arch \"$ARCH\"",
    "--bundles app --ci --config \"$RUNNER_TEMP/nightly.conf.json\""]) assert.ok(build.includes(line), line);
  assert.doesNotMatch(build, /sign-macos-app|codesign|notarytool/);
  for (const name of ["macos-build", "macos-sign", "macos-rehearse"]) {
    const body = code(jobs.get(name));
    assert.match(body, /contains\(needs\.select\.outputs\.build, 'macos'\)/, name);
    assert.match(body, /\n {8}include: \$\{\{ fromJSON\(needs\.select\.outputs\.mac_matrix\) \}\}\n/, name);
  }
  const sign = code(jobs.get("macos-sign"));
  assert.match(sign, /name: Delete the signing keychain and key files\n {8}if: always\(\)\n/);
  assert.ok(sign.indexOf("Delete the signing keychain") < sign.indexOf("Fetch the pinned Sparkle tools"));
  assert.match(sign, /\n {10}name: nightly-\$\{\{ matrix\.platform \}\}\n/);
  // The checks on the finished DMG name the nightly identity and its own feed and key.
  for (const option of ["--release", "--identifier org.chemdraft.desktop.nightly", "--product-name 'ChemDraft Nightly'", "--feed-url \"$FEED\"", "--public-key \"$key\""]) {
    assert.ok(sign.includes(option), option);
  }
  const rehearse = code(jobs.get("macos-rehearse"));
  assert.match(rehearse, /\n {4}if: needs\.select\.outputs\.rehearsal == 'true' && /);
  assert.match(rehearse, /sign-macos-app\.mjs sign --rehearsal/);
  assert.match(rehearse, /\n {10}name: nightly-UNSIGNED-\$\{\{ matrix\.platform \}\}\n/);
  assert.doesNotMatch(rehearse, /secrets\.|environment:|notarytool|--identity|sparkle/);
});

// The script of a job's step, dedented, as the runner's bash receives it.
const scriptOf = (job, name) => {
  const step = jobs.get(job).split("\n      - ").find((text) => text.startsWith(`name: ${name}\n`));
  assert.ok(step, `${job} lacks the step "${name}"`);
  return step.split("\n        run: |\n")[1].split("\n").filter((line) => line === "" || line.startsWith("          ")).map((line) => line.slice(10)).join("\n");
};
const posix = { skip: process.platform === "win32" && "needs a POSIX shell" };
// Runs a step's script in `cwd` as the runner's default shell does, with a pnpm that records its arguments and environment.
function runStep(cwd, script, env) {
  writeFileSync(join(cwd, "pnpm"), `#!/usr/bin/env node
require("node:fs").writeFileSync("pnpm.json", JSON.stringify({ args: process.argv.slice(2), env: process.env }));\n`);
  chmodSync(join(cwd, "pnpm"), 0o755);
  return spawnSync("bash", ["-e", "-c", script], { cwd, encoding: "utf8", env: { ...process.env, PATH: `${cwd}${delimiter}${process.env.PATH}`, ...env } });
}
const pnpmCall = (cwd) => JSON.parse(readFileSync(join(cwd, "pnpm.json"), "utf8"));

test("the aarch64 web build runs on Linux without secrets, only when that app is built", () => {
  const web = code(jobs.get("macos-web"));
  assert.match(web, /^ {4}needs: select\n {4}if: contains\(needs\.select\.outputs\.build, 'macos-arm64'\)\n {4}runs-on: ubuntu-latest\n/);
  assert.match(web, /\n {4}permissions:\n {6}contents: read\n {4}steps:\n/);
  assert.doesNotMatch(web, /secrets\.|environment:|github\.token|: write\b/);
  assert.match(web, /ref: \$\{\{ needs\.select\.outputs\.commit \}\}\n {10}fetch-depth: 0\n/);
  assert.match(web, /overlay\.mjs --platform macos --arch arm64 --version "\$VERSION" --rehearsal "\$REHEARSAL"/);
  assert.match(web, /CHEMDRAFT_NIGHTLY: '1'\n {10}CHEMDRAFT_WORKTREE_LABEL: ''[^\n]*\n {10}NODE_OPTIONS: --max-old-space-size=6144/);
  // The feeds job downloads nightly-*.
  const artifact = /upload-artifact@[^\n]+\n {8}with:\n {10}name: ([^\n]+)\n/.exec(web)[1];
  assert.doesNotMatch(artifact, /^nightly-/);
  const build = code(jobs.get("macos-build"));
  assert.match(build, /^ {4}needs: \[select, macos-web\]\n {4}if: >-\n {6}!failure\(\) && !cancelled\(\) && contains\(needs\.select\.outputs\.build, 'macos'\)\n/);
  assert.match(build, new RegExp(`download-artifact@[^\\n]+\\n {8}if: matrix\\.arch == 'aarch64'\\n {8}with:\\n {10}name: ${artifact}\\n`));
  assert.match(build, /name: Unpack the web build and check its commit\n {8}if: matrix\.arch == 'aarch64'\n/);
});

test("the web build gets the overlay as TAURI_CONFIG and an empty worktree label", posix, (t) => {
  const root = temporaryFolder(t);
  const overlayText = JSON.stringify({ identifier: "org.chemdraft.desktop.nightly", version: VERSION }, null, 2);
  writeFileSync(join(root, "nightly.conf.json"), `${overlayText}\n`);
  const env = { RUNNER_TEMP: root, CHEMDRAFT_WORKTREE_LABEL: "", CHEMDRAFT_NIGHTLY: "1" };
  const result = runStep(root, scriptOf("macos-web", "Build the web app"), env);
  assert.equal(result.status, 0, result.stderr);
  const call = pnpmCall(root);
  assert.deepEqual(call.args, ["--filter", "@chemdraft/desktop", "build:web"]);
  assert.equal(call.env.TAURI_CONFIG, overlayText);
  assert.equal(call.env.CHEMDRAFT_WORKTREE_LABEL, "");
});

test("the web archive unpacks into an ignored dist and must be this commit's and this nightly's", posix, (t) => {
  const root = temporaryFolder(t);
  const repo = join(root, "repo");
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  mkdirSync(join(repo, "apps", "desktop", "dist", "assets"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), read(".gitignore"));
  git("init", "-q");
  git("add", ".gitignore");
  git("commit", "-q", "-m", "c");
  const short = git("rev-parse", "--short", "HEAD");
  const build = ({ stamp = `${VERSION} - 2027-01-02 22:00:00 ${short}`, index = true } = {}) => {
    const runner = temporaryFolder(t);
    const dist = join(repo, "apps", "desktop", "dist");
    spawnSync("rm", ["-rf", dist]);
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "assets", "index.js"), `const stamp="${stamp}";\n`);
    writeFileSync(join(dist, ".dotfile"), "x");
    if (index) writeFileSync(join(dist, "index.html"), "<html>");
    const archived = spawnSync("bash", ["-c", scriptOf("macos-web", "Check the source tree and archive the web build")], { cwd: repo, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: runner } });
    assert.equal(archived.status, 0, archived.stdout + archived.stderr);
    spawnSync("rm", ["-rf", dist]);
    const result = spawnSync("bash", ["-c", scriptOf("macos-build", "Unpack the web build and check its commit")], { cwd: repo, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: runner, VERSION } });
    return { ...result, dist };
  };
  const good = build();
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(readFileSync(join(good.dist, ".dotfile"), "utf8"), "x");
  // The wrapper refuses a dirty tree.
  assert.equal(git("status", "--porcelain", "--untracked-files=normal"), "");
  for (const [options, message] of [[{ index: false }, /no index\.html/], [{ stamp: `${VERSION} - 2027-01-02 22:00:00 0000000` }, /build stamp of this commit/],
    [{ stamp: `1.2.6 - 2027-01-02 22:00:00 ${short}` }, /nightly version/]]) {
    const result = build(options);
    assert.equal(result.status, 1);
    assert.match(result.stdout, message);
  }
});

test("only the aarch64 package build turns Tauri's web build off, and the wrapper still sees the nightly overlay", posix, (t) => {
  for (const arch of ["aarch64", "x86_64"]) {
    const root = temporaryFolder(t);
    writeFileSync(join(root, "nightly.conf.json"), JSON.stringify({ identifier: "org.chemdraft.desktop.nightly", bundle: { macOS: { infoPlist: join(root, "Info.plist") } } }));
    const result = runStep(root, scriptOf("macos-build", "Build the nightly app without signing"), { RUNNER_TEMP: root, ARCH: arch, TARGET: `${arch}-apple-darwin` });
    assert.equal(result.status, 0, result.stderr);
    // The arguments after `pnpm --filter @chemdraft/desktop`, as scripts/desktop-tauri.mjs gets them.
    const args = pnpmCall(root).args.slice(2);
    const expected = ["build", "--target", `${arch}-apple-darwin`, "--bundles", "app", "--ci", "--config", join(root, "nightly.conf.json")];
    assert.deepEqual(args, arch === "aarch64" ? [...expected, "--config", '{"build":{"beforeBuildCommand":""}}'] : expected);
    assert.equal(nightlyOverlay(args, root).infoPlist, join(root, "Info.plist"));
    assert.equal(isStableAppOnlyBuild(args, true), true);
  }
});

test("the jobs with a secret or write access install nothing and check out the workflow commit", () => {
  for (const name of ["select", "linux-smoke", "macos-sign", "macos-rehearse", "macos-open", "sign-updates", "feeds", "publish"]) {
    const body = code(jobs.get(name));
    assert.deepEqual([...body.matchAll(/^ {10}ref: (.+)$/gm)].map(([, ref]) => ref), ["${{ github.workflow_sha }}"], name);
  }
  for (const name of ["select", "macos-sign", "macos-rehearse", "macos-open", "sign-updates", "feeds", "publish"]) {
    assert.doesNotMatch(code(jobs.get(name)), /\b(?:pnpm|npm|npx|yarn|corepack|cargo|rustup|apt-get)\b|cache:/, name);
  }
  for (const [name, body] of jobs) assert.equal((body.match(/actions\/checkout@/g) ?? []).length, (body.match(/persist-credentials: false/g) ?? []).length, name);
});

test("only publish can write, and a rehearsal reaches neither signing nor publishing", () => {
  assert.match(workflow, /\npermissions:\n  contents: read\n/);
  assert.deepEqual([...jobs].filter(([, body]) => /: write\b/.test(code(body))).map(([name]) => name), ["publish"]);
  assert.equal(code(workflow).match(/: write\b/g).length, 1);
  for (const name of ["macos-sign", "sign-updates", "feeds", "publish"]) {
    const condition = /^ {4}if: >-\n((?: {6}.*\n)+)/m.exec(jobs.get(name))[1];
    for (const part of ["!failure() && !cancelled()", "github.ref == 'refs/heads/main'", "needs.select.outputs.rehearsal == 'false'"]) assert.ok(condition.includes(part), `${name}: ${part}`);
    // Every alternative is inside parentheses, so none can bypass the conditions above.
    let outer = condition;
    while (/\([^()]*\)/.test(outer)) outer = outer.replace(/\([^()]*\)/g, "");
    assert.doesNotMatch(outer, /\|\|/, name);
  }
  assert.match(jobs.get("publish"), /needs\.select\.outputs\.publish == 'true'/);
  // The release and tag get the workflow's commit, never the one built.
  assert.match(jobs.get("publish"), /\n {10}WORKFLOW_COMMIT: \$\{\{ github\.sha \}\}\n/);
  assert.match(jobs.get("publish"), /--workflow-commit "\$WORKFLOW_COMMIT"/);
  assert.doesNotMatch(code(jobs.get("publish")), /outputs\.commit/);
  // A build or smoke failure stops the feeds.
  assert.match(jobs.get("feeds"), /needs: \[select, windows, linux, linux-smoke, sign-updates, macos-sign, macos-open\]/);
  for (const line of code(workflow).split("\n").filter((candidate) => /name: .*'nightly-(?:windows|linux)'/.test(candidate))) assert.match(line, /rehearsal == 'true' && 'nightly-UNSIGNED-/);
});

test("actions are pinned by the commits the Windows release uses, and no script takes an expression", () => {
  const known = read(".github/workflows/windows-release.yml") + read(".github/workflows/linux-release.yml");
  const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(([, name]) => name);
  assert.ok(uses.length > 10);
  for (const name of uses) {
    if (name.startsWith("./")) continue;
    assert.match(name, /@[0-9a-f]{40}$/);
    assert.ok(known.includes(name), name);
  }
  for (const [, script] of workflow.matchAll(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/gm)) assert.doesNotMatch(script, /\$\{\{/);
  for (const [, script] of workflow.matchAll(/^ +(?:- )?run: (?!\|)(.+)$/gm)) assert.doesNotMatch(script, /\$\{\{/);
});

test("every output the jobs read is one select.mjs writes", () => {
  const declared = [...jobs.get("select").matchAll(/^ {6}(\w+): \$\{\{ steps\.select\.outputs\.(\w+) \}\}$/gm)];
  for (const [, name, output] of declared) assert.equal(name, output);
  const names = declared.map(([, name]) => name);
  for (const [, name] of workflow.matchAll(/needs\.select\.outputs\.(\w+)/g)) assert.ok(names.includes(name), name);
  for (const name of names) assert.match(read("tools/nightly/select.mjs"), new RegExp(`\\b${name}\\b`));
});

test("the overlay gets the parts of the chosen version, and a wrong one is refused", (t) => {
  const out = join(temporaryFolder(t), "nightly.json");
  const good = {
    identifier: "org.chemdraft.desktop.nightly", productName: "ChemDraft Nightly", mainBinaryName: "chemdraft-nightly", version: `${VERSION}.2`,
    bundle: { fileAssociations: [], windows: { nsis: { installerHooks: "./windows/nightly-installer-hooks.nsh" } } },
    plugins: { updater: { pubkey: nightlyKeys.public.tauri, endpoints: ["https://github.com/jgassens/ChemDraft/releases/download/nightly/nightly-latest.json"], requireSignedVersion: true } }
  };
  let args;
  const run = (_node, given) => {
    args = given.slice(1);
    writeFileSync(out, JSON.stringify(good));
    return { status: 0 };
  };
  const keys = nightlyKeys.public;
  overlay(["--platform", "windows", "--version", `${VERSION}.2`, "--out", out, "--rehearsal", "false"], { run, keys });
  // Without injected keys, the committed nightly key is required.
  assert.throws(() => overlay(["--platform", "windows", "--version", `${VERSION}.2`, "--out", out], { run }), /is not the one in .*nightly-update-keys\.json/);
  assert.deepEqual(args, ["--date", "20270102", "--sequence", "2", "--platform", "windows", "--arch", "x86_64", "--base-version", "1.2.7", "--tag-exists=false", "--out", out]);
  overlay(["--platform", "windows", "--version", `${VERSION}.2`, "--out", out, "--rehearsal", "true"], { run, keys });
  assert.equal(args.at(-1), "--allow-missing-keys");
  // The generator wrote the committed key and feed; the rehearsal's file has neither.
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).plugins.updater, { pubkey: "", endpoints: [], requireSignedVersion: true });
  const options = { platform: "windows", version: good.version, rehearsal: false, keys };
  for (const change of [{ identifier: "org.chemdraft.desktop" }, { version: VERSION }, { bundle: { ...good.bundle, fileAssociations: [{ ext: ["chemdraft"] }] } },
    { bundle: { fileAssociations: [] } }, { plugins: { updater: null } }, { plugins: { updater: { ...good.plugins.updater, requireSignedVersion: false } } }]) {
    assert.throws(() => checkOverlay({ ...good, ...change }, options), /nightly overlay/);
  }
  const stable = JSON.parse(read("apps/desktop/src-tauri/tauri.windows.conf.json")).plugins.updater.pubkey;
  for (const [pubkey, message] of [[undefined, /no updater public key/], ["", /no updater public key/], [stable, /stable updater public key/]]) {
    assert.throws(() => checkOverlay({ ...good, plugins: { updater: { ...good.plugins.updater, pubkey } } }, options), message);
  }
  const rehearsal = { ...options, rehearsal: true };
  checkOverlay({ ...good, plugins: { updater: { pubkey: "" } } }, rehearsal);
  for (const updater of [null, good.plugins.updater]) {
    assert.throws(() => checkOverlay({ ...good, plugins: { updater } }, rehearsal), /empty updater public key/);
  }
});

test("a Mac overlay's Info.plist has its architecture's nightly feed and key, or both empty in a rehearsal", (t) => {
  const committed = JSON.parse(read("apps/desktop/src-tauri/nightly-update-keys.json")).sparkle;
  const out = join(temporaryFolder(t), "nightly.json");
  const values = (plist) => ["SUFeedURL", "SUPublicEDKey"].map((name) => new RegExp(`<key>${name}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1]);
  for (const [arch, feed] of [["arm64", "nightly-appcast.xml"], ["x86_64", "nightly-appcast-intel.xml"]]) {
    for (const rehearsal of [false, true]) {
      // The real generator, with the committed keys.
      overlay(["--platform", "macos", "--arch", arch, "--version", VERSION, "--out", out, "--rehearsal", String(rehearsal)]);
      const written = JSON.parse(readFileSync(out, "utf8"));
      const path = written.bundle.macOS.infoPlist;
      const plist = readFileSync(path, "utf8");
      assert.deepEqual(values(plist), rehearsal ? ["", ""] : [`https://github.com/jgassens/ChemDraft/releases/download/nightly/${feed}`, committed]);
      const options = { platform: "macos", arch, version: VERSION, rehearsal };
      checkOverlay(written, options);
      assert.throws(() => checkOverlay(written, { ...options, rehearsal: !rehearsal }), /Info\.plist must have SUFeedURL/);
      const stable = read("apps/desktop/src-tauri/Info.plist");
      writeFileSync(path, stable);
      assert.throws(() => checkOverlay(written, options), /Info\.plist must have SUFeedURL/);
      // Absent is not enough: Tauri would merge the stable values in.
      writeFileSync(path, "<plist><dict>\n</dict></plist>\n");
      assert.throws(() => checkOverlay(written, options), /Info\.plist must have SUFeedURL/);
      if (rehearsal) continue;
      writeFileSync(path, plist.replace(committed, values(stable)[1]));
      assert.throws(() => checkOverlay(written, options), /must have SUPublicEDKey/);
    }
  }
  assert.throws(() => overlay(["--platform", "macos", "--arch", "aarch64", "--version", VERSION, "--out", out]), /arm64 or x86_64/);
});

test("a Linux overlay must remove every system file the stable .deb installs", () => {
  const paths = Object.keys(JSON.parse(read("apps/desktop/src-tauri/tauri.linux.conf.json")).bundle.linux.deb.files);
  assert.deepEqual(paths.map((path) => path.split("/").at(-1)), ["chemdraft.xml", "org.chemdraft.update.policy"]);
  const overlayWith = (files) => ({ identifier: "org.chemdraft.desktop.nightly", productName: "ChemDraft Nightly", mainBinaryName: "chemdraft-nightly",
    version: VERSION, bundle: { fileAssociations: [], linux: { deb: { files } } }, plugins: { updater: { pubkey: "" } } });
  const removed = Object.fromEntries(paths.map((path) => [path, null]));
  const options = { platform: "linux", version: VERSION, rehearsal: true };
  checkOverlay(overlayWith(removed), options);
  for (const path of paths) {
    const { [path]: _omitted, ...others } = removed;
    for (const files of [others, { ...others, [path]: "linux/file" }]) {
      assert.throws(() => checkOverlay(overlayWith(files), options), /to null/);
    }
  }
});

test("the signer is the version and bytes pnpm-lock.yaml records", async (t) => {
  const packages = signerPackages(read("pnpm-lock.yaml"));
  assert.deepEqual(packages.map(({ name }) => name), ["@tauri-apps/cli", "@tauri-apps/cli-linux-x64-gnu"]);
  for (const { integrity, url } of packages) {
    assert.match(integrity, /^sha512-.{86}==$/);
    assert.match(url, /^https:\/\/registry\.npmjs\.org\/@tauri-apps\/cli(-linux-x64-gnu)?\/-\/cli(-linux-x64-gnu)?-\d+\.\d+\.\d+\.tgz$/);
  }
  const integrity = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const lockfile = ["", "-linux-x64-gnu"].map((suffix) => `  '@tauri-apps/cli${suffix}@2.0.0':\n    resolution: {integrity: ${integrity("good")}}\n`).join("");
  const unpacked = [];
  const run = (command, args) => { unpacked.push(command); return { status: 0 }; };
  await fetchSigner({ out: temporaryFolder(t), lockfile, run, fetch: async () => new Response("good") });
  assert.deepEqual(unpacked, ["tar", "tar"]);
  await assert.rejects(fetchSigner({ out: temporaryFolder(t), lockfile, run, fetch: async () => new Response("bad") }), /has integrity/);
  assert.equal(unpacked.length, 2);
  assert.throws(() => signerPackages(lockfile.replace("gnu@2.0.0", "gnu@2.0.1")), /but/);
  assert.throws(() => signerPackages(""), /exactly one/);
});

test("signing covers exactly the packages that are not held, for their version", (t) => {
  const input = temporaryFolder(t);
  const files = nightlyFiles(VERSION);
  for (const [folder, name] of [["windows", files.exe], ["linux", files.deb], ["linux", files.appimage]]) {
    mkdirSync(join(input, `nightly-${folder}`), { recursive: true });
    writeFileSync(join(input, `nightly-${folder}`, name), name);
  }
  const run = (_node, args, { env }) => {
    assert.deepEqual(args.slice(1, 5), ["signer", "sign", "--app-version", VERSION]);
    assert.deepEqual([env.TAURI_SIGNING_PRIVATE_KEY, env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD], ["fake", ""]);
    writeFileSync(`${args[5]}.sig`, nightlyKeys.signTauri(readFileSync(args[5]), VERSION));
    return { status: 0 };
  };
  const sign = (out, options) => signPackages({ cli: "cli", input, out: join(input, out), version: VERSION, env: { TAURI_SIGNING_PRIVATE_KEY: "\nfake\n" }, run, ...options });
  sign("all");
  assert.deepEqual(readdirSync(join(input, "all")).sort(), [files.exe, files.deb, files.appimage].map((name) => `${name}.sig`).sort());
  sign("held", { hold: ["macos-arm64", "windows"] });
  assert.equal(existsSync(join(input, "held", `${files.exe}.sig`)), false);
  assert.throws(() => sign("none", { env: {} }), /NIGHTLY_TAURI_PRIVATE_KEY is missing/);
  assert.throws(() => sign("failed", { run: () => ({ status: 1 }) }), /Signing .* failed/);
});

test("the release page warns, names the source and says how to install and remove each build", () => {
  const manifest = { version: VERSION, branch: "main", commit: sha(1), held: [], platforms: Object.fromEntries(PLATFORMS.map((platform) => [platform, { version: VERSION }])) };
  const body = releaseBody({ manifest, repo: "jgassens/ChemDraft" });
  assert.ok(body.includes("\n\nThese builds are made automatically from the day's changes. They can be broken. Keep copies of your files, and use the regular ChemDraft for work that matters."));
  assert.ok(body.startsWith("**Help test this build.** Nobody has tried this exact build by hand yet. Automatic tests passed, but they don't catch everything. If you have a few minutes, draw something you'd normally draw. If something goes wrong, choose **Help > Report a Bug…** in the app. It opens an email with the version and system already filled in.\n\nThese builds are made automatically"));
  const withNotes = releaseBody({ manifest, repo: "jgassens/ChemDraft", notes: "Known problem." });
  assert.ok(withNotes.indexOf("**Source:**") < withNotes.indexOf("Known problem.") && withNotes.indexOf("Known problem.") < withNotes.indexOf("## Installing"));
  for (const text of [VERSION, "`main` branch", sha(1), "More info", "Run anyway", "installs beside ChemDraft", "only to other nightlies", "## Removing it", ...Object.values(nightlyFiles(VERSION))]) assert.ok(body.includes(text), text);
});

test("linux-smoke installs and removes the .deb beside stable's, after the .deb smoke steps", () => {
  const body = code(jobs.get("linux-smoke"));
  const step = /- name: Install and remove the \.deb beside stable\n([\s\S]*?)(?=\n {6}- |$)/.exec(body)[1];
  assert.ok(body.indexOf("Smoke test the installed .deb") < body.indexOf("Install and remove the .deb beside stable"));
  assert.match(step, /if: \$\{\{ !cancelled\(\) && steps\.prepare\.outcome == 'success' \}\}/);
  assert.match(step, /node tools\/nightly\/deb-coexist\.mjs .*nightly-assets\/\$DEB.* 2>&1 \| tee smoke-logs\/deb-coexist\.log/);
  assert.doesNotMatch(step, /secrets\./);
  assert.match(jobs.get("linux-smoke"), /runs-on: ubuntu-22\.04/);
  assert.doesNotMatch(jobs.get("linux-smoke"), /\n {4}permissions:/);
});

test("the .deb coexistence check names what differs", async () => {
  const { assetDigest, claimedTypes, defaultProblems, mimeTypes, sharedFiles, snapshotDifferences } = await import("./deb-coexist.mjs");
  const base = { verify: "", status: "ii 1.2.6", files: { "/usr/bin/chemdraft": "a", "/usr/lib/x": "b" }, defaults: { "text/x-a": "ChemDraft.desktop" } };
  assert.deepEqual(snapshotDifferences(base, structuredClone(base)), []);
  assert.deepEqual(snapshotDifferences(base, { ...base, status: "rc 1.2.6" }), ['package status changed from "ii 1.2.6" to "rc 1.2.6"']);
  assert.deepEqual(snapshotDifferences(base, { ...base, files: { "/usr/bin/chemdraft": "z", "/usr/new": "c" } }), [
    "stable file changed: /usr/bin/chemdraft", "stable file missing: /usr/lib/x", "stable file added: /usr/new",
  ]);
  assert.deepEqual(snapshotDifferences(base, { ...base, defaults: { "text/x-a": "" } }), ['default application for text/x-a changed from "ChemDraft.desktop" to ""']);
  assert.match(snapshotDifferences(base, { ...base, verify: "..5...... /usr/bin/chemdraft" })[0], /dpkg -V chem-draft changed/);
  assert.deepEqual(mimeTypes("MimeType=chemical/x-cdx;text/x-a;\n", '<mime-type type="text/x-a"/><mime-type type="text/x-b">'), ["chemical/x-cdx", "text/x-a", "text/x-b"]);
  assert.deepEqual(defaultProblems({ "text/x-a": "chem-draft.desktop" }, ["chem-draft.desktop"]), []);
  assert.deepEqual(defaultProblems({ "text/x-a": "" }, ["chem-draft.desktop"]), ['default application for text/x-a is "", not one of stable\'s chem-draft.desktop']);
  assert.deepEqual(claimedTypes(["text/x-a"], ["text/x-a", "text/x-n"]), ["the nightly names stable's type text/x-a"]);
  assert.deepEqual(claimedTypes(["text/x-a"], ["text/x-n"]), []);
  assert.deepEqual(sharedFiles({ "/a": "1" }, ["/a", "/b"]), ["/a"]);
  assert.equal(assetDigest({ name: "x", digest: `sha256:${"ab".repeat(32)}` }), "ab".repeat(32));
  assert.throws(() => assetDigest({ name: "x" }), /no sha256 digest/);
});

test("the publish job checks out the whole workflow commit, which holds the notes file", () => {
  assert.ok(existsSync(new URL("../../release-notes/nightly.md", import.meta.url)));
  const body = code(jobs.get("publish"));
  assert.match(body, /ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.doesNotMatch(body, /sparse-checkout/);
});
