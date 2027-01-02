import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const workflow = read(".github/workflows/signing-check.yml");

// The steps of the one job: each is the text from its `- name:` line to the next step.
const steps = workflow
  .split(/^(?=      - name: )/m)
  .slice(1)
  .map((text) => ({
    text,
    name: text.match(/^      - name: (.+)$/m)[1],
    id: text.match(/^ {8}id: (\S+)$/m)?.[1],
    env: envOf(text),
    script: scriptOf(text),
  }));

// `KEY: value` lines of a step's `env:` block.
function envOf(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^ {8}env:$/.test(line));
  if (start < 0) return {};
  const env = {};
  for (const line of lines.slice(start + 1)) {
    const match = line.match(/^ {10}([A-Z_0-9]+): (.*)$/);
    if (!match) break;
    env[match[1]] = match[2];
  }
  return env;
}

// A step's `run: |` script, dedented, as the runner's bash receives it.
function scriptOf(text) {
  const lines = text.split("\n");
  const run = lines.findIndex((line) => /^ {8}run: \|$/.test(line));
  if (run < 0) return "";
  return lines
    .slice(run + 1)
    .filter((line) => line === "" || line.startsWith("          "))
    .map((line) => line.slice(10))
    .join("\n");
}

const step = (name) => {
  const found = steps.find((candidate) => candidate.name === name);
  assert.ok(found, `signing-check.yml lacks the step "${name}"`);
  return found;
};

test("the workflow is dispatch-only, with one environment choice defaulting to nightly-signing", () => {
  const on = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:\n"));
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):$/gm)].map((match) => match[1]), ["workflow_dispatch"]);
  assert.deepEqual([...on.matchAll(/^ {6}(\w+):$/gm)].map((match) => match[1]), ["environment"]);
  assert.match(on, /type: choice/);
  assert.match(on, /options:\n {10}- nightly-signing\n {10}- release-signing\n/);
  assert.match(on, /default: nightly-signing/);
});

test("the job is guarded to the repository, runs on macos-15 for 90 minutes, and uses the chosen environment", () => {
  assert.match(workflow, /^ {4}if: github\.repository == 'jgassens\/ChemDraft' && !github\.event\.repository\.fork$/m);
  assert.match(workflow, /^ {4}runs-on: macos-15$/m);
  assert.match(workflow, /^ {4}timeout-minutes: 90$/m);
  assert.match(workflow, /^ {4}environment: \$\{\{ inputs\.environment \}\}$/m);
  assert.deepEqual([...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1]), ["check"]);
});

test("the run fails unless it started from refs/heads/main, before any secret is used", () => {
  assert.equal(steps[0].name, "Require the main branch");
  assert.equal(steps[0].env.REF, "${{ github.ref }}");
  assert.match(steps[0].script, /\[ "\$REF" != "refs\/heads\/main" \]/);
  assert.match(steps[0].script, /exit 1/);
  assert.doesNotMatch(steps[0].text, /secrets\./);
});

test("permissions are contents: read only, and concurrency never cancels", () => {
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal(workflow.match(/^\s*permissions:/gm).length, 1);
  assert.doesNotMatch(workflow, /: write\b/);
  assert.match(workflow, /^concurrency:\n {2}group: signing-check-\$\{\{ inputs\.environment \}\}\n {2}cancel-in-progress: false$/m);
});

test("secrets appear only as step env values, and each secret value goes to one step", () => {
  for (const { name, text, script } of steps) {
    assert.doesNotMatch(script, /secrets\.|vars\./, `${name} reads a secret inside its script`);
    const lines = text.split("\n");
    for (const line of lines.filter((candidate) => /secrets\.|vars\./.test(candidate))) {
      assert.match(line, /^ {10}[A-Z_0-9]+: \$\{\{ (secrets|vars)\.[A-Z_0-9]+( != '')? \}\}$/, `${name}: ${line.trim()}`);
    }
  }
  const outside = workflow.slice(0, workflow.indexOf("    steps:\n"));
  assert.doesNotMatch(outside, /secrets\./);
  const names = ["APPLE_CERTIFICATE_P12", "APPLE_CERTIFICATE_PASSWORD", "APPLE_NOTARY_KEY_P8", "APPLE_NOTARY_KEY_ID", "APPLE_NOTARY_ISSUER_ID", "SPARKLE_PRIVATE_KEY", "NIGHTLY_TAURI_PRIVATE_KEY"];
  for (const secret of names) {
    const holders = steps.filter(({ text }) => text.includes(`\${{ secrets.${secret} }}`));
    assert.equal(holders.length, 1, `${secret} is handed to ${holders.length} steps`);
    assert.ok(steps.some(({ env }) => env[`HAS_${secret}`] === `\${{ secrets.${secret} != '' }}`), `${secret} presence is not checked`);
  }
  assert.equal(step("Require every secret and variable").env.HAS_APPLE_TEAM_ID, "${{ vars.APPLE_TEAM_ID != '' }}");
  // The nightly key is only required and checked for the nightly environment.
  assert.match(step("Check the nightly updater key").text, /^ {8}if: inputs\.environment == 'nightly-signing'$/m);
  assert.match(step("Require every secret and variable").script, /if \[ "\$ENVIRONMENT_NAME" = "nightly-signing" \]; then\n\s+names="\$names NIGHTLY_TAURI_PRIVATE_KEY"/);
});

