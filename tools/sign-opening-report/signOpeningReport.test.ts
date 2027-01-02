// Synthetic fixtures only: CDXML built here, native documents built here, and a fake decoder checkout.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createEmptyDocument,
  readSerializedDocument,
  serializeDocument,
  type DocumentObject,
  type MoleculeAtom
} from "../../packages/chem-core/src/index";
import { addFile, emptyTally, inChargeSignOnlySubset } from "./counts";
import { fileRecord } from "./report";
import { signOpeningDecisions } from "../../packages/document-workflow-core/src/signOpeningRule";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tsxLoader = pathToFileURL(createRequire(join(repo, "package.json")).resolve("tsx")).href;
const MARKER = "Zq7SecretMarkerXv4";
const LONG = 180_000;

type Run = { code: number | null; stdout: string; stderr: string };

function cli(args: string[], env: Record<string, string> = {}, cwd = repo): Promise<Run> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ["--import", tsxLoader,
      join(repo, "tools", "sign-opening-report", "cli.ts"), ...args], {
      cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ...env }
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", failed);
    child.on("close", code => done({ code, stdout, stderr }));
  });
}

const sha12 = (contents: string | Buffer) => createHash("sha256").update(contents).digest("hex").slice(0, 12);

/** A CDXML drawing: an N+ with a linked + sign, and the marker as a text and in the creating program. */
const cdxml = (extra = "") => `<?xml version="1.0" encoding="UTF-8"?>
<CDXML CreationProgram="${MARKER}">
  <page id="1" BoundingBox="0 0 612 792">
    <fragment id="2">
      <n id="10" Element="6" p="20 30"/>
      <n id="11" Element="7" Charge="1" p="40 30"/>
      <b id="20" B="10" E="11" Order="1"/>
    </fragment>
    <graphic id="50" GraphicType="Symbol" SymbolType="Plus" BoundingBox="46 24 38.5 24"><represent object="11" attribute="Charge"/></graphic>
    <t id="60" p="100 100"><s font="3" size="10">${MARKER}${extra}</s></t>
  </page>
</CDXML>
`;

let root: string;
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "sign-opening-report-")); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

/** Inputs whose folder and file names carry the marker, and a list of them. */
async function inputs(name: string, files: Record<string, string>): Promise<{ list: string; paths: string[] }> {
  const folder = join(root, `${name}-${MARKER}`);
  await mkdir(folder, { recursive: true });
  const paths: string[] = [];
  for (const [file, contents] of Object.entries(files)) {
    const path = join(folder, `${MARKER}-${file}`);
    await writeFile(path, contents);
    paths.push(path);
  }
  const list = join(root, `${name}-list-${MARKER}.txt`);
  await writeFile(list, `${paths.join("\n")}\n`);
  return { list, paths };
}

/** An output folder as `collect` leaves it: the native files and the private index that marks them. */
async function collection(name: string, files: Record<string, string | undefined>, statuses: Record<string, string> = {}) {
  const out = join(root, name);
  const sources = join(root, `${name}-sources`);
  await mkdir(sources, { recursive: true });
  await mkdir(join(out, "private", "chemdraft"), { recursive: true, mode: 0o700 });
  for (const [id, contents] of Object.entries(files)) {
    if (contents !== undefined) await writeFile(join(out, "private", "chemdraft", `${id}.chemdraft`), contents, { mode: 0o600 });
  }
  const rows = Object.keys(files).map(id => `${id}\t${join(sources, id)}\t${statuses[id] ?? "ok"}\n`);
  await writeFile(join(out, "private", "index.tsv"), rows.join(""), { mode: 0o600 });
  return out;
}

