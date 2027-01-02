import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dmgName, ENTITLEMENTS, findSigningIdentity, machOFiles, signAndPackage, sparkleSidecar, unpackApp, verifyEdSignature } from "./sign-macos-app.mjs";
import { checkZipEntries, zipEntries } from "./zip-entries.mjs";
import { refuseUnsignedBuild } from "./macos-dmg.mjs";
import { dmgArchitecture } from "./macos-appcast.mjs";
import { BUILD_TARGETS, buildFileName } from "./record-build.mjs";
import { dmgBytes, sparklePublicKey, sparkleSignature, thinMachO, zipBytes } from "./macos-test-fixtures.mjs";

const TEAM = "ABCDE12345";
const IDENTITY = "0123456789ABCDEF0123456789ABCDEF01234567";
const COMMIT = "c".repeat(40);
const SPARKLE = "Contents/Frameworks/Sparkle.framework";
const JRE = "Contents/Resources/resources/opsin/jre";
const JAR = "Contents/Resources/resources/opsin/opsin-cli-2.9.0.jar";
const NATIVES = ["com/sun/jna/darwin-aarch64/libjnidispatch.jnilib", "native/darwin/libjnainchi.dylib"];
const ENTITLEMENT_XML = "<dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/></dict>";
const SECRETS = { p8: "-----BEGIN PRIVATE KEY-----\nfixture-notary-key\n-----END PRIVATE KEY-----\n", sparkle: "fixture-sparkle-private-key" };

// A small app tree with synthetic Mach-O headers in every place the real bundle has code.
function fakeApp(t) {
  const root = mkdtempSync(join(tmpdir(), "chemdraft-sign-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "ChemDraft.app");
  const write = (path, data = thinMachO("arm64")) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), data);
  };
  write("Contents/Info.plist", "<plist/>");
  write("Contents/MacOS/chemdraft");
  write("Contents/MacOS/helper");
  write(`${JRE}/bin/java`);
  write(`${JRE}/lib/jspawnhelper`);
  write(`${JRE}/lib/server/libjvm.dylib`);
  write(`${JRE}/lib/modules`, "not native");
  write(JAR, zipBytes(["META-INF/MANIFEST.MF", ...NATIVES, "linux-x86-64/libjnidispatch.so"].map((name) => ({ name }))));
  write("Contents/Resources/resources/naming/orthonym_sidecar.py", "print()");
  write(`${SPARKLE}/Versions/B/Sparkle`);
  write(`${SPARKLE}/Versions/B/Autoupdate`);
  write(`${SPARKLE}/Versions/B/Updater.app/Contents/MacOS/Updater`);
  write(`${SPARKLE}/Versions/B/XPCServices/Installer.xpc/Contents/MacOS/Installer`);
  write(`${SPARKLE}/Versions/B/XPCServices/Downloader.xpc/Contents/MacOS/Downloader`);
  // Symbolic links need a privilege on Windows that CI runners and most users lack.
  let linked = true;
  try {
    symlinkSync("B", join(app, SPARKLE, "Versions", "Current"), "dir");
    symlinkSync("Versions/Current/Sparkle", join(app, SPARKLE, "Sparkle"), "file");
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    linked = false;
  }
  return { root, app, out: join(root, "out"), write, linked };
}

const json = (value) => ({ status: 0, stdout: JSON.stringify(value) });

