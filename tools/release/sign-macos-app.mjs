#!/usr/bin/env node
// Signs an unsigned ChemDraft.app built with CHEMDRAFT_DEFER_MACOS_SIGNING=1, packages it as the
// release DMG, signs, notarizes and staples the DMG. Node built-ins and macOS tools only: the
// workflow's signing job (.github/workflows/macos-release.yml) installs no packages.
//
//   sign-macos-app.mjs unpack --archive <app.zip> --out <dir> [--product-name <name>]
//       Checks the archive's entries, unpacks <name>.app with ditto, then checks that every unpacked
//       path and link target is inside the app.
//   sign-macos-app.mjs identity --keychain <path> --team-id <team>
//       Prints the SHA-1 of the one Developer ID Application identity in the keychain for that team.
//   sign-macos-app.mjs sign --app <ChemDraft.app> --target <triple> --version X.Y.Z --commit <sha> --out <dir>
//       (--identity <sha1> --keychain <path> --team-id <team> --notary-key <AuthKey.p8> | --rehearsal)
//       Release mode reads APPLE_NOTARY_KEY_ID and APPLE_NOTARY_ISSUER_ID from the environment.
//       --rehearsal signs ad hoc without the hardened runtime, stamps ChemDraftUnsignedBuild and names the DMG ..._UNSIGNED.dmg.
//       --product-name, --file-prefix and --volume-name rename the app, the DMG and its volume
//       (defaults: ChemDraft, ChemDraft, the product name).
//   sign-macos-app.mjs sparkle --dmg <final.dmg> --sign-update <path to sign_update> [--public-key <base64>]
//       Signs the final DMG for Sparkle with SPARKLE_PRIVATE_KEY (passed on stdin), checks the signature
//       against the public key (default: SUPublicEDKey in Info.plist) and writes <final.dmg>.sparkle.json.
import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMachO, targetArchitecture } from "./macos-mach-o.mjs";
import { readAppPlist, refuseUnsignedBuild, withDmgApps } from "./macos-dmg.mjs";
import { APP_VERSION_PATTERN, artifactDigest } from "./record-build.mjs";
import { verifySourceCommit } from "./source-commit.mjs";
import { checkZipEntries, zipEntries } from "./zip-entries.mjs";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const ENTITLEMENTS = join(ROOT, "apps", "desktop", "src-tauri", "chemdraft.entitlements");
const TEAM_PATTERN = /^[A-Z0-9]{10}$/;
const JRE = "Contents/Resources/resources/opsin/jre";
const OPSIN = "Contents/Resources/resources/opsin";
const SPARKLE = "Contents/Frameworks/Sparkle.framework";
// The names of jar natives that are passed to unzip, codesign and zip.
const MEMBER_NAME = /^(?![-/])[A-Za-z0-9_.+/-]+$/;

export function dmgName(version, target, { rehearsal = false, filePrefix = "ChemDraft" } = {}) {
  const arch = targetArchitecture(target) === "arm64" ? "aarch64" : "x86_64";
  return `${filePrefix}_${version}_${arch}${rehearsal ? "_UNSIGNED" : ""}.dmg`;
}

// `security find-identity -v -p codesigning <keychain>` lists `N) <SHA-1> "<name>"`, sometimes the same
// one twice. Exactly one Developer ID Application identity may be present, and its team (the
// parenthesized suffix) must match.
export function findSigningIdentity(output, teamId) {
  if (!TEAM_PATTERN.test(teamId ?? "")) throw new Error("APPLE_TEAM_ID must be a 10-character Apple team ID");
  const listed = output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application: .*\(([A-Z0-9]{10})\))"\s*$/gm);
  const identities = [...new Map([...listed].map((match) => [match[1], match])).values()];
  if (identities.length !== 1) throw new Error(`Expected exactly one Developer ID Application identity in the signing keychain, found ${identities.length}`);
  const [, hash, , team] = identities[0];
  if (team !== teamId) throw new Error(`The Developer ID Application identity belongs to team ${team}, not APPLE_TEAM_ID ${teamId}`);
  return hash;
}

function check(run, command, args, options = {}) {
  const result = run(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) throw new Error(`${basename(command)} ${args.join(" ")}: ${(result.stderr || result.stdout || result.error?.message || "failed").trim()}`);
  return result;
}