/** A decoder checkout with just the modules `collect` loads. */
async function standIn(name: string, modules: Record<string, string>): Promise<string> {
  const checkout = join(root, name);
  const files: Record<string, string> = {
    "tsconfig.json": "{}",
    "apps/desktop/src-tauri/tauri.conf.json": JSON.stringify({ version: "9.8.7" }),
    "apps/desktop/src/documentText.ts": `
export const decodeDocumentBytes = (bytes: Uint8Array) => "ROOT-DECODED:" + new TextDecoder().decode(bytes);
`,
    "packages/chem-core/src/index.ts": `
export const admitParsedDocument = (document: object) => ({ ...document, admitted: true });
export const serializeDocument = (document: object) => JSON.stringify(document);
`,
    // Its failures quote the file, as a real decoder's might: none of it may be printed.
    "apps/desktop/src/documentWorkflow.ts": `
export function openNativeDocument(contents: string | Uint8Array) {
  const text = typeof contents === "string" ? contents : "binary";
  console.error("decoder log: " + text);
  if (text.includes("CONFLICT")) return { conflict: { embeddedDocument: {}, visibleDocument: {} }, warnings: [] };
  if (text.includes("THROW")) throw new Error("cannot read " + text);
  if (text.includes("HANG")) for (;;) {}
  return { document: { decodedBy: "fake-app", text }, warnings: [] };
}
export const normalizeCommittedDocument = (document: object, options: { preserveElectronMarks?: boolean }) =>
  ({ ...document, installed: options.preserveElectronMarks === true });
`,
    "packages/cdx-compat/src/index.ts": `
export const openChemDraftPayload = (contents: string) => ({ document: { decodedBy: "fake-cdx", contents }, warnings: [] });
export const importCdx = (bytes: Uint8Array) => ({ document: { decodedBy: "fake-cdx", size: bytes.length }, warnings: [] });
`,
    ...modules
  };
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await writeFile(join(checkout, path), contents);
  }
  return checkout;
}

const nativeFiles = async (out: string) => Promise.all((await readdir(join(out, "private", "chemdraft"))).sort()
  .map(async name => JSON.parse(await readFile(join(out, "private", "chemdraft", name), "utf8"))));
const mode = async (path: string) => (await stat(path)).mode & 0o777;
const posix = process.platform !== "win32";
const emptyDrawing = () => serializeDocument(createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") }));

function expectNoMarker(...runs: Run[]) {
  for (const run of runs) {
    expect(run.stdout).not.toContain(MARKER);
    expect(run.stderr).not.toContain(MARKER);
    // Nor any path of the run's temporary folder.
    expect(run.stdout).not.toContain(root);
    expect(run.stderr).not.toContain(root);
  }
}

describe("collect and report with this checkout as the decoder", () => {
  let collected: Run;
  let out: string;
  let paths: string[];

  beforeAll(async () => {
    ({ paths } = await inputs("real", {
      "a.cdxml": cdxml(),
      // Identical content: collapses to the same id.
      "b.cdxml": cdxml(),
      // Not a drawing at all; its text carries the marker too.
      "c.cdxml": `<CDXML><page>${MARKER} unterminated`
    }));
    const list = join(root, `real-list-${MARKER}.txt`);
    out = join(root, `real-out-${MARKER}`);
    collected = await cli(["collect", "--list", list, "--out", out, "--decoder-root", repo]);
  }, LONG);

  it("opens each file with the decoder checkout's app code, names it, and counts", () => {
    expect(collected.code).toBe(1);
    const summary = JSON.parse(collected.stdout);
    expect(summary.decoder).toBe("app: desktop documentWorkflow.openNativeDocument");
    expect(summary.passes).toEqual([
      "desktop documentWorkflow.normalizeCommittedDocument(chem-core admitParsedDocument(document), { preserveElectronMarks: true })"
    ]);
    expect(summary.files).toEqual({ listed: 3, unique: 2, duplicates: 1, collected: 1, failed: 1 });
    expect(summary.failures["no-document"] + summary.failures["decode-error"]).toBe(1);
  });

  it("writes one private .chemdraft per distinct content, named by its SHA-256, that this checkout's reader reads", async () => {
    const directory = join(out, "private", "chemdraft");
    const names = await readdir(directory);
    expect(names).toEqual([`${sha12(await readFile(paths[0]!))}.chemdraft`]);
    const document = readSerializedDocument(await readFile(join(directory, names[0]!), "utf8")).document;
    expect(document.pages[0]!.objects.some(object => object.type === "molecule")).toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(join(out, "private"))).mode & 0o777).toBe(0o700);
      expect((await stat(join(directory, names[0]!))).mode & 0o777).toBe(0o600);
    }
  });

  it("report reads the collected file back and writes one line per file, by sign id and atom id", async () => {
    const reported = await cli(["report", "--out", out]);
    expect(reported.code).toBe(0);
    const summary = JSON.parse(reported.stdout);
    expect(summary.files).toEqual({ read: 1, failed: 0 });
    const [name] = await readdir(join(out, "private", "chemdraft"));
    const document = readSerializedDocument(await readFile(join(out, "private", "chemdraft", name!), "utf8")).document;
    const marks = document.pages.flatMap(page => page.objects.filter(object => object.type === "electron-mark"));
    const counted = Object.values(summary.all.signs as Record<string, Record<string, number>>)
      .flatMap(pile => Object.values(pile)).reduce((sum, count) => sum + count, 0);
    expect(counted).toBe(marks.length);
    const lines = (await readFile(join(out, "private", "signs.jsonl"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]!);
    expect(record.id).toBe(name!.slice(0, 12));
    expect(Object.keys(record.pages[0].signs).sort()).toEqual(marks.map(mark => mark.id).sort());
    expectNoMarker(reported);
  }, LONG);

  it("report does not modify its input files", async () => {
    const directory = join(out, "private", "chemdraft");
    const snapshot = async () => Promise.all((await readdir(directory)).sort().map(async name => {
      const path = join(directory, name);
      const info = await stat(path);
      return { name, hash: sha12(await readFile(path)), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode };
    }));
    const before = await snapshot();
    const reported = await cli(["report", "--out", out]);
    // Shown when the command fails (it exited 1 once on Windows CI, and passed in the runs around it): the tool's streams hold
    // fixed codes and counts, never a path or content (the marker test below checks that), so they are safe to print.
    expect(reported.code, `report exited ${reported.code}\nstdout: ${reported.stdout}\nstderr: ${reported.stderr}`).toBe(0);
    expect(await snapshot()).toEqual(before);
  }, LONG);

  it("prints no file name, path, or content of any input, in either stream of either command", async () => {
    const reported = await cli(["report", "--out", out]);
    expectNoMarker(collected, reported);
    // The private index is where the paths are kept.
    expect(await readFile(join(out, "private", "index.tsv"), "utf8")).toContain(MARKER);
  }, LONG);
});

