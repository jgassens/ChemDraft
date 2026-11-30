import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Pins what scripts/ci/require-build-stamp-bump.sh does today, against small temporary git
// repositories. The script is a bash script that runs on the Linux runner; the Windows job loads
// this file and skips every case.

const SCRIPT = fileURLToPath(new URL("./ci/require-build-stamp-bump.sh", import.meta.url));

// Git sets these inside hooks; left in place they would send the fixture's commits to the real repository.
const env = { ...process.env };
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];

const SKIP = { skip: process.platform === "win32" ? "the stamp check is a bash script that runs on the Linux runner" : false };

const LAYOUTS = [{ name: "stamp in MainWindow.tsx", stampFile: "apps/desktop/src/MainWindow.tsx" }];

const A = "11.01.01.01-test";
const B = "11.01.01.02-test";
const SRC = "packages/p/src/a.ts";
const NO_BUMP_REQUIRED = /no build-stamp bump required/;

const stamp = (value) => `// fixture\nconst CURRENT_BUILD_STAMP = "${value}";\nexport { CURRENT_BUILD_STAMP };\n`;
const bumped = (from, to) => `Build stamp bumped: "${from}" -> "${to}".\n`;

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "chemdraft-stamp-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "--quiet");
  const commit = (files, parent) => {
    if (parent) git("checkout", "--quiet", "--detach", parent);
    for (const [path, text] of Object.entries(files)) {
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  const run = (base, head) =>
    spawnSync("bash", [SCRIPT], { cwd: dir, encoding: "utf8", env: { ...env, BASE_SHA: base, HEAD_SHA: head } });
  return { commit, run };
}

for (const layout of LAYOUTS) {
  const S = layout.stampFile;
  const first = { [S]: stamp(A), [SRC]: "1\n" };

  test(`${layout.name}: documents only need no bump`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const head = commit({ "docs/readme.md": "x\n" });
    const result = run(c0, head);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, NO_BUMP_REQUIRED);
  });

  test(`${layout.name}: source changed without a bump fails and lists the files`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const head = commit({ [SRC]: "2\n", "apps/desktop/src/x.test.ts": "t\n" });
    const result = run(c0, head);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Build stamp not bumped\.$/m);
    assert.ok(result.stderr.includes(`1 runtime source file(s) changed, but CURRENT_BUILD_STAMP is still "${A}".`), result.stderr);
    assert.ok(result.stderr.includes(`Edit ${S}:`), result.stderr);
    assert.ok(result.stderr.includes(`  ${SRC}`), result.stderr);
    assert.ok(!result.stderr.includes("x.test.ts"), result.stderr);
  });

  test(`${layout.name}: source changed with a bump passes`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const head = commit({ [SRC]: "2\n", [S]: stamp(B) });
    const result = run(c0, head);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, bumped(A, B));
  });

  test(`${layout.name}: test files alone need no bump`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const head = commit({
      "apps/desktop/src/x.test.ts": "t\n",
      "apps/desktop/src/y.dom.test.tsx": "t\n",
      "packages/p/src/z.test.mjs": "t\n"
    });
    const result = run(c0, head);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, NO_BUMP_REQUIRED);
  });

  test(`${layout.name}: any non-test file under a watched path counts as source`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const helper = "apps/desktop/src/testSupport/helper.ts";
    const readme = "packages/p/README.md";
    const head = commit({ [readme]: "r\n", [helper]: "h\n" });
    const result = run(c0, head);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes("2 runtime source file(s) changed"), result.stderr);
    assert.ok(result.stderr.includes(readme), result.stderr);
    assert.ok(result.stderr.includes(helper), result.stderr);
  });

  test(`${layout.name}: a head that lost the declaration fails`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const head = commit({ [SRC]: "2\n", [S]: "// gone\n" });
    const result = run(c0, head);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`Could not read CURRENT_BUILD_STAMP from ${S} at ${head}.`), result.stderr);
  });

  test(`${layout.name}: only the exact declaration line is read`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const decoys = [
      'const label = `build ${CURRENT_BUILD_STAMP}`;',
      '  const CURRENT_BUILD_STAMP = "indented";',
      'export const CURRENT_BUILD_STAMP = "exported";',
      '// const CURRENT_BUILD_STAMP = "commented";'
    ].join("\n");
    const withDecoys = (value) => `${decoys}\nconst CURRENT_BUILD_STAMP = "${value}";\n`;
    const c0 = commit({ [S]: withDecoys(A), [SRC]: "1\n" });
    const head = commit({ [S]: withDecoys(B), [SRC]: "2\n" });
    const result = run(c0, head);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, bumped(A, B));
  });

  // Current behaviour, pinned so that a later fix is deliberate; not endorsed.
  // A fix would fail this case (status 1): the head never bumped the stamp, it merely sits behind its base.
  test(`${layout.name}: a head behind its base passes, comparing against the base's newer stamp`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const base = commit({ [S]: stamp(B), [SRC]: "2\n" });
    const head = commit({ "packages/p/src/b.ts": "1\n" }, c0);
    const result = run(base, head);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, bumped(B, A));
  });

  test(`${layout.name}: a stale documents-only head sees the base's own source change`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const base = commit({ [S]: stamp(B), [SRC]: "2\n" });
    const head = commit({ "docs/readme.md": "x\n" }, c0);
    const result = run(base, head);
    // Not "no bump required": the two-dot diff sees the base's own source change.
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, bumped(B, A));
  });

  // Current behaviour, pinned so that a later fix is deliberate; not endorsed.
  // A fix would exit non-zero: the `|| true` on the diff also swallows a failed `git diff`.
  test(`${layout.name}: an unknown base commit passes as if nothing changed`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit(first);
    const result = run("0123456789012345678901234567890123456789", c0);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, NO_BUMP_REQUIRED);
    assert.match(result.stderr, /^fatal: /m);
  });

  test(`${layout.name}: a base without the stamp file fails with git's error`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit({ [SRC]: "1\n" });
    const head = commit({ [SRC]: "2\n", [S]: stamp(A) });
    const result = run(c0, head);
    assert.equal(result.status, 128);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^fatal: /m);
    assert.doesNotMatch(result.stderr, /Could not read/);
    assert.doesNotMatch(result.stderr, /Build stamp/);
  });

  // Current behaviour, pinned so that a later fix is deliberate; not endorsed.
  // A fix would refuse (non-zero status): a base that has the file but no declaration reads as an empty stamp.
  test(`${layout.name}: a base with the file but no declaration reads as an empty stamp`, SKIP, (t) => {
    const { commit, run } = repo(t);
    const c0 = commit({ [S]: "// not yet\n", [SRC]: "1\n" });
    const head = commit({ [SRC]: "2\n", [S]: stamp(A) });
    const result = run(c0, head);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, bumped("", A));
  });
}