function readHead(path) {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(4);
    return buffer.subarray(0, readSync(fd, buffer, 0, 4, 0));
  } finally { closeSync(fd); }
}

// Every regular Mach-O file in the bundle, bundle-relative, deepest path first (symlinks skipped:
// a framework's Versions/Current links resolve to files listed under their real path).
export function machOFiles(app) {
  const files = [];
  const visit = (path) => {
    const stat = lstatSync(path);
    if (stat.isDirectory()) for (const entry of readdirSync(path).sort()) visit(join(path, entry));
    else if (stat.isFile() && isMachO(readHead(path))) files.push(relative(app, path).split(sep).join("/"));
  };
  visit(app);
  const depth = (path) => path.split("/").length;
  return files.sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));
}

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

// The codesign order: innermost first, the main app last.
export function signingPlan(app, { machO = machOFiles(app), jars = jarFiles(app), executable } = {}) {
  const plan = [];
  const jre = machO.filter((path) => inside(path, JRE));
  for (const path of jre) plan.push({ kind: "file", path, entitlements: true });
  for (const path of jars) plan.push({ kind: "jar", path });
  const sparkle = [
    { path: `${SPARKLE}/Versions/B/XPCServices/Installer.xpc` },
    { path: `${SPARKLE}/Versions/B/XPCServices/Downloader.xpc`, preserveEntitlements: true },
    { path: `${SPARKLE}/Versions/B/Autoupdate` },
    { path: `${SPARKLE}/Versions/B/Updater.app` },
    { path: SPARKLE }
  ];
  if (machO.some((path) => inside(path, SPARKLE))) for (const step of sparkle) plan.push({ kind: "code", ...step });
  const main = `Contents/MacOS/${executable}`;
  for (const path of machO) {
    if (!inside(path, JRE) && !inside(path, SPARKLE) && path !== main) plan.push({ kind: "file", path });
  }
  plan.push({ kind: "app", path: ".", entitlements: true });
  return plan;
}

export function jarFiles(app) {
  const folder = join(app, ...OPSIN.split("/"));
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.endsWith(".jar")).sort().map((name) => `${OPSIN}/${name}`);
}

function codesignArgs({ rehearsal, identity, keychain, entitlements, preserveEntitlements, runtime = true }) {
  const args = ["--force"];
  // An ad-hoc signature has no team, and the hardened runtime loads frameworks of the app's team only.
  if (runtime && !rehearsal) args.push("--options", "runtime");
  args.push(rehearsal ? "--timestamp=none" : "--timestamp");
  if (entitlements) args.push("--entitlements", ENTITLEMENTS);
  if (preserveEntitlements) args.push("--preserve-metadata=entitlements");
  args.push("--sign", rehearsal ? "-" : identity);
  if (!rehearsal) args.push("--keychain", keychain);
  return args;
}

// Reads a signature's identity. A file codesign cannot describe is unsigned.
export function signatureTeam(run, path) {
  const result = run("/usr/bin/codesign", ["--display", "--verbose=2", "--", path], { encoding: "utf8" });
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.status !== 0) throw new Error(`${path} is not signed: ${text.trim()}`);
  if (/^Signature=adhoc$/m.test(text)) return "adhoc";
  const team = /^TeamIdentifier=(.+)$/m.exec(text)?.[1].trim();
  if (!team || team === "not set") throw new Error(`${path} has no team identifier`);
  return team;
}

function requireTeam(run, path, expected, label = path) {
  const team = signatureTeam(run, path);
  if (team !== expected) throw new Error(`${label}: signed by ${team === "adhoc" ? "an ad-hoc signature" : `team ${team}`}, expected ${expected === "adhoc" ? "an ad-hoc signature" : `team ${expected}`}`);
}

// codesign's deep check of the app does not reach Contents/Resources, so each Java runtime binary is
// checked by itself, and the launcher must carry the entitlements the JVM needs.
function verifyRuntime(app, machO, run) {
  for (const path of machO.filter((file) => inside(file, JRE))) {
    check(run, "/usr/bin/codesign", ["--verify", "--strict", join(app, ...path.split("/"))]);
  }
  const launcher = `${JRE}/bin/java`;
  if (!machO.includes(launcher)) return;
  const shown = check(run, "/usr/bin/codesign", ["--display", "--entitlements", "-", "--xml", join(app, ...launcher.split("/"))]).stdout ?? "";
  for (const [, name] of readFileSync(ENTITLEMENTS, "utf8").matchAll(/<key>([^<]+)<\/key>/g)) {
    if (!shown.includes(`<key>${name}</key>`)) throw new Error(`${launcher}: lacks the entitlement ${name}`);
  }
}