// Stand-in for spawnSync: records every call and plays codesign, plutil, unzip, zip, ditto, ln, hdiutil,
// notarytool and stapler. A signed path reports the team it was signed for. `submissions` and `waits`
// answer successive notarytool calls, the last one repeating.
function fakeRun({
  app, plist = {}, submissions = [json({ id: "sub-1" })], waits = [json({ id: "sub-1", status: "Accepted" })], info = json({ id: "sub-1", status: "In Progress" }),
  teams = {}, unsignedAfterSigning = [], unverifiable = [], entitlements = ENTITLEMENT_XML
} = {}) {
  const calls = [];
  const signed = new Map();
  const bundle = { CFBundleExecutable: "chemdraft", CFBundleShortVersionString: "1.2.7", CFBundleVersion: "1.2.7", LSMinimumSystemVersion: "11.0", ChemDraftSourceCommit: COMMIT, ...plist };
  const key = (path) => (app && (path === app || path.startsWith(`${app}${sep}`)) ? relative(app, path).split(sep).join("/") || "." : path);
  let submission = 0;
  let wait = 0;
  const run = (command, args, options = {}) => {
    calls.push({ command, args, options });
    const name = basename(command);
    if (name === "plutil" && args[0] === "-convert") return { status: 0, stdout: JSON.stringify(bundle) };
    if (name === "plutil" && args[0] === "-replace") { bundle[args[1]] = true; return { status: 0 }; }
    if (name === "codesign" && args[0] === "--force") {
      const path = args.at(-1);
      const identity = args[args.indexOf("--sign") + 1];
      // Like codesign without --deep, signing a bundle also signs its main executable, nothing else.
      const stem = basename(key(path)).replace(/\.(app|xpc|framework)$/, "");
      const main = key(path) === "." ? `Contents/MacOS/${bundle.CFBundleExecutable}`
        : /\.(app|xpc)$/.test(key(path)) ? `${key(path)}/Contents/MacOS/${stem}`
          : key(path).endsWith(".framework") ? `${key(path)}/Versions/B/${stem}` : undefined;
      for (const signedPath of [key(path), main].filter(Boolean)) {
        if (!unsignedAfterSigning.includes(signedPath)) signed.set(signedPath, identity === "-" ? "adhoc" : teams[signedPath] ?? TEAM);
      }
      return { status: 0 };
    }
    if (name === "codesign" && args[0] === "--display" && args.includes("--entitlements")) return { status: 0, stdout: entitlements };
    if (name === "codesign" && args[0] === "--verify" && unverifiable.includes(key(args.at(-1)))) return { status: 1, stderr: "a sealed resource is invalid" };
    if (name === "codesign" && args[0] === "--display") {
      const team = signed.get(key(args.at(-1))) ?? signed.get(args.at(-1));
      if (!team) return { status: 1, stderr: `${args.at(-1)}: code object is not signed at all` };
      return { status: 0, stderr: team === "adhoc" ? "Signature=adhoc\nTeamIdentifier=not set" : `Authority=Developer ID Application: Fixture (${team})\nTeamIdentifier=${team}` };
    }
    if (name === "codesign") return { status: 0 };
    if (name === "unzip") {
      const work = args[args.indexOf("-d") + 1];
      for (const entry of args.slice(3, args.indexOf("-d"))) {
        mkdirSync(dirname(join(work, entry)), { recursive: true });
        writeFileSync(join(work, entry), thinMachO("arm64"));
      }
      return { status: 0 };
    }
    if (name === "zip" || name === "ditto" || name === "ln") return { status: 0 };
    if (name === "hdiutil") {
      const staging = args[args.indexOf("-srcfolder") + 1];
      calls.at(-1).staging = staging;
      writeFileSync(args.at(-1), dmgBytes);
      return { status: 0 };
    }
    if (name === "xcrun" && args[0] === "notarytool" && args[1] === "submit") return submissions[Math.min(submission++, submissions.length - 1)];
    if (name === "xcrun" && args[0] === "notarytool" && args[1] === "wait") return waits[Math.min(wait++, waits.length - 1)];
    if (name === "xcrun" && args[0] === "notarytool" && args[1] === "info") return info;
    if (name === "xcrun" && args[0] === "notarytool" && args[1] === "log") return { status: 0, stdout: '{"issues":[{"path":"ChemDraft.app/Contents/MacOS/chemdraft","message":"fixture rejection"}]}' };
    if (name === "xcrun") return { status: 0 };
    throw new Error(`unexpected command ${command} ${args.join(" ")}`);
  };
  return { run, calls, signed, info: bundle };
}

function releaseOptions(app, out, notaryKey) {
  return { app, target: "aarch64-apple-darwin", version: "1.2.7", commit: COMMIT, out, identity: IDENTITY, keychain: "/tmp/fixture.keychain-db", teamId: TEAM, notaryKey };
}

function notaryKeyFile(root) {
  const path = join(root, "notary-key.p8");
  writeFileSync(path, SECRETS.p8, { mode: 0o600 });
  return path;
}

