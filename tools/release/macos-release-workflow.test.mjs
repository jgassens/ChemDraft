import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/macos-release.yml", import.meta.url), "utf8");

// The jobs, by name, each as the text of its block under `jobs:`, without full-line comments.
const jobs = (() => {
  const body = workflow.split("\njobs:\n")[1].split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
  const result = {};
  const names = [...body.matchAll(/^ {2}([\w-]+):\n/gm)];
  names.forEach((match, index) => { result[match[1]] = body.slice(match.index, names[index + 1]?.index); });
  return result;
})();
// The steps of a job, each as the text from its `- ` line to the next step.
const stepsOf = (job) => jobs[job].split("\n      - ").slice(1).map((step) => `- ${step}`);
const stepOf = (job, name) => {
  const step = stepsOf(job).find((text) => text.startsWith(`- name: ${name}\n`));
  assert.ok(step, `${job} lacks the step "${name}"`);
  return step;
};
const stepName = (step) => step.match(/^- name: ([^\n]+)/)?.[1] ?? step.match(/^- uses: ([^@\s]+)/)?.[1] ?? step.split("\n")[0];
// A step's `run: |` script, dedented, as the runner's bash receives it.
const scriptOf = (step) => {
  const lines = step.split("\n");
  const run = lines.findIndex((line) => /^ {8}run: \|$/.test(line));
  assert.ok(run >= 0, "step has no run block");
  return lines.slice(run + 1).filter((line) => line === "" || line.startsWith("          ")).map((line) => line.slice(10)).join("\n");
};
const SECRET_NAMES = ["APPLE_CERTIFICATE_P12", "APPLE_CERTIFICATE_PASSWORD", "APPLE_NOTARY_KEY_P8", "APPLE_NOTARY_KEY_ID", "APPLE_NOTARY_ISSUER_ID", "SPARKLE_PRIVATE_KEY"];

test("the workflow is dispatched by hand only, guarded against forks, and read-only by default", () => {
  const on = workflow.split("\non:\n")[1].split("\npermissions:")[0];
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]), ["workflow_dispatch"]);
  assert.doesNotMatch(workflow, /pull_request|push:|schedule:|workflow_run|workflow_call|repository_dispatch/);
  assert.match(workflow, /\npermissions:\n {2}contents: read\n\n/);
  assert.match(on, /\n {6}sign:\n {8}description: [^\n]+UNSIGNED rehearsal[^\n]*\n {8}required: false\n {8}type: boolean\n {8}default: true\n/);
  assert.deepEqual(Object.keys(jobs), ["release-ref", "web", "build", "sign", "rehearse", "open", "feed", "upload"]);
  for (const [name, text] of Object.entries(jobs)) {
    assert.match(text, /\n {4}if: (?:>-\n {6})?github\.repository == 'jgassens\/ChemDraft' && !github\.event\.repository\.fork/, `${name} lacks the repository guard`);
    const permissions = text.match(/\n {4}permissions:\n((?: {6}[^\n]+\n)+)/)?.[1];
    assert.equal(permissions, name === "upload" ? "      contents: write # Upload and validate draft assets here; every other job stays read-only.\n" : undefined, name);
  }
});