test("secrets are never printed: no shell tracing, and the values are never echoed", () => {
  for (const { name, script } of steps) {
    assert.doesNotMatch(script, /set -\w*x|set -o xtrace/, name);
    // Only masking commands may name a secret after echo.
    assert.doesNotMatch(script.replaceAll(/echo "::add-mask::[^\n]*\n/g, ""), /echo[^\n]*\$\{?(APPLE_CERTIFICATE_P12|APPLE_CERTIFICATE_PASSWORD|APPLE_NOTARY_KEY_P8|SPARKLE_PRIVATE_KEY|NIGHTLY_TAURI_PRIVATE_KEY)\b/, name);
  }
  assert.doesNotMatch(workflow, /actions\/cache|ACTIONS_STEP_DEBUG/);
});

test("every script starts with set -euo pipefail", () => {
  for (const { name, script } of steps.filter(({ script }) => script)) {
    assert.match(script, /^set -euo pipefail\n/, name);
  }
});

test("no third-party code: no checkout, no package manager, and no action", () => {
  assert.doesNotMatch(workflow, /actions\/checkout|setup-node|pnpm|npm |npx |cargo|setup-java/);
  assert.doesNotMatch(workflow, /\buses:/);
});

test("nothing is published or changed in the repository", () => {
  assert.doesNotMatch(workflow, /upload-artifact|download-artifact|GITHUB_TOKEN|github\.token/);
  for (const { name, script } of steps) {
    assert.doesNotMatch(script, /\bgh (?:release|api|pr|workflow|run)\b|\bgit (?:push|commit|tag|remote)\b|notarytool store|--upload|curl[^\n]*(?:-X|--request|--data|--upload-file|-T)\b/, name);
  }
  // The only downloads are Apple's intermediate certificate and the Sparkle archive, both checksum-pinned.
  assert.deepEqual([...workflow.matchAll(/https:\/\/[^\s"]+/g)].map((match) => match[0].replace(/\$\{SPARKLE_VERSION\}/g, "V")), [
    "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer",
    "https://github.com/sparkle-project/Sparkle/releases/download/V/Sparkle-V.tar.xz",
  ]);
  assert.match(
    step("Import the certificate into a temporary keychain").script,
    /shasum -a 256 "\$g2" [^\n]*!= "\$G2_SHA256" \]; then\n[^\n]*\n\s+exit 1\nfi\nsecurity import "\$g2"/,
  );
});

test("cleanup always runs, runs last but for the summary, and does not skip a removal after a failure", () => {
  const cleanup = step("Remove everything made");
  assert.match(cleanup.text, /^ {8}if: always\(\)$/m);
  const names = steps.map(({ name }) => name);
  assert.deepEqual(names.slice(-2), ["Remove everything made", "Summary"]);
  assert.match(step("Summary").text, /^ {8}if: always\(\)$/m);
  assert.doesNotMatch(cleanup.text, /continue-on-error/);
  assert.match(cleanup.script, /^set \+e$/m);
  for (const needle of ["security list-keychains -d user -s", "security delete-keychain", "certificate.p12", "notary-key.p8", 'rm -rf "$SC_WORK"']) {
    assert.ok(cleanup.script.includes(needle), `cleanup lacks ${needle}`);
  }
  assert.doesNotMatch(cleanup.script, /^\s*(?:exit|return)\b(?! "\$failed")/m);
});

test("the Sparkle version and checksum equal the ones in scripts/prepare-sparkle.sh", () => {
  const pinned = read("scripts/prepare-sparkle.sh");
  const constant = (text, name) => text.match(new RegExp(`^\\s*${name}="([^"]+)"$`, "m"))?.[1];
  for (const name of ["SPARKLE_VERSION", "SPARKLE_SHA256"]) {
    const value = constant(pinned, name);
    assert.ok(value, `prepare-sparkle.sh lacks ${name}`);
    assert.equal(constant(step("Check the Sparkle key").script, name), value, name);
  }
});

const noBash = spawnSync("bash", ["--version"]).status !== 0 && "bash cannot be started";

test("every run block passes bash -n, and shellcheck when it is installed", { skip: noBash }, () => {
  const withScripts = steps.filter(({ script }) => script);
  assert.ok(withScripts.length >= 8);
  const shellcheck = spawnSync("shellcheck", ["--version"], { encoding: "utf8" });
  for (const { name, script } of withScripts) {
    const syntax = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
    assert.equal(syntax.status, 0, `${name}: ${syntax.stderr}`);
    if (shellcheck.status === 0) {
      const checked = spawnSync("shellcheck", ["--shell=bash", "--severity=warning", "-"], { input: script, encoding: "utf8" });
      assert.equal(checked.status, 0, `${name}: ${checked.stdout}`);
    }
  }
});

test("the release Sparkle public key equals SUPublicEDKey in Info.plist", () => {
  const plist = read("apps/desktop/src-tauri/Info.plist");
  const key = plist.match(/<key>SUPublicEDKey<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  assert.ok(key, "Info.plist lacks SUPublicEDKey");
  assert.equal(step("Check the Sparkle key").script.match(/^RELEASE_SPARKLE_PUBLIC_KEY="([^"]+)"$/m)?.[1], key);
});

test("key files and the keychain are removed as soon as they are no longer needed", () => {
  assert.match(
    step("Import the certificate into a temporary keychain").script,
    /^security import "\$work\/certificate\.p12" [^\n]*\nrm -f "\$work\/certificate\.p12"$/m,
  );
  const notarize = step("Notarize and check the disk image").script;
  assert.match(notarize, /^cleanup\(\) \{\n(?: {2}[^\n]*\n)*? {2}rm -f "\$SC_WORK\/notary-key\.p8"\n(?: {2}[^\n]*\n)*?\}\ntrap cleanup EXIT$/m);
  assert.ok(notarize.indexOf("trap cleanup EXIT") < notarize.indexOf('> "$SC_WORK/notary-key.p8"'));
  const names = steps.map(({ name }) => name);
  assert.ok(names.indexOf("Remove the temporary keychain") < names.indexOf("Check the Sparkle key"));
  assert.match(step("Remove the temporary keychain").script, /^security delete-keychain "\$SC_KEYCHAIN"$/m);
});

// Runs script text in bash inside a temporary folder that is first on PATH, with optional fake commands.
function runBash(script, env = {}, fakes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "signing-check-test-"));
  try {
    for (const [name, body] of Object.entries(fakes)) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}`);
      chmodSync(join(dir, name), 0o755);
    }
    return spawnSync("bash", [], {
      input: script,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, SC_WORK: dir, GITHUB_ENV: join(dir, "github-env"), ...env },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const posixOnly = { skip: process.platform === "win32" && "needs a POSIX shell" };

test("cleanup fails while the disk image is mounted, however long the mount list is", posixOnly, () => {
  const script = step("Remove everything made").script;
  // The image is on the first line; a reader that stops there must not hide it.
  const mount = 'echo "/dev/disk9 on $SC_WORK/mount (apfs)"\nhead -c 1000000 /dev/zero | tr "\\0" x\n';
  const result = runBash(script, {}, { mount, hdiutil: "exit 0\n" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /The disk image is still mounted/);
});

test("the identity check wants exactly one Developer ID Application identity of the team", posixOnly, () => {
  const script = step("Import the certificate into a temporary keychain").script;
  const start = script.indexOf('all="$(security find-identity');
  const end = script.indexOf('echo "Identity: $name"');
  assert.ok(start >= 0 && end > start);
  const run = (...identities) => {
    const list = identities.map(([hash, team], i) => `  ${i + 1}) ${hash.repeat(40)} "Developer ID Application: Example (${team})"`).join("\n");
    // Without -v, find-identity prints a Matching and a Valid section; with -v, only the valid list.
    const security = `case " $* " in *" -v "*) ;; *) cat <<'MATCHING'\nMatching identities\n${list}\nMATCHING\n;; esac\ncat <<'VALID'\n  Valid identities only\n${list}\nVALID\n`;
    return runBash(`set -euo pipefail\n${script.slice(start, end)}`, { APPLE_TEAM_ID: "TEAM123456", keychain: "fake" }, { security });
  };
  const passed = run(["A", "TEAM123456"]);
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  const two = run(["A", "TEAM123456"], ["B", "TEAM123456"]);
  assert.equal(two.status, 1);
  assert.match(two.stdout, /exactly one identity, found 2/);
  const wrong = run(["A", "OTHER12345"]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /not a Developer ID Application certificate of team TEAM123456/);
});

test("the nightly key check accepts a minisign secret key file and rejects a public key", posixOnly, () => {
  const run = (key) => runBash(step("Check the nightly updater key").script, { NIGHTLY_TAURI_PRIVATE_KEY: key });
  const base64 = (value) => Buffer.from(value).toString("base64");
  const record = Buffer.alloc(158);
  record.write("EdScB2");
  const passed = run(base64(`untrusted comment: made-up test key\n${record.toString("base64")}\n`));
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  const { pubkey } = JSON.parse(read("apps/desktop/src-tauri/tauri.windows.conf.json")).plugins.updater;
  assert.ok(pubkey);
  const rejected = run(pubkey);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stdout, /secret key file: no/);
});