function withNotaryEnv(t) {
  const saved = { id: process.env.APPLE_NOTARY_KEY_ID, issuer: process.env.APPLE_NOTARY_ISSUER_ID };
  process.env.APPLE_NOTARY_KEY_ID = "FIXTUREKEY";
  process.env.APPLE_NOTARY_ISSUER_ID = "00000000-0000-0000-0000-000000000000";
  t.after(() => {
    for (const [name, value] of [["APPLE_NOTARY_KEY_ID", saved.id], ["APPLE_NOTARY_ISSUER_ID", saved.issuer]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
}

const quiet = { log: () => {}, error: () => {} };
const signCalls = (calls, app) => calls.filter(({ command, args }) => command === "/usr/bin/codesign" && args[0] === "--force")
  .map(({ args }) => ({ path: args.at(-1).startsWith(app) ? relative(app, args.at(-1)).split(sep).join("/") || "." : args.at(-1), args }));

test("signs innermost first: JRE, jar natives, Sparkle in its documented order, other code, then the app", (t) => {
  withNotaryEnv(t);
  const { root, app, out } = fakeApp(t);
  const { run, calls } = fakeRun({ app });
  const dmg = signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet });
  assert.equal(basename(dmg), "ChemDraft_1.2.7_aarch64.dmg");
  const signs = signCalls(calls, app);
  const order = signs.map(({ path }) => path.includes("chemdraft-jar-") ? `jar:${basename(path)}` : path);
  assert.deepEqual(order, [
    `${JRE}/lib/server/libjvm.dylib`, `${JRE}/bin/java`, `${JRE}/lib/jspawnhelper`,
    "jar:libjnidispatch.jnilib", "jar:libjnainchi.dylib",
    `${SPARKLE}/Versions/B/XPCServices/Installer.xpc`, `${SPARKLE}/Versions/B/XPCServices/Downloader.xpc`,
    `${SPARKLE}/Versions/B/Autoupdate`, `${SPARKLE}/Versions/B/Updater.app`, SPARKLE,
    "Contents/MacOS/helper", ".", dmg
  ]);
  for (const { path, args } of signs) {
    const isDmg = path === dmg;
    assert.equal(args.includes("--options") && args[args.indexOf("--options") + 1] === "runtime", !isDmg, path);
    assert.ok(args.includes("--timestamp"), path);
    assert.deepEqual(args.slice(args.indexOf("--sign"), args.indexOf("--sign") + 4), ["--sign", IDENTITY, "--keychain", "/tmp/fixture.keychain-db"]);
    const entitled = path.startsWith(JRE) || path.startsWith("jar:") || path.includes("chemdraft-jar-") || path === ".";
    assert.equal(args.includes("--entitlements") && args[args.indexOf("--entitlements") + 1] === ENTITLEMENTS, entitled, path);
    assert.equal(args.includes("--preserve-metadata=entitlements"), path.endsWith("Downloader.xpc"), path);
  }
  // The natives go back into the jar in the app, in place.
  const zip = calls.find(({ command }) => command === "/usr/bin/zip");
  assert.deepEqual(zip.args, ["-q", join(app, JAR), "--", "com/sun/jna/darwin-aarch64/libjnidispatch.jnilib", "native/darwin/libjnainchi.dylib"]);
  // codesign gets every jar native after its end-of-options marker.
  const onNatives = calls.filter(({ command, args }) => command === "/usr/bin/codesign" && args.at(-1).includes("chemdraft-jar-"));
  assert.equal(onNatives.length, 6);
  for (const { args } of onNatives) assert.equal(args.at(-2), "--", args.join(" "));
  // Each Java runtime file is checked by itself, and the launcher's entitlements are read back.
  const strict = calls.filter(({ command, args }) => command === "/usr/bin/codesign" && args[0] === "--verify" && args[1] === "--strict")
    .map(({ args }) => args.at(-1));
  for (const path of [`${JRE}/lib/server/libjvm.dylib`, `${JRE}/bin/java`, `${JRE}/lib/jspawnhelper`]) assert.ok(strict.includes(join(app, path)), path);
  assert.deepEqual(calls.find(({ args }) => args.includes("--xml")).args, ["--display", "--entitlements", "-", "--xml", join(app, JRE, "bin", "java")]);
  // The DMG: the app and an /Applications link, compressed, volume ChemDraft; then notarized and stapled.
  const hdiutil = calls.find(({ command }) => command === "/usr/bin/hdiutil");
  assert.deepEqual(hdiutil.args.filter((arg, index) => index !== 4), ["create", "-volname", "ChemDraft", "-srcfolder", "-fs", "HFS+", "-format", "UDZO", dmg]);
  assert.deepEqual(calls.find(({ command }) => command === "/bin/ln").args, ["-s", "/Applications", join(hdiutil.staging, "Applications")]);
  const ditto = calls.find(({ command }) => command === "/usr/bin/ditto");
  assert.deepEqual(ditto.args, [app, join(hdiutil.staging, "ChemDraft.app")]);
  const tail = calls.filter(({ command }) => command === "/usr/bin/xcrun").map(({ args }) => args.slice(0, 2).join(" "));
  assert.deepEqual(tail, ["notarytool submit", "notarytool wait", "stapler staple", "stapler validate"]);
  const submit = calls.find(({ args }) => args[1] === "submit").args;
  assert.equal(submit.includes("--wait"), false);
  assert.equal(submit[submit.indexOf("--key") + 1], join(root, "notary-key.p8"));
  const wait = calls.find(({ args }) => args[1] === "wait").args;
  assert.equal(wait[2], "sub-1");
  assert.equal(wait[wait.indexOf("--timeout") + 1], "60m");
  // The staging folder and the jar work folder are gone.
  assert.equal(existsSync(hdiutil.staging), false);
});

test("a Java runtime file that fails the strict check, or a launcher without its entitlements, is refused", (t) => {
  withNotaryEnv(t);
  for (const [options, message] of [
    [{ unverifiable: [`${JRE}/lib/jspawnhelper`] }, /sealed resource is invalid/],
    [{ entitlements: "<dict><key>com.apple.security.cs.allow-jit</key><true/></dict>" }, /bin\/java: lacks the entitlement com\.apple\.security\.cs\.allow-unsigned-executable-memory/]
  ]) {
    const { root, app, out } = fakeApp(t);
    const { run, calls } = fakeRun({ app, ...options });
    assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet }), message);
    assert.equal(calls.some(({ command }) => command === "/usr/bin/hdiutil"), false);
  }
});