test("only the sign job names an environment or a signing secret", () => {
  for (const [name, text] of Object.entries(jobs)) {
    assert.equal(/\n {4}environment:/.test(text), name === "sign", `${name} environment`);
    assert.equal(/secrets\./.test(text), name === "sign", `${name} secrets`);
  }
  assert.match(jobs.sign, /\n {4}environment: release-signing\n/);
  assert.doesNotMatch(workflow, /secrets: inherit|secrets\.GITHUB_TOKEN/);
  // Outside the jobs, no secret either.
  assert.doesNotMatch(workflow.split("\njobs:\n")[0], /secrets\./);
  // The team is a variable, and no team ID or certificate name is written into the workflow.
  assert.match(jobs.sign, /APPLE_TEAM_ID: \$\{\{ vars\.APPLE_TEAM_ID \}\}/);
  assert.doesNotMatch(workflow, /Developer ID Application: |\([A-Z0-9]{10}\)|APPLE_TEAM_ID: ['"]?[A-Z0-9]{10}/);
});

test("each signing secret reaches only the steps that use it", () => {
  const expected = {
    APPLE_CERTIFICATE_P12: ["Require the signing secrets and team", "Create the temporary signing keychain"],
    APPLE_CERTIFICATE_PASSWORD: ["Require the signing secrets and team", "Create the temporary signing keychain"],
    APPLE_NOTARY_KEY_P8: ["Require the signing secrets and team", "Create the temporary signing keychain"],
    APPLE_NOTARY_KEY_ID: ["Require the signing secrets and team", "Sign the app, make the DMG, notarize and staple it"],
    APPLE_NOTARY_ISSUER_ID: ["Require the signing secrets and team", "Sign the app, make the DMG, notarize and staple it"],
    SPARKLE_PRIVATE_KEY: ["Require the signing secrets and team", "Sign the final DMG for Sparkle"]
  };
  for (const secret of SECRET_NAMES) {
    const users = stepsOf("sign").filter((step) => step.includes(`secrets.${secret} }}`)).map(stepName);
    assert.deepEqual(users, expected[secret], secret);
    for (const step of stepsOf("sign").filter((text) => text.includes(`secrets.${secret} }}`))) {
      assert.match(step, new RegExp(`\\n {10}${secret}: \\$\\{\\{ secrets\\.${secret} \\}\\}\\n`), `${secret} must be a step env entry`);
    }
  }
  // No secret is in the job's env, in a `with:`, or in an action step.
  assert.doesNotMatch(jobs.sign.split("\n    steps:\n")[0], /secrets\./);
  for (const step of stepsOf("sign").filter((text) => text.startsWith("- uses:"))) assert.doesNotMatch(step, /secrets\./);
  assert.equal([...workflow.matchAll(/secrets\.(\w+)/g)].every(([, name]) => SECRET_NAMES.includes(name)), true);
});

test("the sign job runs no package manager or compiler and only the four allowed actions", () => {
  const sign = jobs.sign;
  assert.doesNotMatch(sign, /\b(pnpm|npm|npx|yarn|corepack|cargo|rustup|brew|pip3?|tsx|bundle install|gem install)\b/);
  const actions = [...sign.matchAll(/uses: ([\w./-]+)@/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(actions)].sort(), ["actions/checkout", "actions/download-artifact", "actions/setup-node", "actions/upload-artifact"]);
  const setupNode = stepsOf("sign").find((step) => step.startsWith("- uses: actions/setup-node@"));
  assert.doesNotMatch(setupNode, /cache/);
  assert.match(setupNode, /token: ''/);
  // Every node script it runs imports only node: built-ins and sibling modules without dependencies.
  for (const script of new Set([...sign.matchAll(/node (tools\/release\/[\w-]+\.mjs)/g)].map((match) => match[1]))) {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
      for (const [, specifier] of source.matchAll(/^import [^;]*? from "([^"]+)";/gm)) {
        if (specifier.startsWith("node:")) continue;
        assert.match(specifier, /^\.\/[\w-]+\.mjs$/, `${file} imports ${specifier}`);
        visit(`tools/release/${specifier.slice(2)}`);
      }
    };
    visit(script);
  }
});

test("every action is pinned by a full commit SHA and no step continues past an error", () => {
  const uses = [...workflow.matchAll(/uses: ([^\s]+)/g)].map((match) => match[1]);
  assert.ok(uses.length > 10);
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, ref);
  assert.doesNotMatch(workflow, /continue-on-error/);
  // The same pins as windows-release.yml.
  const windows = readFileSync(new URL("../../.github/workflows/windows-release.yml", import.meta.url), "utf8");
  const pins = new Map([...windows.matchAll(/uses: ([\w./-]+)@([0-9a-f]{40})/g)].map(([, action, sha]) => [action, sha]));
  for (const [, action, sha] of workflow.matchAll(/uses: ([\w./-]+)@([0-9a-f]{40})/g)) {
    if (pins.has(action)) assert.equal(sha, pins.get(action), action);
  }
});

test("nothing creates, edits or publishes a release, pushes, or tags", () => {
  assert.doesNotMatch(workflow, /gh release (create|edit|delete)|--draft=false|--latest|gh api|git push|git commit|git tag|releases\/\d|PATCH/);
  assert.equal([...workflow.matchAll(/gh release upload/g)].length, 2);
  for (const [name, text] of Object.entries(jobs)) if (name !== "upload") assert.doesNotMatch(text, /gh release/, name);
});