describe("collect against a stand-in decoder checkout", () => {
  let fake: string;
  beforeAll(async () => { fake = await standIn("fake-checkout", {}); });

  it("uses that checkout's code and passes, never chooses in a conflict, and survives a failing and a hanging file", async () => {
    const { list } = await inputs("fake", {
      "1.cdxml": `OK ${MARKER} one`,
      "2.cdxml": `CONFLICT ${MARKER}`,
      "3.cdxml": `THROW ${MARKER}`,
      "4.cdxml": `HANG ${MARKER}`,
      "5.cdxml": `OK ${MARKER} five`
    });
    const out = join(root, `fake-out-${MARKER}`);
    const run = await cli(["collect", "--list", list, "--out", out, "--decoder-root", fake, "--timeout-ms", "4000"]);
    expect(run.code).toBe(1);
    const summary = JSON.parse(run.stdout);
    expect(summary).toMatchObject({
      decoder: "app: desktop documentWorkflow.openNativeDocument", decoderVersion: "9.8.7",
      files: { listed: 5, unique: 5, duplicates: 0, collected: 2, failed: 3 }
    });
    expect(summary.failures).toMatchObject({ conflict: 1, "decode-error": 1, timeout: 1 });
    const directory = join(out, "private", "chemdraft");
    const written = await Promise.all((await readdir(directory)).map(async name => JSON.parse(await readFile(join(directory, name), "utf8"))));
    expect(written).toHaveLength(2);
    for (const document of written) expect(document).toMatchObject({ decodedBy: "fake-app", admitted: true, installed: true });
    // The bytes were turned into text by that checkout's own decodeDocumentBytes.
    for (const document of written) expect(document.text).toMatch(/^ROOT-DECODED:OK /);
    expectNoMarker(run);
  }, LONG);

  it("--decoder cdx-compat uses that checkout's cdx-compat decoder and says so", async () => {
    const { list } = await inputs("fallback", { "1.cdxml": `OK ${MARKER}` });
    const out = join(root, `fallback-out-${MARKER}`);
    const run = await cli(["collect", "--list", list, "--out", out, "--decoder-root", fake, "--decoder", "cdx-compat"]);
    expect(run.code).toBe(0);
    const summary = JSON.parse(run.stdout);
    expect(summary.decoder).toBe("fallback: cdx-compat openChemDraftPayload (CDXML) / importCdx (CDX)");
    expect(summary.passes).toEqual([]);
    const [name] = await readdir(join(out, "private", "chemdraft"));
    expect(JSON.parse(await readFile(join(out, "private", "chemdraft", name!), "utf8"))).toMatchObject({ decodedBy: "fake-cdx" });
    expectNoMarker(run);
  }, LONG);

  it("refuses a decoder root without a tsconfig.json of its own, before writing anything", async () => {
    const bare = await standIn(`bare-checkout-${MARKER}`, {});
    await rm(join(bare, "tsconfig.json"));
    const { list } = await inputs("bare", { "1.cdxml": "OK" });
    const out = join(root, "bare-out");
    const run = await cli(["collect", "--list", list, "--out", out, "--decoder-root", bare]);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("tsconfig.json");
    await expect(stat(out)).rejects.toThrow();
    expectNoMarker(run);
  }, LONG);

  it("refuses a decoder root that is not a directory, and bad arguments, without echoing them", async () => {
    const { list } = await inputs("refused", { "1.cdxml": "OK" });
    const missing = await cli(["collect", "--list", list, "--out", join(root, `refused-out-${MARKER}`), "--decoder-root", join(root, `none-${MARKER}`)]);
    expect(missing.code).toBe(2);
    const unknown = await cli(["report", "--out", join(root, "x"), `--${MARKER}`, join(root, MARKER)]);
    expect(unknown.code).toBe(2);
    expectNoMarker(missing, unknown);
  }, LONG);
});