test("an existing DMG is neither replaced nor deleted", (t) => {
  withNotaryEnv(t);
  const { root, app, out } = fakeApp(t);
  const dmg = join(out, "ChemDraft_1.2.7_aarch64.dmg");
  mkdirSync(out, { recursive: true });
  writeFileSync(dmg, "kept");
  const { run, calls } = fakeRun({ app });
  assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet }), /already exists/);
  assert.equal(readFileSync(dmg, "utf8"), "kept");
  assert.deepEqual(signCalls(calls, app), []);
});

test("the app, DMG and volume names are parameters, and a nightly version is accepted", (t) => {
  const { app, out } = fakeApp(t);
  const version = "1.2.7-nightly.20270102.2";
  const { run, calls } = fakeRun({ app, plist: { CFBundleShortVersionString: version } });
  const dmg = signAndPackage({
    app, target: "aarch64-apple-darwin", version, commit: COMMIT, out, rehearsal: true,
    productName: "ChemDraft Nightly", filePrefix: "ChemDraft-Nightly"
  }, { run, ...quiet });
  assert.equal(basename(dmg), `ChemDraft-Nightly_${version}_aarch64_UNSIGNED.dmg`);
  const hdiutil = calls.find(({ command }) => command === "/usr/bin/hdiutil");
  assert.equal(hdiutil.args[hdiutil.args.indexOf("-volname") + 1], "ChemDraft Nightly");
  assert.equal(calls.find(({ command }) => command === "/usr/bin/ditto").args[1], join(hdiutil.staging, "ChemDraft Nightly.app"));
  assert.equal(dmgName(version, "x86_64-apple-darwin", { filePrefix: "ChemDraft-Nightly" }), `ChemDraft-Nightly_${version}_x86_64.dmg`);
});

test("refuses a Mach-O left unsigned or signed by another team, and leaves no DMG", (t) => {
  withNotaryEnv(t);
  for (const options of [{ unsignedAfterSigning: ["Contents/MacOS/helper"] }, { teams: { [`${JRE}/bin/java`]: "ZZZZZ99999" } }]) {
    const { root, app, out } = fakeApp(t);
    const { run, calls } = fakeRun({ app, ...options });
    assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet }),
      options.teams ? /bin\/java: signed by team ZZZZZ99999, expected team ABCDE12345/ : /helper is not signed/);
    assert.equal(calls.some(({ command }) => command === "/usr/bin/hdiutil"), false);
    assert.equal(existsSync(join(out, "ChemDraft_1.2.7_aarch64.dmg")), false);
  }
});

test("refuses a stamped, wrong-commit or wrong-version app and bad options before signing anything", (t) => {
  const { root, app, out } = fakeApp(t);
  const key = notaryKeyFile(root);
  for (const [plist, options, message] of [
    [{ ChemDraftUnsignedBuild: true }, {}, /ChemDraftUnsignedBuild/],
    [{ ChemDraftSourceCommit: "d".repeat(40) }, {}, /ChemDraftSourceCommit: expected/],
    [{ ChemDraftSourceCommit: undefined }, {}, /ChemDraftSourceCommit: missing/],
    [{ CFBundleShortVersionString: "1.2.6" }, {}, /CFBundleShortVersionString: expected 1\.2\.7/],
    [{}, { teamId: "team" }, /--team-id/],
    [{}, { identity: "Developer ID Application: Someone" }, /--identity/],
    [{}, { keychain: undefined }, /--keychain/],
    [{}, { version: "1.2" }, /--version/]
  ]) {
    const { run, calls } = fakeRun({ app, plist });
    assert.throws(() => signAndPackage({ ...releaseOptions(app, out, key), ...options }, { run, ...quiet }), message);
    assert.deepEqual(signCalls(calls, app), []);
  }
});

test("a rejected notarization prints the log, is never resubmitted, and deletes the DMG and work folders", (t) => {
  withNotaryEnv(t);
  const { root, app, out } = fakeApp(t);
  const temps = [];
  const makeTemp = (prefix) => { const path = mkdtempSync(join(tmpdir(), prefix)); temps.push(path); return path; };
  const printed = [];
  const { run, calls } = fakeRun({ app, submissions: [json({ id: "sub-9" })], waits: [{ status: 1, stdout: JSON.stringify({ id: "sub-9", status: "Invalid", message: "Processing complete" }) }] });
  assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, makeTemp, log: () => {}, error: (line) => printed.push(line) }),
    /Notarization sub-9 finished as Invalid: Processing complete; the file is not resubmitted/);
  assert.equal(calls.filter(({ args }) => args[1] === "submit").length, 1);
  assert.deepEqual(calls.find(({ args }) => args[1] === "log").args.slice(0, 3), ["notarytool", "log", "sub-9"]);
  assert.match(printed.join("\n"), /fixture rejection/);
  assert.equal(calls.some(({ args }) => args[0] === "stapler"), false);
  assert.equal(existsSync(join(out, "ChemDraft_1.2.7_aarch64.dmg")), false);
  assert.ok(temps.length >= 2);
  for (const path of temps) assert.equal(existsSync(path), false, path);
});