test("the sign job checks, signs, cleans up and records in order, and never changes the DMG after the staple", () => {
  const names = stepsOf("sign").map(stepName);
  assert.deepEqual(names, [
    "Require the signing secrets and team",
    "actions/checkout",
    "Require the built commit to be the workflow commit or on main",
    "actions/setup-node",
    "actions/download-artifact",
    "Require Gatekeeper assessments",
    "Unpack the unsigned app and check its source",
    "Create the temporary signing keychain",
    "Sign the app, make the DMG, notarize and staple it",
    "Delete the signing keychain and key files",
    "Verify the release DMG and the app inside it",
    "Record the final DMG",
    "Fetch the pinned Sparkle tools",
    "Sign the final DMG for Sparkle",
    "actions/upload-artifact"
  ]);
  const cleanup = stepOf("sign", "Delete the signing keychain and key files");
  assert.match(cleanup, /\n {8}if: always\(\)\n/);
  assert.match(cleanup, /security delete-keychain "\$keychain"/);
  assert.match(cleanup, /rm -rf -- "\$dir"/);
  assert.doesNotMatch(cleanup, /secrets\./);
  const checkout = stepsOf("sign").find((step) => step.startsWith("- uses: actions/checkout@"));
  assert.match(checkout, /ref: \$\{\{ github\.sha \}\}\n {10}fetch-depth: 0\n {10}persist-credentials: false/);
  const verify = stepOf("sign", "Verify the release DMG and the app inside it");
  assert.match(verify, /verify-macos-app\.mjs --target "\$TARGET" --release \\\n\s+--dmg "\$RUNNER_TEMP\/release\/ChemDraft_\$\{VERSION\}_\$\{ARCH\}\.dmg" --commit "\$BUILD_COMMIT" --team-id "\$APPLE_TEAM_ID"/);
  assert.match(stepOf("sign", "Record the final DMG"), /record-build\.mjs --artifact "\$RUNNER_TEMP\/release\/ChemDraft_\$\{VERSION\}_\$\{ARCH\}\.dmg" \\\n\s+--target "\$TARGET" --commit "\$BUILD_COMMIT"/);
  assert.match(stepOf("sign", "Fetch the pinned Sparkle tools"), /run: bash scripts\/prepare-sparkle\.sh/);
  assert.match(stepOf("sign", "Sign the final DMG for Sparkle"), /sign-macos-app\.mjs sparkle --dmg [^\n]+\\\n\s+--sign-update apps\/desktop\/src-tauri\/sparkle-bin\/sign_update\n\s+echo 'signed=true' >> "\$GITHUB_OUTPUT"/);
  const sign = stepOf("sign", "Sign the app, make the DMG, notarize and staple it");
  assert.match(sign, /sign-macos-app\.mjs sign --app "\$APP" --target "\$TARGET" --version "\$VERSION" \\\n\s+--commit "\$BUILD_COMMIT" --out "\$RUNNER_TEMP\/release" --identity "\$IDENTITY" --keychain "\$KEYCHAIN" \\\n\s+--team-id "\$APPLE_TEAM_ID" --notary-key "\$NOTARY_KEY"/);
  assert.doesNotMatch(sign, /--rehearsal/);
  assert.match(jobs.sign, /\n {4}runs-on: macos-15\n/);
});

test("the keychain is temporary, masked, and holds exactly one identity of APPLE_TEAM_ID", () => {
  const script = scriptOf(stepOf("sign", "Create the temporary signing keychain"));
  assert.match(script, /^umask 077$/m);
  assert.match(script, /dir="\$RUNNER_TEMP\/signing"/);
  assert.match(script, /password=\$\(openssl rand -hex 32\)\necho "::add-mask::\$password"/);
  assert.match(script, /mode: 0o600 \}\);\n\s+fs\.writeFileSync\(process\.argv\[2\], e\.APPLE_NOTARY_KEY_P8, \{ mode: 0o600 \}\);/);
  assert.match(script, /security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "\$password" "\$keychain"/);
  assert.match(script, /security list-keychains -d user -s "\$keychain"/);
  assert.match(script, /identity=\$\(node tools\/release\/sign-macos-app\.mjs identity --keychain "\$keychain" --team-id "\$APPLE_TEAM_ID"\)/);
  // The secret files are written from the environment, never from a command-line value.
  assert.doesNotMatch(script, /echo "\$APPLE_|printf '%s' "\$APPLE_CERTIFICATE_P12"|set -x/);
  assert.doesNotMatch(workflow, /set -x|login\.keychain|default-keychain/);
});

test("a missing secret or team fails first, naming each one", { skip: process.platform === "win32" && "needs bash" }, () => {
  const script = scriptOf(stepOf("sign", "Require the signing secrets and team"));
  const full = Object.fromEntries([...SECRET_NAMES.map((name) => [name, "value"]), ["APPLE_TEAM_ID", "ABCDE12345"]]);
  const run = (env) => spawnSync("bash", ["-c", script], { encoding: "utf8", env: { PATH: process.env.PATH, ...full, ...env } });
  let result = run({});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  result = run({ APPLE_NOTARY_KEY_P8: "", SPARKLE_PRIVATE_KEY: " \n", APPLE_TEAM_ID: "" });
  assert.notEqual(result.status, 0);
  assert.ok(result.stdout.includes("::error::The release-signing environment lacks: secret APPLE_NOTARY_KEY_P8, secret SPARKLE_PRIVATE_KEY, variable APPLE_TEAM_ID."), result.stdout);
  result = run({ APPLE_TEAM_ID: "abc" });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /APPLE_TEAM_ID must be a 10-character Apple team ID/);
});