describe("report counts", () => {
  const N = (id: string, x: number, formalCharge: number, markCharge?: number): MoleculeAtom =>
    ({ id, element: "N", x, y: 100, formalCharge, ...(markCharge !== undefined ? { markCharge } : {}) });
  const molecule = (id: string, atoms: MoleculeAtom[]): DocumentObject => ({
    id, type: "molecule", x: atoms[0]!.x, y: 100, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: []
  });
  const plus = (id: string, x: number): DocumentObject => ({
    id, type: "electron-mark", markKind: "charge", charge: 1, x: x - 4, y: 96, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "point", point: { x, y: 100 } }
  });
  const nativeFile = (objects: DocumentObject[]) => {
    const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
    document.pages[0]!.objects = objects;
    return serializeDocument(document);
  };

  it("counts piles, actions, and the subset with charge signs and no formal charge", async () => {
    const out = await collection("counts-out", {
      // In the subset: a + beside a neutral N (no atom has a formal charge).
      aaaaaaaaaaaa: nativeFile([molecule("m", [N("n", 100, 0)]), plus("s", 110)]),
      // Not in it: N+ (formal charge) with its + adopted, and an uncovered N+ elsewhere.
      bbbbbbbbbbbb: nativeFile([molecule("m", [N("n", 100, 1, 1)]), plus("s", 110), molecule("k", [N("q", 400, 1, 1)])]),
      // Not a document: counted as failed, never printed.
      cccccccccccc: `{"${MARKER}": `
    });
    const run = await cli(["report", "--out", out]);
    expect(run.code).toBe(1);
    const summary = JSON.parse(run.stdout);
    expect(summary.files).toEqual({ read: 2, failed: 1 });
    expect(summary.all.files).toBe(2);
    expect(summary.all.signs.C["NO-TAKER"]).toBe(1);
    expect(summary.all.signs.A.ADOPTED).toBe(1);
    expect(summary.all.atoms["DRAW-CHARGE"]).toBe(1);
    expect(summary.chargeSignsWithoutFormalCharge.files).toBe(1);
    expect(summary.chargeSignsWithoutFormalCharge.signs.C["NO-TAKER"]).toBe(1);
    expect(summary.chargeSignsWithoutFormalCharge.signs.A.ADOPTED).toBe(0);
    const lines = (await readFile(join(out, "private", "signs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(lines.map(line => line.id)).toEqual(["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"]);
    expect(lines[1].pages[0].signs.s).toMatchObject({ reason: "ADOPTED", owner: { objectId: "m", atomId: "n" } });
    expect(lines[1].pages[0].atoms.k.q.actions).toEqual([{ action: "DRAW-CHARGE", pile: "D", charge: 1 }]);
    expect(lines[2].error).toBeTypeOf("string");
    expectNoMarker(run);
  }, LONG);

  it("tallies atoms once per action and keeps duplicate sign ids apart in the record", () => {
    const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
    document.pages[0]!.objects = [molecule("m", [N("n", 100, 2, 2)]), plus("s", 110), plus("s", 90)];
    expect(inChargeSignOnlySubset(document)).toBe(false);
    const pages = document.pages.map(page => signOpeningDecisions(page));
    const tally = emptyTally();
    addFile(tally, pages);
    expect(tally.signs.A.ADOPTED).toBe(2);
    expect(Object.keys(fileRecord("x", pages).pages[0]!.signs).sort()).toEqual(["s", "s#2"]);
  });

  it("tallies a saved unresolved sign separately from an undecided dead anchor", () => {
    const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
    const saved = { ...plus("saved", 110), atomAssociation: "unresolved" as const };
    const dead = {
      ...plus("dead", 500), atomAssociation: "explicit" as const,
      anchor: { kind: "atom" as const, objectId: "m", atomId: "missing" }
    };
    document.pages[0]!.objects = [molecule("m", [N("n", 100, 0)]), saved, dead];
    const tally = emptyTally();
    addFile(tally, document.pages.map(page => signOpeningDecisions(page)));
    expect(tally.signs.C.RECORDED).toBe(1);
    expect(tally.signs.C["NO-CANDIDATE"]).toBe(1);
  });

  it("tallies signs that hold more than the atom stores", () => {
    const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
    const owned = { ...plus("s", 110), atomAssociation: "explicit" as const, anchor: { kind: "atom" as const, objectId: "m", atomId: "n" } };
    document.pages[0]!.objects = [molecule("m", [N("n", 100, 0)]), owned as DocumentObject];
    const tally = emptyTally();
    addFile(tally, document.pages.map(page => signOpeningDecisions(page)));
    expect(tally.atoms["SIGNS-EXCEED-SHARE"]).toBe(1);
    expect(tally.atoms["DRAW-CHARGE"]).toBe(0);
  });

  it("keeps ids such as __proto__ and constructor in the written record, and pollutes nothing", () => {
    // Molecule and atom ids on one page, sign ids on another: an id used twice on one page names nothing.
    const pageWith = (objects: DocumentObject[]) => {
      const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
      document.pages[0]!.objects = objects;
      return document.pages[0]!;
    };
    const pages = [
      pageWith([molecule("__proto__", [N("polluted-atom", 100, 1, 1)]), molecule("constructor", [N("__proto__", 400, 1, 1)])]),
      pageWith([plus("__proto__", 110), plus("constructor", 410)])
    ];
    try {
      const record = JSON.parse(JSON.stringify(fileRecord("x", pages.map(page => signOpeningDecisions(page)))));
      expect(Object.keys(record.pages[0].atoms).sort()).toEqual(["__proto__", "constructor"]);
      expect(Object.keys(record.pages[0].atoms.constructor)).toEqual(["__proto__"]);
      expect(Object.keys(record.pages[1].signs).sort()).toEqual(["__proto__", "constructor"]);
      expect(Object.hasOwn(Object.prototype, "polluted-atom")).toBe(false);
    } finally {
      delete (Object.prototype as Record<string, unknown>)["polluted-atom"];
    }
  });
});

describe("private output, paths and collections", () => {
  it.skipIf(!posix)("tightens a loose private folder, index and results before writing into them", async () => {
    const out = await collection("loose-private", { aaaaaaaaaaaa: emptyDrawing() });
    const inside = join(out, "private"), results = join(inside, "signs.jsonl");
    await writeFile(results, "old\n");
    for (const directory of [inside, join(inside, "chemdraft")]) await chmod(directory, 0o755);
    for (const file of [results, join(inside, "index.tsv")]) await chmod(file, 0o644);
    expect((await cli(["report", "--out", out])).code).toBe(0);
    expect([await mode(inside), await mode(join(inside, "chemdraft"))]).toEqual([0o700, 0o700]);
    expect([await mode(results), await mode(join(inside, "index.tsv"))]).toEqual([0o600, 0o600]);
  }, LONG);

  it.skipIf(!posix)("refuses an output folder that others can read, and writes nothing into it", async () => {
    const reportOut = await collection("loose-out", { aaaaaaaaaaaa: emptyDrawing() });
    await chmod(reportOut, 0o755);
    const reported = await cli(["report", "--out", reportOut]);
    expect(reported.code).toBe(2);
    expect(await readdir(join(reportOut, "private"))).toEqual(["chemdraft", "index.tsv"]);

    const collectOut = join(root, "loose-empty");
    await mkdir(collectOut);
    await chmod(collectOut, 0o755);
    const { list } = await inputs("loose", { "1.cdxml": "OK" });
    const fake = await standIn("loose-checkout", {});
    const collected = await cli(["collect", "--list", list, "--out", collectOut, "--decoder-root", fake]);
    expect(collected.code).toBe(2);
    expect(await readdir(collectOut)).toEqual([]);
    expectNoMarker(reported, collected);
  }, LONG);

  it("takes --list and --out relative to the working directory", async () => {
    const { list } = await inputs("relative", { "a.cdxml": cdxml() });
    const out = relative(repo, join(root, "relative-out"));
    const collected = await cli(["collect", "--list", relative(repo, list), "--out", out, "--decoder-root", repo]);
    expect(collected.code).toBe(0);
    const reported = await cli(["report", "--out", out]);
    expect(reported.code).toBe(0);
    expect(JSON.parse(reported.stdout).files).toEqual({ read: 1, failed: 0 });
  }, LONG);

  it("reports on native .chemdraft files through collect, as the README says", async () => {
    const readme = await readFile(join(repo, "tools", "sign-opening-report", "README.md"), "utf8");
    expect(readme).toContain("To report on native `.chemdraft` files or on CDXML that ChemDraft wrote");
    const native = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
    native.pages[0]!.objects = [{
      id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
      structureFormat: "unknown", structure: "", atoms: [{ id: "n", element: "N", x: 100, y: 100, formalCharge: 1, markCharge: 1 }],
      bonds: [], superatoms: [], rGroups: []
    }, {
      id: "s", type: "electron-mark", markKind: "charge", charge: 1,
      x: 106, y: 96, width: 8, height: 8, rotation: 0, style: {}, anchor: { kind: "point", point: { x: 110, y: 100 } }
    }];
    const { list } = await inputs("native", { "a.chemdraft": serializeDocument(native) });
    const out = join(root, "native-out");
    const collected = await cli(["collect", "--list", list, "--out", out, "--decoder-root", repo]);
    expect(collected.code).toBe(0);
    expect(JSON.parse(collected.stdout).files).toMatchObject({ collected: 1, failed: 0 });
    const reported = await cli(["report", "--out", out]);
    expect(reported.code).toBe(0);
    const summary = JSON.parse(reported.stdout);
    expect(summary.files).toEqual({ read: 1, failed: 0 });
    expect(summary.all.signs.A.ADOPTED).toBe(1);
    expect(Object.values(summary.all.signs.A).reduce((sum: number, count) => sum + Number(count), 0)).toBe(1);
    expectNoMarker(collected, reported);
  }, LONG);

  it("collect refuses a folder that already holds a collection, and leaves it as it was", async () => {
    const fake = await standIn("reuse-checkout", {});
    const out = join(root, "reuse-out");
    const first = await inputs("reuse-a", { "a.cdxml": "OK first" });
    const second = await inputs("reuse-b", { "b.cdxml": "OK second" });
    expect((await cli(["collect", "--list", first.list, "--out", out, "--decoder-root", fake])).code).toBe(0);
    const index = await readFile(join(out, "private", "index.tsv"), "utf8");
    const again = await cli(["collect", "--list", second.list, "--out", out, "--decoder-root", fake]);
    expect(again.code).toBe(2);
    expect(await readdir(join(out, "private", "chemdraft"))).toHaveLength(1);
    expect(await readFile(join(out, "private", "index.tsv"), "utf8")).toBe(index);
    expectNoMarker(again);
  }, LONG);

  it("report reads exactly the files the index marks as collected", async () => {
    const out = await collection("marked",
      { aaaaaaaaaaaa: emptyDrawing(), bbbbbbbbbbbb: emptyDrawing(), cccccccccccc: undefined },
      { bbbbbbbbbbbb: "decode-error" });
    // Left over from some other run: not in the index.
    await writeFile(join(out, "private", "chemdraft", "dddddddddddd.chemdraft"), emptyDrawing(), { mode: 0o600 });
    const run = await cli(["report", "--out", out]);
    expect(run.code).toBe(1);
    // aaaa is read; cccc is marked collected but is gone, so it failed.
    expect(JSON.parse(run.stdout).files).toEqual({ read: 1, failed: 1 });
    const lines = (await readFile(join(out, "private", "signs.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(lines.map(line => line.id)).toEqual(["aaaaaaaaaaaa", "cccccccccccc"]);
  }, LONG);

  it("report refuses to run outside this checkout's repository root before reading a collection", async () => {
    const out = await collection("outside-root", { aaaaaaaaaaaa: emptyDrawing() });
    const run = await cli(["report", "--out", out], {}, root);
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("sign-opening-report: report must run from this checkout's repository root.\n");
    expect(await readdir(join(out, "private"))).not.toContain("signs.jsonl");
    expectNoMarker(run);
  }, LONG);

  it("report fails loudly on a missing collection, a stray .chemdraft name, or nothing to read", async () => {
    const missing = join(root, `missing-${MARKER}`);
    const none = await cli(["report", "--out", missing]);
    expect(none.code).toBe(2);
    await expect(stat(missing)).rejects.toThrow();

    const unfinished = await collection("unfinished", { aaaaaaaaaaaa: emptyDrawing() });
    await rm(join(unfinished, "private", "index.tsv"));
    expect((await cli(["report", "--out", unfinished])).code).toBe(2);

    const stray = await collection("stray", { aaaaaaaaaaaa: emptyDrawing() });
    await writeFile(join(stray, "private", "chemdraft", `${MARKER}.chemdraft`), emptyDrawing(), { mode: 0o600 });
    const named = await cli(["report", "--out", stray]);
    expect(named.code).toBe(2);
    expect(await readdir(join(stray, "private"))).not.toContain("signs.jsonl");

    const nothing = await collection("nothing", { aaaaaaaaaaaa: undefined }, { aaaaaaaaaaaa: "decode-error" });
    expect((await cli(["report", "--out", nothing])).code).toBe(1);
    expectNoMarker(none, named);
  }, LONG);

  it.skipIf(!posix)("refuses a symlinked output folder named with a trailing slash", async () => {
    // No index behind the link: nothing else would look at the folder's own name.
    const real = join(root, "linked-real");
    await mkdir(real, { mode: 0o700 });
    const link = join(root, "linked");
    await symlink(real, link);
    const run = await cli(["report", "--out", `${link}${sep}`]);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain("symlinks");
    expect(await readdir(real)).toEqual([]);
  }, LONG);
});

describe("the decode worker and Node diagnostics", () => {
  it("opens UTF-16 CDXML of either byte order, as the app does", async () => {
    const text = `\ufeff${cdxml().replace('encoding="UTF-8"', 'encoding="UTF-16"')}`;
    const little = Buffer.from(text, "utf16le");
    const big = Buffer.from(little).swap16();
    const folder = join(root, `wide-${MARKER}`);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "le.cdxml"), little);
    await writeFile(join(folder, "be.cdxml"), big);
    const list = join(root, "wide-list.txt");
    await writeFile(list, `${join(folder, "le.cdxml")}\n${join(folder, "be.cdxml")}\n`);
    const run = await cli(["collect", "--list", list, "--out", join(root, "wide-out"), "--decoder-root", repo]);
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout).files).toMatchObject({ collected: 2, failed: 0 });
    expectNoMarker(run);
  }, LONG);

  it("loads only the decoder checkout's modules, whatever loader variables it inherits", async () => {
    const fake = await standIn("pinned-checkout", {
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@chemdraft/chem-core": ["./packages/chem-core/src/index.ts"] } } }),
      "packages/chem-core/src/index.ts": `
export const origin = "decoder-root";
export const serializeDocument = (document: object) => JSON.stringify(document);
`,
      "apps/desktop/src/documentWorkflow.ts": `
import { origin } from "@chemdraft/chem-core";
export const openNativeDocument = () => ({ document: { origin, variables: Object.keys(process.env) }, warnings: [] });
`
    });
    const rogue = join(root, "rogue");
    await mkdir(rogue, { recursive: true });
    await writeFile(join(rogue, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@chemdraft/chem-core": ["./rogue.ts"] } } }));
    await writeFile(join(rogue, "rogue.ts"), `export const origin = "another-checkout";\n`);
    const { list } = await inputs("pinned", { "1.cdxml": "OK" });
    const out = join(root, "pinned-out");
    const run = await cli(["collect", "--list", list, "--out", out, "--decoder-root", fake], {
      NODE_PATH: rogue, NODE_OPTIONS: "--no-deprecation"
    });
    expect(run.code).toBe(0);
    const [document] = await nativeFiles(out);
    expect(document.origin).toBe("decoder-root");
    expect(document.variables).not.toContain("NODE_PATH");
    expect(document.variables).not.toContain("NODE_OPTIONS");
  }, LONG);

  it.skipIf(!posix || process.getuid?.() === 0)("fails with a code when the decode worker cannot be started", async () => {
    const fake = await standIn("closed-checkout", {});
    const { list } = await inputs("closed", { "1.cdxml": "OK" });
    await chmod(fake, 0o600);
    try {
      const run = await cli(["collect", "--list", list, "--out", join(root, "closed-out"), "--decoder-root", fake]);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("DECODER_SPAWN");
      expectNoMarker(run);
    } finally {
      await chmod(fake, 0o700);
    }
  }, LONG);

  it("fails with a code when the decoder checkout takes too long to load", async () => {
    const fake = await standIn("slow-checkout", {
      // Far past the limit given below, but not for ever.
      "packages/chem-core/src/index.ts": `
const end = Date.now() + 20_000;
while (Date.now() < end) {}
export const serializeDocument = (document: object) => JSON.stringify(document);
`
    });
    const { list } = await inputs("slow", { "1.cdxml": "OK" });
    const run = await cli(["collect", "--list", list, "--out", join(root, "slow-out"), "--decoder-root", fake, "--startup-timeout-ms", "3000"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("DECODER_TIMEOUT");
    expectNoMarker(run);
  }, LONG);

  it("refuses to run while TSX_TSCONFIG_PATH is set, in both commands", async () => {
    const fake = await standIn("override-checkout", {});
    const { list } = await inputs("override", { "1.cdxml": "OK" });
    const out = join(root, "override-out");
    const finished = await collection("override-report", { aaaaaaaaaaaa: emptyDrawing() });
    // This checkout's own file: tsx loads the tool normally, and the tool itself refuses.
    const env = { TSX_TSCONFIG_PATH: join(repo, "tsconfig.json") };
    const collected = await cli(["collect", "--list", list, "--out", out, "--decoder-root", fake], env);
    const reported = await cli(["report", "--out", finished], env);
    for (const run of [collected, reported]) {
      expect(run.code).toBe(2);
      expect(run.stderr).toBe("sign-opening-report: unset TSX_TSCONFIG_PATH: it can make the report load another checkout's modules.\n");
      expect(run.stdout).toBe("");
    }
    await expect(stat(out)).rejects.toThrow();
    expect(await readdir(join(finished, "private"))).not.toContain("signs.jsonl");
  }, LONG);

  it.each(["NODE_DEBUG", "NODE_DEBUG_NATIVE", "TSX_DEBUG"])("refuses to run under %s, before reading anything", async variable => {
    const fake = await standIn(`debug-checkout-${variable}`, {});
    const { list } = await inputs(`debug-${variable}`, { "1.cdxml": `OK ${MARKER}` });
    const out = join(root, `debug-out-${variable}`);
    const collected = await cli(["collect", "--list", list, "--out", out, "--decoder-root", fake], { [variable]: "stream" });
    const reported = await cli(["report", "--out", await collection(`debug-report-${variable}`, { aaaaaaaaaaaa: emptyDrawing() })], { [variable]: "stream" });
    for (const run of [collected, reported]) {
      expect(run.code).toBe(2);
      expect(run.stderr).toContain(variable);
      // Node's stream diagnostics write buffers in hexadecimal.
      expect(run.stderr).not.toContain("<Buffer");
    }
    expectNoMarker(collected, reported);
    await expect(stat(out)).rejects.toThrow();
  }, LONG);
});