// Runs a release signing against the given notarytool answers and counts its calls.
function notarizing(t, options) {
  const { root, app, out } = fakeApp(t);
  const fake = fakeRun({ app, ...options });
  const dmg = join(out, "ChemDraft_1.2.7_aarch64.dmg");
  const count = (command) => fake.calls.filter(({ args }) => args[1] === command).length;
  return { sign: () => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run: fake.run, ...quiet }), count, dmg };
}
const lost = { status: 1, stdout: "", stderr: "Error: The network connection was lost." };

test("an upload that failed before a submission ID is tried again, at most twice", (t) => {
  withNotaryEnv(t);
  let run = notarizing(t, { submissions: [lost, lost, json({ id: "sub-3" })] });
  run.sign();
  assert.equal(run.count("submit"), 3);
  run = notarizing(t, { submissions: [lost, lost, lost, json({ id: "sub-3" })] });
  assert.throws(run.sign, /network connection was lost/);
  assert.equal(run.count("submit"), 3);
  assert.equal(run.count("wait"), 0);
  // Neither another error nor an output that names a submission ID is retried.
  for (const failure of [
    { status: 1, stdout: "", stderr: "Error: HTTP status code: 401. Unable to authenticate." },
    { status: 1, stdout: "", stderr: "Submission ID received\n  id: 2efe2717-52ef-43a5-96dc-0797e4ca1041\nError: The network connection was lost." },
    { status: 1, stdout: JSON.stringify({ id: "sub-4" }), stderr: "Error: The network connection was lost." }
  ]) {
    run = notarizing(t, { submissions: [failure, json({ id: "sub-3" })] });
    assert.throws(run.sign, /Notarization submission failed/);
    assert.equal(run.count("submit"), 1);
  }
});

test("a wait that ends without a result waits or asks about the same ID, and never resubmits", (t) => {
  withNotaryEnv(t);
  const accepted = json({ id: "sub-1", status: "Accepted" });
  const timedOut = { status: 1, stdout: "", stderr: "Timeout of 3600 second(s) was reached before processing completed." };
  // A lost connection while waiting: wait again.
  let run = notarizing(t, { waits: [lost, accepted] });
  run.sign();
  assert.deepEqual([run.count("submit"), run.count("wait"), run.count("info")], [1, 2, 0]);
  // A timeout: one query; an accepted submission goes on to be stapled.
  run = notarizing(t, { waits: [timedOut], info: accepted });
  run.sign();
  assert.deepEqual([run.count("submit"), run.count("wait"), run.count("info")], [1, 1, 1]);
  run = notarizing(t, { waits: [timedOut] });
  assert.throws(run.sign, /Notarization sub-1 has no final status; the file is not resubmitted: Timeout/);
  assert.deepEqual([run.count("submit"), run.count("wait"), run.count("info")], [1, 1, 1]);
  assert.equal(existsSync(run.dmg), false);
});

test("the rehearsal stamps the app first, signs ad hoc without the hardened runtime in the same order, and no release gate accepts it", (t) => {
  const { app, out } = fakeApp(t);
  const { run, calls, info } = fakeRun({ app });
  const dmg = signAndPackage({ app, target: "x86_64-apple-darwin", version: "1.2.7", commit: COMMIT, out, rehearsal: true }, { run, ...quiet });
  assert.equal(basename(dmg), "ChemDraft_1.2.7_x86_64_UNSIGNED.dmg");
  const stamp = calls.findIndex(({ args }) => args[0] === "-replace");
  assert.deepEqual(calls[stamp].args, ["-replace", "ChemDraftUnsignedBuild", "-bool", "YES", join(app, "Contents", "Info.plist")]);
  assert.ok(stamp < calls.findIndex(({ command }) => command === "/usr/bin/codesign"));
  const signs = signCalls(calls, app);
  assert.equal(signs.length, 13);
  for (const { args } of signs) {
    assert.equal(args[args.indexOf("--sign") + 1], "-");
    assert.ok(args.includes("--timestamp=none"));
    assert.equal(args.includes("--options"), false);
    assert.equal(args.includes("runtime"), false);
    assert.equal(args.includes("--timestamp"), false);
    assert.equal(args.includes("--keychain"), false);
  }
  assert.equal(calls.some(({ command }) => command === "/usr/bin/xcrun"), false);
  // Every release gate refuses the stamp and the name.
  assert.throws(() => refuseUnsignedBuild(info), /ChemDraftUnsignedBuild/);
  assert.throws(() => dmgArchitecture(basename(dmg)), /no recognized architecture suffix/);
  assert.equal(BUILD_TARGETS["x86_64-apple-darwin"].map((suffix) => buildFileName("1.2.7", "x86_64-apple-darwin", suffix)).includes(basename(dmg)), false);
  assert.equal(dmgName("1.2.7", "x86_64-apple-darwin"), "ChemDraft_1.2.7_x86_64.dmg");
});