test("signing needs Gatekeeper assessments on, and tries to enable them once", { skip: process.platform === "win32" && "needs bash" }, (t) => {
  const script = scriptOf(stepOf("sign", "Require Gatekeeper assessments"));
  const root = mkdtempSync(join(tmpdir(), "chemdraft-spctl-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const tool = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  // spctl reports the state in $root/state; `sudo spctl --global-enable` turns it on when ENABLE=1.
  tool("spctl", `if [ "$1" = --status ]; then cat "${root}/state"; fi`);
  tool("sudo", `echo "$*" >> "${root}/sudo"; if [ "$ENABLE" = 1 ] && [ "$2" = --global-enable ]; then echo 'assessments enabled' > "${root}/state"; exit 0; fi; exit 1`);
  const run = (state, enable) => {
    writeFileSync(join(root, "state"), `${state}\n`);
    rmSync(join(root, "sudo"), { force: true });
    const result = spawnSync("/bin/bash", ["-c", script], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, ENABLE: enable } });
    return { ...result, sudo: existsSync(join(root, "sudo")) ? readFileSync(join(root, "sudo"), "utf8") : "" };
  };
  let result = run("assessments enabled", "0");
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.sudo, "");
  result = run("assessments disabled", "1");
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.sudo, "spctl --global-enable\n");
  result = run("assessments disabled", "0");
  assert.notEqual(result.status, 0);
  assert.equal(result.sudo, "spctl --global-enable\nspctl --master-enable\n");
  assert.match(result.stdout, /::error::Gatekeeper assessments are not enabled on this runner \('assessments disabled'\)/);
});

