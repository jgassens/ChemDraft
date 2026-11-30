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

const LAYOUTS = [
  { name: "stamp in MainWindow.tsx", stampFile: "apps/desktop/src/MainWindow.tsx" },
  { name: "stamp in buildStamp.ts", stampFile: "apps/desktop/src/buildStamp.ts" }
];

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

// The declaration moved from OLD to NEW. Each commit is read from NEW when it has that file, else from OLD.
const OLD = "apps/desktop/src/MainWindow.tsx";
const NEW = "apps/desktop/src/buildStamp.ts";
const STRAY = "99.99.99.99-stray";

test("move: the pull request that moves the declaration and bumps it passes", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [OLD]: stamp(A), [SRC]: "1\n" });
  const head = commit({ [OLD]: "// moved\n", [NEW]: stamp(B) });
  const result = run(c0, head);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, bumped(A, B));
});

test("move: the pull request that moves the declaration without a bump fails", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [OLD]: stamp(A), [SRC]: "1\n" });
  const head = commit({ [OLD]: "// moved\n", [NEW]: stamp(A) });
  const result = run(c0, head);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("Build stamp not bumped."), result.stderr);
  assert.ok(result.stderr.includes(`is still "${A}"`), result.stderr);
  assert.ok(result.stderr.includes(`Edit ${NEW}:`), result.stderr);
});

test("move: a head from before the move against a base after it is read from the old file", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [OLD]: stamp(A), [SRC]: "1\n" });
  const base = commit({ [OLD]: "// moved\n", [NEW]: stamp(B) });
  const head = commit({ "docs/readme.md": "x\n" }, c0);
  const result = run(base, head);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, bumped(B, A));
});

test("move: the new file wins over a leftover declaration in the old one", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [NEW]: stamp(A), [OLD]: "// x\n", [SRC]: "1\n" });
  const head = commit({ [SRC]: "2\n", [NEW]: stamp(B), [OLD]: stamp(STRAY) });
  const result = run(c0, head);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, bumped(A, B));
  assert.ok(!result.stdout.includes(STRAY) && !result.stderr.includes(STRAY), result.stdout + result.stderr);
});

test("move: a bumped leftover declaration does not stand in for the unchanged new file", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [NEW]: stamp(A), [OLD]: "// x\n", [SRC]: "1\n" });
  const head = commit({ [SRC]: "2\n", [OLD]: stamp(STRAY) });
  const result = run(c0, head);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("Build stamp not bumped."), result.stderr);
  assert.ok(result.stderr.includes(`is still "${A}"`), result.stderr);
  assert.ok(result.stderr.includes(`Edit ${NEW}:`), result.stderr);
});

test("move: a new file the check cannot read fails", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [NEW]: stamp(A), [SRC]: "1\n" });
  const head = commit({ [SRC]: "2\n", [NEW]: 'export const CURRENT_BUILD_STAMP = "11.01.01.02-test";\n' });
  const result = run(c0, head);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`Could not read CURRENT_BUILD_STAMP from ${NEW} at ${head}.`), result.stderr);
});

test("move: when a commit has the new file the old one is not consulted", SKIP, (t) => {
  const { commit, run } = repo(t);
  const c0 = commit({ [NEW]: stamp(A), [SRC]: "1\n" });
  const head = commit({ [SRC]: "2\n", [NEW]: 'export const CURRENT_BUILD_STAMP = "11.01.01.02-test";\n', [OLD]: stamp(STRAY) });
  const result = run(c0, head);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`Could not read CURRENT_BUILD_STAMP from ${NEW} at ${head}.`), result.stderr);
});