test("no secret reaches a command line", (t) => {
  withNotaryEnv(t);
  const { root, app, out } = fakeApp(t);
  const { run, calls } = fakeRun({ app });
  const dmg = signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet });
  const sidecarCalls = [];
  const signUpdate = (command, args, options) => {
    sidecarCalls.push({ command, args, options });
    if (command === "/fixture/sign_update") return { status: 0, stdout: `${sparkleSignature}\n` };
    return run(command, args, options);
  };
  writeFileSync(dmg, dmgBytes);
  sparkleSidecar({ dmg, signUpdate: "/fixture/sign_update" }, {
    run: signUpdate, env: { PATH: "/usr/bin", SPARKLE_PRIVATE_KEY: SECRETS.sparkle }, publicKey: () => sparklePublicKey,
    mount: (_dmg, read) => [read(app)]
  });
  const all = [...calls, ...sidecarCalls];
  for (const { args } of all) {
    for (const arg of args) {
      assert.ok(!arg.includes("fixture-notary-key") && !arg.includes(SECRETS.sparkle), `secret on a command line: ${arg}`);
    }
  }
  const update = sidecarCalls.find(({ command }) => command === "/fixture/sign_update");
  assert.deepEqual(update.args, ["-p", "--ed-key-file", "-", dmg]);
  assert.equal(update.options.input, SECRETS.sparkle);
  assert.equal(update.options.env.SPARKLE_PRIVATE_KEY, undefined);
});

test("the Sparkle sidecar carries the final DMG's size, hash, signature and version fields", (t) => {
  const { root, app } = fakeApp(t);
  const dmg = join(root, "ChemDraft_1.2.7_aarch64.dmg");
  writeFileSync(dmg, dmgBytes);
  const { run } = fakeRun({ app });
  const options = (signature) => ({
    run: (command, args, opts) => command === "/fixture/sign_update" ? { status: 0, stdout: signature } : run(command, args, opts),
    env: { SPARKLE_PRIVATE_KEY: "key" }, publicKey: () => sparklePublicKey, mount: (_dmg, read) => [read(app)]
  });
  const sidecar = sparkleSidecar({ dmg, signUpdate: "/fixture/sign_update" }, options(sparkleSignature));
  assert.deepEqual(Object.keys(sidecar), ["file", "sha256", "size", "edSignature", "CFBundleVersion", "CFBundleShortVersionString", "LSMinimumSystemVersion"]);
  assert.equal(sidecar.file, "ChemDraft_1.2.7_aarch64.dmg");
  assert.equal(sidecar.size, dmgBytes.length);
  assert.equal(sidecar.edSignature, sparkleSignature);
  assert.equal(sidecar.LSMinimumSystemVersion, "11.0");
  assert.ok(existsSync(`${dmg}.sparkle.json`));
  rmSync(`${dmg}.sparkle.json`);
  // A key that is not the release key, a missing key, or an unsigned stamp writes nothing.
  assert.throws(() => sparkleSidecar({ dmg, signUpdate: "/fixture/sign_update" }, options(Buffer.alloc(64).toString("base64"))), /not the release key/);
  assert.throws(() => sparkleSidecar({ dmg, signUpdate: "/fixture/sign_update" }, { ...options(sparkleSignature), env: {} }), /SPARKLE_PRIVATE_KEY is missing/);
  const stamped = fakeRun({ app, plist: { ChemDraftUnsignedBuild: true } });
  assert.throws(() => sparkleSidecar({ dmg, signUpdate: "/fixture/sign_update" }, { ...options(sparkleSignature), run: stamped.run }), /ChemDraftUnsignedBuild/);
  assert.equal(existsSync(`${dmg}.sparkle.json`), false);
  assert.equal(verifyEdSignature(dmgBytes, sparkleSignature, sparklePublicKey), true);
});