// Walks the unpacked folder without following links: every real path, and every link's target, must
// be inside the app.
function checkUnpacked(out, app) {
  const root = realpathSync.native(app); // native: the OS resolves links such as `up -> here/..` (Node 24 JS realpath does not)
  const visit = (path) => {
    const stat = lstatSync(path);
    const name = relative(out, path);
    if (stat.isSymbolicLink() && isAbsolute(readlinkSync(path))) throw new Error(`Unpacked link is absolute: ${name}`);
    let real;
    try { real = realpathSync.native(path); } catch { throw new Error(`Unpacked link has no target: ${name}`); }
    if (real !== root && !real.startsWith(`${root}${sep}`)) throw new Error(`Unpacked path leads outside the app: ${name}`);
    if (stat.isDirectory()) for (const entry of readdirSync(path)) visit(join(path, entry));
  };
  for (const entry of readdirSync(out)) visit(join(out, entry));
}

// Unpacks the build job's app archive, checking its entries before and the unpacked files after.
export function unpackApp(archive, out, { productName = "ChemDraft" } = {}, { run = spawnSync } = {}) {
  const root = `${productName}.app`;
  checkZipEntries(zipEntries(readFileSync(archive)), { root });
  check(run, "/usr/bin/ditto", ["-x", "-k", archive, out]);
  const app = join(out, root);
  if (!lstatSync(app, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The archive holds no ${root}`);
  checkUnpacked(out, app);
  return app;
}

// Signs the darwin natives inside a jar and writes them back into the same jar.
function signJar(jar, { run, sign, expectedTeam, makeTemp }) {
  const listed = zipEntries(readFileSync(jar));
  checkZipEntries(listed);
  const entries = listed.map(({ name }) => name).filter((name) => /\.(dylib|jnilib)$/.test(name));
  if (!entries.length) return 0;
  for (const name of entries) {
    if (!MEMBER_NAME.test(name) || name.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(`${basename(jar)}: unsupported native member name ${JSON.stringify(name)}`);
    }
  }
  const work = makeTemp("chemdraft-jar-");
  try {
    // unzip has no end-of-options marker for member names; zip and codesign get "--".
    check(run, "/usr/bin/unzip", ["-q", "-o", jar, ...entries, "-d", work]);
    for (const entry of entries) {
      const file = join(work, ...entry.split("/"));
      sign(file, { entitlements: true });
      check(run, "/usr/bin/codesign", ["--verify", "--strict", "--", file]);
      requireTeam(run, file, expectedTeam, `${basename(jar)}!${entry}`);
    }
    // zip updates only the named entries; the rest of the jar is untouched.
    check(run, "/usr/bin/zip", ["-q", jar, "--", ...entries], { cwd: work });
    return entries.length;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function signApp(app, { rehearsal = false, identity, keychain, teamId, productName = "ChemDraft" }, {
  run = spawnSync, makeTemp = (prefix) => mkdtempSync(join(tmpdir(), prefix)), log = console.log
} = {}) {
  const expectedTeam = rehearsal ? "adhoc" : teamId;
  const plistPath = join(app, "Contents", "Info.plist");
  if (rehearsal) check(run, "/usr/bin/plutil", ["-replace", "ChemDraftUnsignedBuild", "-bool", "YES", plistPath]);
  const { CFBundleExecutable: executable } = readAppPlist(app, run);
  if (typeof executable !== "string" || !/^[^/\\]+$/.test(executable)) throw new Error("Missing or invalid CFBundleExecutable");
  const sign = (path, options = {}) => check(run, "/usr/bin/codesign", [...codesignArgs({ rehearsal, identity, keychain, ...options }), "--", path]);
  const machO = machOFiles(app);
  const plan = signingPlan(app, { machO, executable });
  for (const step of plan) {
    const path = step.path === "." ? app : join(app, ...step.path.split("/"));
    if (step.kind === "jar") {
      log(`Signed ${signJar(path, { run, sign, expectedTeam, makeTemp })} natives in ${step.path}`);
      continue;
    }
    if (!existsSync(path)) throw new Error(`${step.path}: missing from the app bundle`);
    sign(path, step);
  }
  // Refuse anything unsigned or signed by another team, then check the sealed bundle as a whole.
  for (const path of machO) requireTeam(run, join(app, ...path.split("/")), expectedTeam, path);
  requireTeam(run, app, expectedTeam, `${productName}.app`);
  verifyRuntime(app, machO, run);
  check(run, "/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  log(`Signed ${machO.length} Mach-O files and the app (${rehearsal ? "ad-hoc rehearsal" : `team ${teamId}`})`);
  return plan;
}

export function createDmg(app, dmg, { rehearsal = false, identity, keychain, productName = "ChemDraft", volumeName = productName }, {
  run = spawnSync, makeTemp = (prefix) => mkdtempSync(join(tmpdir(), prefix))
} = {}) {
  if (existsSync(dmg)) throw new Error(`${dmg} already exists`);
  const staging = makeTemp("chemdraft-dmg-staging-");
  try {
    check(run, "/usr/bin/ditto", [app, join(staging, `${productName}.app`)]);
    check(run, "/bin/ln", ["-s", "/Applications", join(staging, "Applications")]);
    check(run, "/usr/bin/hdiutil", ["create", "-volname", volumeName, "-srcfolder", staging, "-fs", "HFS+", "-format", "UDZO", dmg]);
  } finally { rmSync(staging, { recursive: true, force: true }); }
  check(run, "/usr/bin/codesign", [...codesignArgs({ rehearsal, identity, keychain, runtime: false }), dmg]);
  check(run, "/usr/bin/codesign", ["--verify", "--strict", dmg]);
  return dmg;
}

// Transfer failures that may be tried again; a timeout while waiting for a result is not one.
const TRANSFER_FAILURE = /network connection|internet connection|request timed out|NSURLErrorDomain|could not connect|offline|socket|HTTP status code: 5\d\d/i;
const SUBMISSION_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const FINAL_STATUS = new Set(["Accepted", "Invalid", "Rejected"]);

const parseJson = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const outputOf = (result) => `${result.stderr ?? ""}\n${result.stdout ?? ""}\n${result.error?.message ?? ""}`.trim();

// Submits once, keeps the submission ID, then waits for that ID. The upload is tried again only when it
// failed before any submission ID appeared.
export function notarize(dmg, { keyPath, keyId = process.env.APPLE_NOTARY_KEY_ID, issuer = process.env.APPLE_NOTARY_ISSUER_ID }, {
  run = spawnSync, log = console.log, error = console.error, retries = 2
} = {}) {
  if (!keyId || !issuer) throw new Error("Notarization needs APPLE_NOTARY_KEY_ID and APPLE_NOTARY_ISSUER_ID in the environment");
  if (!keyPath || !existsSync(keyPath)) throw new Error("Notarization needs --notary-key <AuthKey.p8>");
  const credentials = ["--key", keyPath, "--key-id", keyId, "--issuer", issuer];
  const notarytool = (args) => run("/usr/bin/xcrun", ["notarytool", ...args], { encoding: "utf8" });
  let id;
  for (let attempt = 0; !id; attempt++) {
    const result = notarytool(["submit", dmg, ...credentials, "--output-format", "json"]);
    const response = parseJson(result.stdout);
    if (result.status === 0 && response?.id) {
      id = response.id;
      break;
    }
    const message = outputOf(result);
    if (attempt < retries && !response?.id && !SUBMISSION_ID.test(message) && TRANSFER_FAILURE.test(message)) {
      error(`Notarization upload failed (attempt ${attempt + 1}); retrying: ${message}`);
      continue;
    }
    throw new Error(`Notarization submission failed: ${message || `exit ${result.status}`}`);
  }
  log(`Submitted for notarization: ${id}`);
  let response;
  for (let attempt = 0; ; attempt++) {
    const result = notarytool(["wait", id, ...credentials, "--timeout", "60m", "--output-format", "json"]);
    response = parseJson(result.stdout);
    if (FINAL_STATUS.has(response?.status)) break;
    const message = outputOf(result);
    if (attempt < retries && TRANSFER_FAILURE.test(message)) {
      error(`Waiting for notarization ${id} failed (attempt ${attempt + 1}); waiting again: ${message}`);
      continue;
    }
    response = parseJson(notarytool(["info", id, ...credentials, "--output-format", "json"]).stdout);
    if (FINAL_STATUS.has(response?.status)) break;
    throw new Error(`Notarization ${id} has no final status; the file is not resubmitted: ${message || `exit ${result.status}`}`);
  }
  log(`Notarization ${id}: ${response.status}`);
  if (response.status === "Accepted") return response;
  const details = notarytool(["log", id, ...credentials]);
  error(details.stdout || details.stderr || "(no notarization log)");
  throw new Error(`Notarization ${id} finished as ${response.status}${response.message ? `: ${response.message}` : ""}; the file is not resubmitted`);
}

export function signAndPackage({
  app, target, version, commit, out, rehearsal = false, identity, keychain, teamId, notaryKey,
  productName = "ChemDraft", filePrefix = "ChemDraft", volumeName = productName
}, {
  run = spawnSync, makeTemp, log = console.log, error = console.error
} = {}) {
  if (!APP_VERSION_PATTERN.test(version ?? "")) throw new Error("Expected --version X.Y.Z (or a nightly X.Y.Z-nightly.YYYYMMDD[.N])");
  if (!app?.endsWith(".app") || !existsSync(join(app, "Contents", "Info.plist"))) throw new Error("Expected --app <ChemDraft.app>");
  if (!/^[^./\\][^/\\]*$/.test(productName)) throw new Error("Invalid --product-name");
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(filePrefix)) throw new Error("Invalid --file-prefix");
  if (!out) throw new Error("Expected --out <directory>");
  if (!rehearsal) {
    if (!TEAM_PATTERN.test(teamId ?? "")) throw new Error("Expected --team-id <10-character Apple team ID>");
    if (!/^[0-9A-F]{40}$/.test(identity ?? "")) throw new Error("Expected --identity <SHA-1 of the signing identity>");
    if (!keychain) throw new Error("Expected --keychain <path>");
  }
  const plist = readAppPlist(app, run);
  refuseUnsignedBuild(plist);
  verifySourceCommit(plist, commit);
  if (plist.CFBundleShortVersionString !== version) throw new Error(`CFBundleShortVersionString: expected ${version}, found ${plist.CFBundleShortVersionString}`);
  mkdirSync(out, { recursive: true });
  const dmg = join(resolve(out), dmgName(version, target, { rehearsal, filePrefix }));
  // Checked before the cleanup below, which removes only a DMG made by this call.
  if (existsSync(dmg)) throw new Error(`${dmg} already exists`);
  const options = { rehearsal, identity, keychain, teamId, productName, volumeName };
  try {
    signApp(app, options, { run, makeTemp, log });
    createDmg(app, dmg, options, { run, makeTemp });
    if (!rehearsal) {
      notarize(dmg, { keyPath: notaryKey }, { run, log, error });
      check(run, "/usr/bin/xcrun", ["stapler", "staple", dmg]);
      check(run, "/usr/bin/xcrun", ["stapler", "validate", dmg]);
    }
  } catch (failure) {
    // No partly signed or unnotarized DMG is left for a later step to pick up.
    rmSync(dmg, { force: true });
    throw failure;
  }
  log(`${rehearsal ? "UNSIGNED rehearsal" : "Signed, notarized and stapled"}: ${dmg}`);
  return dmg;
}

export function sparklePublicKey({ run = spawnSync, plist = join(ROOT, "apps", "desktop", "src-tauri", "Info.plist") } = {}) {
  return check(run, "/usr/bin/plutil", ["-extract", "SUPublicEDKey", "raw", "-o", "-", plist]).stdout.trim();
}

export function verifyEdSignature(bytes, signature, encodedPublicKey) {
  const key = Buffer.from(encodedPublicKey, "base64");
  if (key.length !== 32) throw new Error("SUPublicEDKey: expected a base64 raw 32-byte Ed25519 public key");
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key]), format: "der", type: "spki" });
  const raw = Buffer.from(signature, "base64");
  return raw.length === 64 && raw.toString("base64") === signature && verify(null, bytes, publicKey, raw);
}

// The Sparkle signature over the final, stapled DMG, and the sidecar the feed job reads.
export function sparkleSidecar({ dmg, signUpdate }, {
  run = spawnSync, env = process.env, publicKey = () => sparklePublicKey({ run }), mount = withDmgApps
} = {}) {
  const key = env.SPARKLE_PRIVATE_KEY?.trim();
  if (!key) throw new Error("SPARKLE_PRIVATE_KEY is missing");
  const plists = mount(dmg, (app) => readAppPlist(app, run), { run });
  if (plists.length !== 1) throw new Error(`${dmg}: expected exactly one app`);
  const [plist] = plists;
  refuseUnsignedBuild(plist);
  const { SPARKLE_PRIVATE_KEY: _key, ...childEnv } = env;
  const signed = check(run, signUpdate, ["-p", "--ed-key-file", "-", dmg], { input: key, env: childEnv });
  const edSignature = signed.stdout.trim();
  if (!verifyEdSignature(readFileSync(dmg), edSignature, publicKey())) {
    throw new Error("sign_update produced a signature that the public key (by default SUPublicEDKey in apps/desktop/src-tauri/Info.plist) does not verify: SPARKLE_PRIVATE_KEY is not the release key");
  }
  const sidecar = {
    file: basename(dmg), ...artifactDigest(dmg), edSignature,
    CFBundleVersion: plist.CFBundleVersion,
    CFBundleShortVersionString: plist.CFBundleShortVersionString,
    LSMinimumSystemVersion: plist.LSMinimumSystemVersion
  };
  writeFileSync(`${dmg}.sparkle.json`, `${JSON.stringify(sidecar, null, 2)}\n`);
  return sidecar;
}

function main(argv) {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      app: { type: "string" }, target: { type: "string" }, version: { type: "string" }, commit: { type: "string" },
      out: { type: "string" }, identity: { type: "string" }, keychain: { type: "string" }, "team-id": { type: "string" },
      "notary-key": { type: "string" }, rehearsal: { type: "boolean", default: false }, dmg: { type: "string" },
      "sign-update": { type: "string" }, archive: { type: "string" }, "product-name": { type: "string" },
      "file-prefix": { type: "string" }, "volume-name": { type: "string" }, "public-key": { type: "string" }
    }
  });
  if (command === "unpack") {
    if (!values.archive || !values.out) throw new Error("Usage: sign-macos-app.mjs unpack --archive <app.zip> --out <dir>");
    console.log(`Unpacked ${unpackApp(resolve(values.archive), resolve(values.out), { productName: values["product-name"] })}`);
  } else if (command === "identity") {
    if (!values.keychain) throw new Error("Usage: sign-macos-app.mjs identity --keychain <path> --team-id <team>");
    const listed = check(spawnSync, "/usr/bin/security", ["find-identity", "-v", "-p", "codesigning", values.keychain]);
    console.log(findSigningIdentity(listed.stdout, values["team-id"]));
  } else if (command === "sign") {
    if (!values.target) throw new Error("Expected --target <triple>");
    signAndPackage({
      app: values.app && resolve(values.app), target: values.target, version: values.version, commit: values.commit,
      out: values.out, rehearsal: values.rehearsal, identity: values.identity, keychain: values.keychain,
      teamId: values["team-id"], notaryKey: values["notary-key"],
      productName: values["product-name"], filePrefix: values["file-prefix"], volumeName: values["volume-name"]
    });
  } else if (command === "sparkle") {
    if (!values.dmg || !values["sign-update"]) throw new Error("Usage: sign-macos-app.mjs sparkle --dmg <final.dmg> --sign-update <path>");
    const publicKey = values["public-key"];
    const sidecar = sparkleSidecar({ dmg: resolve(values.dmg), signUpdate: resolve(values["sign-update"]) },
      publicKey ? { publicKey: () => publicKey } : {});
    console.log(`Sparkle signature verified: ${sidecar.file} (${sidecar.size} bytes)`);
  } else {
    throw new Error("Usage: sign-macos-app.mjs <unpack|identity|sign|sparkle> …");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (failure) { console.error(`macOS signing failed: ${failure.message}`); process.exitCode = 1; }
}
