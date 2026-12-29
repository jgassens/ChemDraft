// Synthetic fixtures only: CDXML built here, native documents built here, and a fake decoder checkout.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
const MARKER = "Zq7SecretMarkerXv4";
const LONG = 180_000;

type Run = { code: number | null; stdout: string; stderr: string };

function cli(args: string[]): Promise<Run> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ["--import", "tsx", join("tools", "sign-opening-report", "cli.ts"), ...args], {
      cwd: repo, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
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
    expect(reported.code).toBe(0);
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
  beforeAll(async () => {
    fake = join(root, "fake-checkout");
    await mkdir(join(fake, "packages", "chem-core", "src"), { recursive: true });
    await mkdir(join(fake, "packages", "cdx-compat", "src"), { recursive: true });
    await mkdir(join(fake, "apps", "desktop", "src-tauri"), { recursive: true });
    await mkdir(join(fake, "apps", "desktop", "src"), { recursive: true });
    await writeFile(join(fake, "apps", "desktop", "src-tauri", "tauri.conf.json"), JSON.stringify({ version: "9.8.7" }));
    await writeFile(join(fake, "packages", "chem-core", "src", "index.ts"), `
export const admitParsedDocument = (document: object) => ({ ...document, admitted: true });
export const serializeDocument = (document: object) => JSON.stringify(document);
`);
    // Its failures quote the file, as a real decoder's might: none of it may be printed.
    await writeFile(join(fake, "apps", "desktop", "src", "documentWorkflow.ts"), `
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
`);
    await writeFile(join(fake, "packages", "cdx-compat", "src", "index.ts"), `
export const openChemDraftPayload = (contents: string) => ({ document: { decodedBy: "fake-cdx", contents }, warnings: [] });
export const importCdx = (bytes: Uint8Array) => ({ document: { decodedBy: "fake-cdx", size: bytes.length }, warnings: [] });
`);
  });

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
    const out = join(root, "counts-out");
    const directory = join(out, "private", "chemdraft");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // In the subset: a + beside a neutral N (no atom has a formal charge).
    await writeFile(join(directory, "aaaaaaaaaaaa.chemdraft"), nativeFile([molecule("m", [N("n", 100, 0)]), plus("s", 110)]), { mode: 0o600 });
    // Not in it: N+ (formal charge) with its + adopted, and an uncovered N+ elsewhere.
    await writeFile(join(directory, "bbbbbbbbbbbb.chemdraft"),
      nativeFile([molecule("m", [N("n", 100, 1, 1)]), plus("s", 110), molecule("k", [N("q", 400, 1, 1)])]), { mode: 0o600 });
    // Not a document: counted as failed, never printed.
    await writeFile(join(directory, "cccccccccccc.chemdraft"), `{"${MARKER}": `, { mode: 0o600 });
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
});