test("the signing identity is the one Developer ID Application identity of APPLE_TEAM_ID", () => {
  const line = (hash, name) => `  1) ${hash} "${name}"`;
  const mine = line(IDENTITY, `Developer ID Application: Fixture Person (${TEAM})`);
  assert.equal(findSigningIdentity(`${mine}\n     1 valid identities found\n`, TEAM), IDENTITY);
  // The same identity listed twice is still one.
  assert.equal(findSigningIdentity(`${mine}\n${mine.replace("1)", "2)")}\n     2 valid identities found\n`, TEAM), IDENTITY);
  assert.equal(findSigningIdentity(`${line("F".repeat(40), "Apple Development: Fixture (ZZZZZ99999)")}\n${mine}\n`, TEAM), IDENTITY);
  assert.throws(() => findSigningIdentity("     0 valid identities found\n", TEAM), /exactly one .* found 0/);
  assert.throws(() => findSigningIdentity(`${mine}\n${line("E".repeat(40), `Developer ID Application: Other (${TEAM})`)}\n`, TEAM), /found 2/);
  assert.throws(() => findSigningIdentity(mine, "ZZZZZ99999"), /belongs to team ABCDE12345, not APPLE_TEAM_ID ZZZZZ99999/);
  assert.throws(() => findSigningIdentity(mine, ""), /APPLE_TEAM_ID must be/);
});

test("Mach-O discovery skips symlinks and non-native files and lists the deepest paths first", (t) => {
  const { app, linked } = fakeApp(t);
  if (!linked) return t.skip("creating symbolic links needs a privilege on this Windows host");
  const files = machOFiles(app);
  assert.equal(files.includes(`${SPARKLE}/Sparkle`), false);
  assert.equal(files.some((path) => path.includes("Versions/Current")), false);
  assert.equal(files.includes(`${JRE}/lib/modules`), false);
  const depths = files.map((path) => path.split("/").length);
  assert.deepEqual(depths, [...depths].sort((a, b) => b - a));
});

// The entries of a small framework app, laid out as ditto archives one.
const appEntries = (productName = "ChemDraft") => [
  { name: `${productName}.app/` },
  { name: `${productName}.app/Contents/MacOS/chemdraft`, data: "app" },
  { name: `${productName}.app/${SPARKLE}/Versions/B/Sparkle`, data: "framework" },
  { name: `${productName}.app/${SPARKLE}/Versions/Current`, link: "B" },
  { name: `${productName}.app/${SPARKLE}/Sparkle`, link: "Versions/Current/Sparkle" }
];

function archive(t, entries) {
  const root = mkdtempSync(join(tmpdir(), "chemdraft-unpack-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "app.zip");
  writeFileSync(file, zipBytes(entries));
  return { root, file, out: join(root, "unpacked") };
}

test("an app archive with links inside the app is unpacked with ditto", (t) => {
  for (const productName of ["ChemDraft", "ChemDraft Nightly"]) {
    const { file, out } = archive(t, appEntries(productName));
    const calls = [];
    const run = (command, args) => {
      calls.push([command, ...args]);
      mkdirSync(join(out, `${productName}.app`), { recursive: true });
      return { status: 0 };
    };
    assert.equal(unpackApp(file, out, { productName }, { run }), join(out, `${productName}.app`));
    assert.deepEqual(calls, [["/usr/bin/ditto", "-x", "-k", file, out]]);
  }
});

test("an archive entry or link that leads outside the app is refused before anything is unpacked", (t) => {
  const inApp = (name, extra) => ({ name: `ChemDraft.app/${name}`, ...extra });
  for (const [entries, message] of [
    [[{ name: "/tmp/file" }], /Unsafe archive entry/],
    [[inApp("../file")], /Unsafe archive entry/],
    [[{ name: "other/file" }], /outside ChemDraft\.app/],
    [[inApp("link", { link: "/usr/lib" })], /leads outside/],
    [[inApp("link", { link: ".." })], /leads outside/],
    [[inApp("Contents/link", { link: "../../ChemDraft.app/x" })], /leads outside/],
    // Each link looks contained by itself; followed through the other, the second is not.
    [[inApp("here", { link: "." }), inApp("up", { link: "here/.." })], /leads outside/],
    [[inApp("Here", { link: "." }), inApp("up", { link: "here/.." })], /leads outside/],
    [[inApp("a", { link: "b" }), inApp("b", { link: "a" })], /leads outside/],
    [[inApp("dir", { link: "Contents" }), inApp("dir/file")], /under a symbolic link/],
    [[inApp("x", { link: "Contents" }), inApp("X")], /repeats another entry's name/]
  ]) {
    const { file, out } = archive(t, [...appEntries(), ...entries]);
    assert.throws(() => unpackApp(file, out, {}, { run: () => assert.fail("nothing may be unpacked") }), message, JSON.stringify(entries));
  }
  assert.throws(() => zipEntries(Buffer.from("not a zip archive, only some text")), /Not a zip archive/);
});

test("an OPSIN jar with an unsafe entry is refused, and the vendored jar passes", (t) => {
  withNotaryEnv(t);
  for (const entry of [{ name: "../escape.dylib" }, { name: "/tmp/escape.dylib" }, { name: "link", link: "../.." }]) {
    const { root, app, out, write } = fakeApp(t);
    write(JAR, zipBytes([entry]));
    const { run, calls } = fakeRun({ app });
    assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet }), /Unsafe archive entry|leads outside/);
    assert.equal(calls.some(({ command }) => command === "/usr/bin/unzip"), false);
  }
  // Native member names that are passed to tools take a strict form.
  for (const name of ["-a.dylib", "a b.dylib", "a[1].dylib", "*.jnilib", "a;b.dylib", "caf\u00e9.jnilib"]) {
    const { root, app, out, write } = fakeApp(t);
    write(JAR, zipBytes([{ name }]));
    const { run, calls } = fakeRun({ app });
    assert.throws(() => signAndPackage(releaseOptions(app, out, notaryKeyFile(root)), { run, ...quiet }), /unsupported native member name/, name);
    assert.equal(calls.some(({ command, args }) => command === "/usr/bin/unzip" || command === "/usr/bin/zip" || args.at(-1).endsWith(name)), false, name);
  }
  const jar = zipEntries(readFileSync(fileURLToPath(new URL("../../apps/desktop/src-tauri/resources/opsin/opsin-cli-2.9.0.jar", import.meta.url))));
  checkZipEntries(jar);
  assert.equal(jar.filter(({ name }) => /\.(dylib|jnilib)$/.test(name)).length, 4);
});