test("the signed commit is the reported build, and the workflow commit or on main", { skip: process.platform === "win32" && "needs bash" }, (t) => {
  const script = scriptOf(stepOf("sign", "Require the built commit to be the workflow commit or on main"));
  const root = mkdtempSync(join(tmpdir(), "chemdraft-sign-commit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "on main");
  const onMain = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", onMain);
  git("checkout", "-q", "-b", "side");
  git("commit", "-q", "--allow-empty", "-m", "side");
  const side = git("rev-parse", "HEAD");
  const run = (head, env) => {
    git("checkout", "-q", "--detach", head);
    return spawnSync("bash", ["-c", script], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  };
  // The tools may be a later commit than the build; the build must be the workflow commit or on main.
  assert.equal(run(side, { BUILD_COMMIT: onMain, WORKFLOW_SHA: side }).status, 0);
  assert.equal(run(side, { BUILD_COMMIT: side, WORKFLOW_SHA: side }).status, 0);
  for (const [head, env, message] of [
    [onMain, { BUILD_COMMIT: side, WORKFLOW_SHA: onMain }, /neither the workflow commit .* nor an ancestor of origin\/main/],
    [onMain, { BUILD_COMMIT: "0".repeat(40), WORKFLOW_SHA: onMain }, /neither the workflow commit/],
    [onMain, { BUILD_COMMIT: "", WORKFLOW_SHA: onMain }, /reported no full commit/],
    [onMain, { BUILD_COMMIT: onMain, WORKFLOW_SHA: side }, /is not the workflow commit/]
  ]) {
    const result = run(head, env);
    assert.notEqual(result.status, 0, String(message));
    assert.match(result.stdout, message);
  }
});

test("the signing tools are the workflow commit's in both signing jobs, and the app is only unpacked after the check", () => {
  for (const job of ["sign", "rehearse"]) {
    const checkout = stepsOf(job).find((step) => step.startsWith("- uses: actions/checkout@"));
    assert.match(checkout, /\n {10}ref: \$\{\{ github\.sha \}\}\n/, job);
    const unpack = stepOf(job, "Unpack the unsigned app and check its source");
    assert.match(unpack, /node tools\/release\/sign-macos-app\.mjs unpack --archive "\$dir\/ChemDraft\.app\.zip" --out "\$dir\/unpacked"/);
    assert.match(unpack, /JSON\.parse\(require\("node:fs"\)\.readFileSync/);
    assert.doesNotMatch(jobs[job], /ditto -x|unzip|require\(process\.argv|"\$APP\/|\$APP\/Contents/);
  }
});

test("Apple's Developer ID G2 intermediate is pinned by SHA-256 and imported before the identity lookup", () => {
  const step = stepOf("sign", "Create the temporary signing keychain");
  assert.match(step, /DEVELOPER_ID_G2_URL: https:\/\/www\.apple\.com\/certificateauthority\/DeveloperIDG2CA\.cer\n/);
  assert.match(step, /DEVELOPER_ID_G2_SHA256: f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a\n/);
  const script = scriptOf(step);
  const at = (text) => {
    const index = script.indexOf(text);
    assert.ok(index >= 0, text);
    return index;
  };
  const order = [
    '--output "$dir/developer-id-g2.cer" "$DEVELOPER_ID_G2_URL"',
    'echo "$DEVELOPER_ID_G2_SHA256  $dir/developer-id-g2.cer" | shasum -a 256 -c -',
    'security import "$dir/developer-id-g2.cer" -k "$keychain"',
    "sign-macos-app.mjs identity"
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("the build job has no secrets, defers signing, and archives the app with ditto", () => {
  const build = jobs.build;
  assert.match(build, /target: aarch64-apple-darwin\n\s+arch: aarch64\n\s+runner: macos-15\n/);
  assert.match(build, /target: x86_64-apple-darwin\n\s+arch: x86_64\n\s+runner: macos-15-intel\n/);
  assert.match(build, /java-version: '21'[^\n]*\n\s+architecture: \$\{\{ matrix\.jdk \}\}/);
  assert.match(build, /node scripts\/build-opsin-runtime\.mjs --arch "\$OPSIN_ARCH"/);
  const bundle = stepOf("build", "Build the stable app without signing");
  assert.match(bundle, /CHEMDRAFT_STABLE_BUILD: '1'\n\s+CHEMDRAFT_DEFER_MACOS_SIGNING: '1'\n\s+NODE_OPTIONS: --max-old-space-size=\$\{\{ matrix\.heap \}\}/);
  assert.match(bundle, /pnpm --filter @chemdraft\/desktop build --target "\$TARGET" --bundles app --ci \$\{web\[@\]\+"\$\{web\[@\]\}"\}/);
  assert.doesNotMatch(build, /APPLE_SIGNING_IDENTITY|CHEMDRAFT_ALLOW_UNSIGNED_STABLE|--release/);
  assert.match(stepOf("build", "Inspect the app's architecture, minimum OS, runtime, feed and source commit"), /verify-macos-app\.mjs \\\n[^\n]+ChemDraft\.app" \\\n\s+--target "\$TARGET" --commit "\$COMMIT"/);
  assert.match(stepOf("build", "Archive the app with its symlinks and file modes"), /ditto -c -k --keepParent /);
  assert.match(build, /pnpm install --frozen-lockfile/);
  assert.match(build, /name: macos-app-\$\{\{ matrix\.arch \}\}/);
  const checkout = stepsOf("build").find((step) => step.startsWith("- uses: actions/checkout@"));
  assert.match(checkout, /ref: \$\{\{ inputs\.ref \}\}\n {10}fetch-depth: 0\n {10}persist-credentials: false/);
  for (const job of ["sign", "rehearse", "feed", "upload"]) {
    for (const step of stepsOf(job).filter((text) => text.startsWith("- uses: actions/checkout@"))) assert.match(step, /persist-credentials: false/, job);
  }
});

test("the rehearsal has no environment or secret, signs with the same script ad hoc, and cannot pass a release gate", () => {
  const rehearse = jobs.rehearse;
  assert.match(rehearse, /\n {4}if: [^\n]+ && !inputs\.sign\n/);
  assert.match(jobs.sign, /\n {4}if: [^\n]+ && inputs\.sign\n/);
  assert.doesNotMatch(rehearse, /environment:|secrets\.|vars\.|--release|--identity|--keychain|notary/);
  const sign = stepOf("rehearse", "Sign ad hoc and make the UNSIGNED rehearsal DMG");
  assert.match(sign, /node tools\/release\/sign-macos-app\.mjs sign --rehearsal --app "\$APP" --target "\$TARGET" --version "\$VERSION" \\\n\s+--commit "\$BUILD_COMMIT" --out "\$RUNNER_TEMP\/rehearsal"/);
  const inspect = stepOf("rehearse", "Inspect the app inside the rehearsal DMG");
  assert.match(inspect, /_UNSIGNED\.dmg"/);
  assert.match(inspect, /node tools\/release\/verify-macos-app\.mjs "\$mount\/ChemDraft\.app" --target "\$TARGET" --commit "\$BUILD_COMMIT"/);
  assert.match(rehearse, /name: macos-UNSIGNED-\$\{\{ matrix\.arch \}\}/);
  // The two unpack steps are the same script.
  assert.equal(stepOf("rehearse", "Unpack the unsigned app and check its source"), stepOf("sign", "Unpack the unsigned app and check its source"));
  // No feed and no upload follow a rehearsal.
  assert.match(jobs.feed, /\n {4}needs: \[build, sign, open\]\n {4}if: >-\n[^\n]+&& inputs\.sign &&\n/);
  assert.match(jobs.upload, /\n {4}needs: \[build, sign, open, feed\]\n/);
});

test("both apps must open and stay open, and a signed run writes no feed and uploads nothing before that", () => {
  const open = jobs.open;
  assert.match(open, /\n {4}needs: \[build, sign, rehearse\]\n/);
  assert.match(open, /!failure\(\) && !cancelled\(\) &&\n {6}\(needs\.sign\.result == 'success' \|\| needs\.rehearse\.result == 'success'\)\n/);
  assert.match(open, /- arch: aarch64\n\s+runner: macos-15\n\s+- arch: x86_64\n\s+runner: macos-15-intel\n/);
  assert.doesNotMatch(open, /secrets\.|vars\.|environment:|: write\b|github\.token/);
  assert.match(stepsOf("open")[0], /actions\/checkout@[^\n]+\n {8}with:\n {10}ref: \$\{\{ github\.sha \}\}\n {10}persist-credentials: false/);
  assert.match(open, /name: \$\{\{ inputs\.sign && 'macos-signed-' \|\| 'macos-UNSIGNED-' \}\}\$\{\{ matrix\.arch \}\}\n/);
  assert.match(stepOf("open", "Require Gatekeeper assessments"), /\n {8}if: inputs\.sign\n[\s\S]+'assessments enabled'/);
  const check = stepOf("open", "Check that the app opens and stays open");
  assert.match(check, /open-check\.mjs --dmg "\$dmg\.dmg" --signed\n/);
  assert.match(check, /open-check\.mjs --dmg "\$\{dmg\}_UNSIGNED\.dmg"\n/);
  // A status function replaces the default success(), so each job names the results it needs.
  assert.match(jobs.feed, /!failure\(\) && !cancelled\(\) && needs\.open\.result == 'success'\n/);
  assert.match(jobs.upload, /!failure\(\) && !cancelled\(\) && needs\.open\.result == 'success' && needs\.feed\.result == 'success'\n/);
});

test("sign: false with a release upload fails before anything is built", { skip: process.platform === "win32" && "needs bash" }, () => {
  const script = scriptOf(stepOf("release-ref", "Require the release tag for a release upload"));
  const run = (env) => spawnSync("bash", ["-c", script], { encoding: "utf8", env: { PATH: process.env.PATH, RELEASE_TAG: "v1.2.7", WORKFLOW_REF: "refs/tags/v1.2.7", BUILD_REF: "v1.2.7", SIGN: "true", ...env } });
  let result = run({ SIGN: "false" });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /::error::An UNSIGNED rehearsal \(sign: false\) cannot upload to a release/);
  result = run({ SIGN: "false", RELEASE_TAG: "" });
  assert.equal(result.status, 0);
  for (const [env, message] of [[{ WORKFLOW_REF: "refs/heads/main" }, /must be dispatched from its release tag/], [{ BUILD_REF: "main" }, /must build its release tag/], [{ RELEASE_TAG: "1.2.7" }, /must be a release tag/]]) {
    result = run(env);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, message);
  }
  assert.match(jobs.web, /\n {4}needs: release-ref\n/);
  assert.match(jobs.build, /\n {4}needs: \[release-ref, web\]\n/);
});

test("the aarch64 web build is a stable one made on Linux, and only that architecture's build takes it", () => {
  const web = jobs.web;
  assert.match(web, /\n {4}runs-on: ubuntu-latest\n/);
  assert.doesNotMatch(web, /secrets\.|vars\.|environment:|github\.token|: write\b|TAURI_CONFIG|CHEMDRAFT_NIGHTLY/);
  assert.match(web, /ref: \$\{\{ inputs\.ref \}\}\n {10}fetch-depth: 0\n {10}persist-credentials: false/);
  assert.match(stepOf("web", "Build the web app"), /CHEMDRAFT_STABLE_BUILD: '1'\n {10}CHEMDRAFT_WORKTREE_LABEL: ''[^\n]*\n {10}NODE_OPTIONS: --max-old-space-size=6144[^\n]*\n {8}run: pnpm --filter @chemdraft\/desktop build:web\n/);
  assert.match(web, /name: macos-web-dist\n {10}path: \$\{\{ runner\.temp \}\}\/macos-web\/dist\.tar\n/);
  assert.match(jobs.build, /download-artifact@[^\n]+\n {8}if: matrix\.arch == 'aarch64'\n {8}with:\n {10}name: macos-web-dist\n/);
  const unpack = stepOf("build", "Unpack the web build and check its commit");
  assert.match(unpack, /\n {8}if: matrix\.arch == 'aarch64'\n/);
  assert.match(unpack, /dist\/index\.html/);
  assert.match(unpack, /\$short" apps\/desktop\/dist\/assets\/\*\.js/);
  assert.match(stepOf("build", "Build the stable app without signing"), /if \[ "\$ARCH" = aarch64 \]; then web=\(--config '\{"build":\{"beforeBuildCommand":""\}\}'\); fi\n/);
});

test("the feed job has no secrets and writes both appcasts against main's current feeds", () => {
  const feed = jobs.feed;
  assert.match(feed, /\n {4}runs-on: ubuntu-latest\n/);
  const write = stepOf("feed", "Write both appcasts and stage the release files");
  assert.match(write, /git show refs\/remotes\/origin\/main:appcast\.xml > "\$feeds\/appcast\.xml"/);
  assert.match(write, /git show refs\/remotes\/origin\/main:appcast-intel\.xml > "\$feeds\/appcast-intel\.xml"/);
  assert.match(write, /node tools\/release\/macos-release-appcast\.mjs --assets "\$RUNNER_TEMP\/signed" --version "\$VERSION" --feeds "\$feeds" --out "\$out"/);
  assert.match(write, /sha256sum -- \*\.dmg \*\.build\.json appcast\.xml appcast-intel\.xml \| tee SHA256SUMS-macos\.txt/);
  assert.doesNotMatch(write, /sparkle\.json"? "\$out/);
  assert.match(feed, /pattern: macos-signed-\*\n\s+merge-multiple: true/);
  assert.match(feed, /name: macos-release\n/);
});

// Runs the upload step with stand-ins for gh and git that record every call.
function runUpload(t, { files = artifact, signed = signedArtifact, env = {}, setup = () => {} }) {
  const script = scriptOf(stepOf("upload", "Upload only to an existing draft release"));
  const root = mkdtempSync(join(tmpdir(), "chemdraft-macos-upload-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const [folder, names] of [["release-assets", files], ["signed-assets", signed]]) {
    mkdirSync(join(root, folder));
    for (const name of names) writeFileSync(join(root, folder, name), name);
  }
  // The feed job's checksum file: its DMGs and records, in glob order, then the appcasts.
  if (files.includes("SHA256SUMS-macos.txt")) {
    const listed = spawnSync("sha256sum", ["--", arm, intel, `${arm}.build.json`, `${intel}.build.json`, "appcast.xml", "appcast-intel.xml"],
      { cwd: join(root, "signed-assets"), encoding: "utf8", env: { PATH: process.env.PATH } });
    // The appcasts are not in the sign job's artifact: their contents here are their names.
    const appcasts = ["appcast.xml", "appcast-intel.xml"].map((name) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`);
    writeFileSync(join(root, "release-assets", "SHA256SUMS-macos.txt"), listed.stdout + appcasts.join(""));
  }
  setup(join(root, "release-assets"), join(root, "signed-assets"));
  const calls = join(root, "calls");
  writeFileSync(calls, "");
  const recorder = (answer) => `#!/bin/bash\n{ printf '%s' "$(basename "$0")"; printf '\\t%s' "$@"; printf '\\n'; } >> "${calls}"\n${answer}\n`;
  for (const [name, answer] of [
    ["gh", 'if [ "$1 $2" = "release view" ]; then echo "${DRAFT_TAG-$RELEASE_TAG}"; fi'],
    ["git", 'if [ "$1" = rev-parse ]; then echo "${TAG_COMMIT:-$BUILD_COMMIT}"; fi']
  ]) {
    writeFileSync(join(bin, name), recorder(answer));
    chmodSync(join(bin, name), 0o755);
  }
  const quote = (path) => `'${path.replaceAll("'", "'\\''")}'`;
  const prelude = `gh() { ${quote(join(bin, "gh"))} "$@"; }\ngit() { ${quote(join(bin, "git"))} "$@"; }\n`;
  const result = spawnSync("/bin/bash", ["-c", prelude + script], {
    cwd: root, encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: root, RELEASE_TAG: "v1.2.7", VERSION: "1.2.7", BUILD_COMMIT: "a".repeat(40), ...env }
  });
  const recorded = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((line) => line.split("\t"));
  return { ...result, calls: recorded, uploads: recorded.filter(([command, a, b]) => command === "gh" && a === "release" && b === "upload") };
}

const arm = "ChemDraft_1.2.7_aarch64.dmg";
const intel = "ChemDraft_1.2.7_x86_64.dmg";
const uploaded = [arm, intel, `${arm}.build.json`, `${intel}.build.json`];
const signedArtifact = [...uploaded, `${arm}.sparkle.json`, `${intel}.sparkle.json`];
const artifact = [...uploaded, "appcast.xml", "appcast-intel.xml", "SHA256SUMS-macos.txt"];
const hasSha256sum = spawnSync("sha256sum", ["--version"]).status === 0;

const needsShaSum = { skip: (process.platform === "win32" || !hasSha256sum) && "needs bash and sha256sum" };

test("the upload sends the sign job's two DMGs and their records only, after checking both artifacts", needsShaSum, (t) => {
  // With the feed job's copies present and identical, and with none of them.
  for (const files of [artifact, ["appcast.xml", "appcast-intel.xml", "SHA256SUMS-macos.txt"]]) {
    const result = runUpload(t, { files });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.uploads.length, 1);
    assert.deepEqual(result.uploads[0].slice(1), ["release", "upload", "v1.2.7", ...uploaded.map((name) => `signed-assets/${name}`)]);
    assert.deepEqual(result.calls.map(([command, first, second]) => `${command} ${first} ${second}`.replace(/^git .*/, "git")),
      ["git", "git", "gh release view", "gh release upload"]);
  }
  const download = stepsOf("upload").filter((step) => step.startsWith("- uses: actions/download-artifact@"));
  assert.equal(download.length, 2);
  assert.match(download[0], /pattern: macos-signed-\*\n\s+merge-multiple: true\n\s+path: signed-assets$/m);
  assert.match(download[1], /name: macos-release\n\s+path: release-assets$/m);
});

test("a missing, extra, odd or different file, a wrong tag or a published release stops the upload", needsShaSum, (t) => {
  for (const [label, options, message, reachesGh] of [
    ["no signed Intel DMG", { signed: signedArtifact.filter((name) => name !== intel) }, `::error::signed-assets lacks files: ${intel}`],
    ["no appcast", { files: artifact.filter((name) => name !== "appcast-intel.xml") }, "::error::release-assets lacks files: appcast-intel.xml"],
    ["an UNSIGNED DMG", { signed: [...signedArtifact, "ChemDraft_1.2.7_aarch64_UNSIGNED.dmg"] }, "::error::signed-assets holds unexpected files: ChemDraft_1.2.7_aarch64_UNSIGNED.dmg"],
    ["a sidecar in the feed artifact", { files: [...artifact, `${arm}.sparkle.json`] }, `::error::release-assets holds unexpected files: ${arm}.sparkle.json`],
    ["a symlink", { files: artifact.filter((name) => name !== "appcast.xml"), setup: (feed) => symlinkSync(join(feed, arm), join(feed, "appcast.xml")) }, "::error::release-assets/appcast.xml is not a regular file."],
    ["a different feed copy", { setup: (feed) => writeFileSync(join(feed, arm), "changed") }, `::error::release-assets/${arm} differs from the sign job's file.`],
    ["a different signed file", { files: artifact.filter((name) => name !== arm), setup: (_feed, signed) => writeFileSync(join(signed, arm), "changed") }, "::error::release-assets/SHA256SUMS-macos.txt does not match"],
    ["a different appcast", { setup: (feed) => writeFileSync(join(feed, "appcast.xml"), "changed") }, "::error::release-assets/SHA256SUMS-macos.txt does not match"],
    ["another tag", { env: { RELEASE_TAG: "v1.2.6" } }, "::error::Release tag must match the app version."],
    ["a published release", { env: { DRAFT_TAG: "" } }, "::error::Refusing to upload outside the requested draft.", true],
    ["a tag on another commit", { env: { TAG_COMMIT: "b".repeat(40) } }, "::error::Destination release tag does not match the built commit.", true]
  ]) {
    const result = runUpload(t, options);
    assert.notEqual(result.status, 0, label);
    assert.ok(result.stdout.includes(message), `${label}: ${result.stdout}${result.stderr}`);
    assert.deepEqual(result.uploads, [], label);
    if (!reachesGh) assert.deepEqual(result.calls, [], `${label}: nothing may reach gh or git`);
  }
});

test("the upload refuses an unsigned build and then checks every attached build like the other platforms", () => {
  const upload = jobs.upload;
  assert.match(upload, /group: draft-release-upload-\$\{\{ inputs\.upload_to_release \}\}\n\s+cancel-in-progress: false\n\s+queue: max/);
  const refuse = stepOf("upload", "Refuse an unsigned build");
  assert.match(refuse, /SIGN: \$\{\{ inputs\.sign \}\}\n\s+SIGNED: \$\{\{ needs\.sign\.outputs\.signed \}\}/);
  assert.match(refuse, /\[ "\$SIGN" = true \] && \[ "\$SIGNED" = true \]/);
  assert.ok(upload.indexOf("- name: Refuse an unsigned build") < upload.indexOf("uses: actions/download-artifact@"));
  const linux = readFileSync(new URL("../../.github/workflows/linux-release.yml", import.meta.url), "utf8");
  const check = (text) => text.slice(text.indexOf("      - name: Check attached builds and refresh combined checksums"));
  // As the Linux step, plus a second look at the draft right before its upload.
  const recheck = / +# The draft may have been published[^\n]*\n| +draft_tag=\$\(gh release view[^\n]*\n +\[ "\$draft_tag" = "\$RELEASE_TAG" \][^\n]*\n/g;
  assert.equal(check(upload).replace(recheck, ""), check(linux).replace(/\s*$/, "\n"));
  assert.doesNotMatch(upload, /allow_unsigned|appcast\.xml"? --clobber/);
});

test("a release published after the first upload gets no checksums", { skip: process.platform === "win32" && "needs bash" }, (t) => {
  const script = scriptOf(stepOf("upload", "Check attached builds and refresh combined checksums"));
  const root = mkdtempSync(join(tmpdir(), "chemdraft-macos-sums-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [draftTag, status, uploads] of [["v1.2.7", 0, 1], ["", 1, 0]]) {
    const prelude = `node() { :; }\ngh() { if [ "$2" = view ]; then echo "$DRAFT_TAG"; else echo "$2" >> calls; fi; }\n`;
    rmSync(join(root, "calls"), { force: true });
    const result = spawnSync("bash", ["-c", prelude + script], { cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, RELEASE_TAG: "v1.2.7", BUILD_COMMIT: "a".repeat(40), DRAFT_TAG: draftTag, RUNNER_TEMP: root } });
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.equal(existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8") : "", "upload\n".repeat(uploads));
  }
});