test("a ditto archive of an app, with links, resource forks and a non-ASCII name, round-trips through the check", { skip: process.platform !== "darwin" && "needs ditto" }, (t) => {
  const { app, root, write } = fakeApp(t);
  write("Contents/Resources/Caf\u00e9 notes.txt", "text");
  // Extended attributes and a resource fork, which ditto stores as ._ entries.
  for (const path of ["Contents/MacOS/chemdraft", `${SPARKLE}/Versions/B/Sparkle`]) {
    assert.equal(spawnSync("/usr/bin/xattr", ["-w", "org.chemdraft.test", "value", join(app, path)]).status, 0);
  }
  writeFileSync(join(app, "Contents/MacOS/chemdraft", "..namedfork", "rsrc"), "fork");
  const file = join(root, "app.zip");
  // The build job's command.
  assert.equal(spawnSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, file]).status, 0);
  const entries = zipEntries(readFileSync(file));
  assert.ok(entries.some(({ name }) => name === "ChemDraft.app/Contents/MacOS/._chemdraft"));
  assert.deepEqual(entries.filter(({ link }) => link !== undefined).map(({ link }) => link).sort(), ["B", "Versions/Current/Sparkle"]);
  const unpacked = unpackApp(file, join(root, "unpacked"));
  assert.equal(readlinkSync(join(unpacked, SPARKLE, "Sparkle")), "Versions/Current/Sparkle");
  assert.equal(readFileSync(join(unpacked, "Contents/MacOS/chemdraft", "..namedfork", "rsrc"), "utf8"), "fork");
});

test("every unpacked path and link target must be inside the app", { skip: process.platform === "win32" && "needs symbolic links" }, (t) => {
  // Unpacks a clean archive, with a stand-in for ditto that lays down the given links and files.
  const unpack = (links, files = []) => {
    const { root, file, out } = archive(t, appEntries());
    const run = () => {
      const app = join(out, "ChemDraft.app");
      mkdirSync(join(app, "Contents"), { recursive: true });
      writeFileSync(join(app, "Contents", "file"), "app");
      writeFileSync(join(root, "outside"), "outside");
      for (const [path, target] of links) symlinkSync(target, join(out, path));
      for (const path of files) writeFileSync(join(out, path), "extra");
      return { status: 0 };
    };
    return () => unpackApp(file, out, {}, { run });
  };
  unpack([["ChemDraft.app/link", "Contents/file"], ["ChemDraft.app/Contents/up", ".."]])();
  assert.throws(unpack([["ChemDraft.app/link", "../../outside"]]), /leads outside the app: ChemDraft\.app\/link/);
  assert.throws(unpack([["ChemDraft.app/here", "."], ["ChemDraft.app/up", "here/.."]]), /leads outside the app: ChemDraft\.app\/up/);
  assert.throws(unpack([["ChemDraft.app/link", "/usr/lib"]]), /link is absolute/);
  assert.throws(unpack([["ChemDraft.app/link", "missing"]]), /link has no target/);
  assert.throws(unpack([], ["beside"]), /leads outside the app: beside/);
});

test("the sparkle command checks the signature against the public key it is given", { skip: process.platform === "win32" && "needs a shell script" }, (t) => {
  const { root } = fakeApp(t);
  const tool = join(root, "sign_update");
  writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
  const dmg = join(root, "ChemDraft_1.2.7_aarch64.dmg");
  writeFileSync(dmg, dmgBytes);
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL("./sign-macos-app.mjs", import.meta.url)), "sparkle", "--dmg", dmg, "--sign-update", tool, "--public-key", sparklePublicKey], { encoding: "utf8", env: { ...process.env, SPARKLE_PRIVATE_KEY: "" } });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /SPARKLE_PRIVATE_KEY is missing/);
});
