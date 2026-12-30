// The render check reads a drawing with diagnostics through the same chemical writer as its normal path, so a typed
// "Ac" bonded to a carbon is acetyl there too, never actinium; an atom whose element is actinium stays actinium.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeMoleculeExportWarnings, nativeSingleBondGraphMetadata, refreshNativeSingleBondGraph } from "@chemdraft/document-workflow-core";
import * as identifiers from "@chemdraft/rdkit-adapter/identifiers";
import type { CliIo } from "../output";
import { currentMoleculeChemicalMolfile } from "../document";
import { renderCheckCanReadDiagnosedMolecule, runRenderDocumentCommand } from "./renderDocument";

let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "chemdraft-label-reading-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

/**
 * Foo–CH2–X, "Foo" typed text that is no element or group: a diagnosed drawing (the label is badged and written as a warned
 * dummy atom), so the render check's fallback reads it before the identity pass. X is the typed label "Ac", or the element
 * actinium.
 */
function diagnosed(typed: boolean): { document: ChemDraftDocument; molecule: MoleculeObject } {
  const atoms: MoleculeAtom[] = [
    { id: "o", element: "Foo", x: 60, y: 100, formalCharge: 0, labelLiteral: true },
    { id: "c", element: "C", x: 100, y: 100, formalCharge: 0 },
    { id: "x", element: "Ac", x: 140, y: 100, formalCharge: 0, ...(typed ? { labelLiteral: true } : {}) }
  ];
  const bonds = [{ id: "oc", fromAtomId: "o", toAtomId: "c", order: "single" as const },
    { id: "cx", fromAtomId: "c", toAtomId: "x", order: "single" as const }];
  const base: MoleculeObject = { id: "mol", type: "molecule", x: 100, y: 100, width: 100, height: 40, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  const molecule = refreshNativeSingleBondGraph(base, atoms, bonds) as MoleculeObject;
  return { molecule, document: applyPatch(createEmptyDocument({ title: "Ac", now: "2026-12-29T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: molecule }) };
}

/** The V2000 element symbols of every molfile the engine is given while `run` runs. */
async function engineSymbols<T>(run: () => Promise<T>): Promise<{ result: T; symbols: string[][] }> {
  const compute = identifiers.computeStructureIdentifiers;
  const symbols: string[][] = [];
  const spy = vi.spyOn(identifiers, "computeStructureIdentifiers").mockImplementation(async (input, options) => {
    const lines = input.split(/\r?\n/), count = Number(lines[3]?.slice(0, 3));
    if (/V2000/.test(lines[3] ?? "")) symbols.push(lines.slice(4, 4 + count).map((line) => line.slice(31, 34).trim()));
    return compute(input, options);
  });
  try {
    return { result: await run(), symbols };
  } finally {
    spy.mockRestore();
  }
}

async function renderCheck(document: ChemDraftDocument, name: string, options: string[] = []) {
  const input = join(directory, `${name}.json`), lines: string[] = [];
  await writeFile(input, JSON.stringify(document));
  const io: CliIo = { stdout: (line) => lines.push(line), stderr: () => {} };
  const code = await runRenderDocumentCommand(["--document", input, "--out", join(directory, `${name}.svg`), ...options], io);
  return { code, result: JSON.parse(lines[0]!) as { ok: boolean; molecules: { canonicalSmiles: string | null; chemistryStatus?: string }[];
    warnings: string[] } };
}

describe("the render check of a diagnosed drawing", () => {
  it("has a diagnostic, so the fallback runs", () => {
    for (const typed of [true, false]) expect(nativeMoleculeExportWarnings(diagnosed(typed).molecule).length).toBeGreaterThan(0);
  });

  it("reads a typed Ac as acetyl in its fallback: the engine is given acetyl's atoms, never actinium", async () => {
    const { molecule } = diagnosed(true);
    const { result: readable, symbols } = await engineSymbols(() => renderCheckCanReadDiagnosedMolecule(molecule));
    expect(readable).toBe(true);
    // The dummy, CH2, the label's own atom as acetyl's carbonyl carbon, then acetyl's CH3 and O in whatever order.
    expect(symbols).toHaveLength(1);
    expect(symbols[0]!.slice(1, 3)).toEqual(["C", "C"]);
    expect(symbols[0]!.slice(1).sort()).toEqual(["C", "C", "C", "O"]);
  });

  it("reports the same acetyl the identity pass reads, and gives the engine no actinium at any step", async () => {
    const { result: { code, result }, symbols } = await engineSymbols(() => renderCheck(diagnosed(true).document, "typed-ac"));
    expect(code).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.molecules[0]!.canonicalSmiles).toBe("*CC(C)=O");
    expect(symbols.length).toBeGreaterThan(1);
    expect(symbols.flat()).not.toContain("Ac");
  }, 30_000);

  it("keeps an atom whose element is actinium as actinium, in the fallback and in the report", async () => {
    const { molecule, document } = diagnosed(false);
    const { result: readable, symbols } = await engineSymbols(() => renderCheckCanReadDiagnosedMolecule(molecule));
    expect(readable).toBe(true);
    expect(symbols.map((written) => written.slice(1))).toEqual([["C", "Ac"]]);
    const { code, result } = await renderCheck(document, "element-ac");
    expect(code).toBe(0);
    expect(result.molecules[0]!.canonicalSmiles).toBe("*[CH2][Ac]");
  }, 30_000);
});

/** A literal label that names its hydrogens and carries a radical, bonded to a typed Ac or a plain carbon. */
function radicalLabel(label: string, partner: "Ac" | "C" = "Ac", options: { order?: "single" | "unknown"; labelRadicals?: number;
  partnerRadicals?: number } = {}): { document: ChemDraftDocument; molecule: MoleculeObject } {
  const atoms: MoleculeAtom[] = [
    { id: "r", element: label, x: 60, y: 100, formalCharge: 0, labelLiteral: true, markRadicals: options.labelRadicals ?? 1 },
    { id: "x", element: partner, x: 100, y: 100, formalCharge: 0, ...(partner === "Ac" ? { labelLiteral: true } : {}),
      ...(options.partnerRadicals ? { markRadicals: options.partnerRadicals } : {}) }
  ];
  const bonds = [{ id: "r-x", fromAtomId: "r", toAtomId: "x", order: options.order ?? "single" as const }];
  const base: MoleculeObject = { id: "mol", type: "molecule", x: 100, y: 100, width: 60, height: 40, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  const molecule = refreshNativeSingleBondGraph(base, atoms, bonds) as MoleculeObject;
  return { molecule, document: applyPatch(createEmptyDocument({ title: "Ac", now: "2026-12-29T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: molecule }) };
}

describe("a label that spells its hydrogens and carries a radical, in the CLI identity path", () => {
  it.each(["CH2", "CH3"])("writes %s as the placeholder Copy As writes, and says why", (label) => {
    const warnings: string[] = [];
    const { contents } = currentMoleculeChemicalMolfile(radicalLabel(label).molecule, warnings);
    // The label's atom is the dummy "*", as in Copy As MOL.
    expect(contents.split("\n")[4]!.slice(31, 34).trim()).toBe("*");
    expect(warnings.join(" ")).toContain("radical electrons");
  });

  // A valid drawing whose chemistry cannot be checked: written all the same, unverified, never with a SMILES.
  it.each([["a typed Ac", "Ac", "fit"], ["a typed Ac", "Ac", "document"], ["a plain carbon", "C", "fit"],
    ["a plain carbon", "C", "document"]] as const)(
    "writes a valid CH2 radical beside %s (%s, --style %s) as unverified, naming the atom", async (_name, partner, style) => {
      const { molecule, document } = radicalLabel("CH2", partner);
      expect(nativeMoleculeExportWarnings(molecule)).toEqual([]);
      const { code, result } = await renderCheck(document, `radical-CH2-${partner}-${style}`, ["--style", style]);
      expect([code, result.ok], JSON.stringify(result)).toEqual([0, true]);
      expect(result.molecules[0]).toMatchObject({ canonicalSmiles: null, chemistryStatus: "unverified", stereoCenters: null,
        unspecifiedStereoCenters: null, unspecifiedDoubleBonds: null });
      expect(result.warnings.join(" ")).toContain("atom r has a label naming its hydrogens beside radical electrons");
      expect(await readFile(join(directory, `radical-CH2-${partner}-${style}.svg`), "utf8")).toContain("<svg");
    }, 30_000);

  // Nothing else says this drawing is wrong, and "CH3" cannot also carry two radicals: refused, as ever.
  it("refuses a lone CH3 carrying two radicals, whose stated hydrogens cannot be so", async () => {
    const lone: MoleculeObject = { ...radicalLabel("CH3").molecule, structureFormat: "molfile-v2000", structure: "", chemistry: undefined,
      atoms: [{ id: "r", element: "CH3", x: 60, y: 100, formalCharge: 0, markRadicals: 2 }], bonds: [] };
    expect(nativeMoleculeExportWarnings(lone)).toEqual([]);
    const document = applyPatch(createEmptyDocument({ title: "lone", now: "2026-12-29T00:00:00.000Z" }),
      { op: "addObject", pageId: "page_001", object: lone });
    const { code, result } = await renderCheck(document, "radical-lone-CH3");
    expect([code, result.ok]).toEqual([1, false]);
    expect(JSON.stringify(result)).toContain("Atom r (CH3)");
  }, 30_000);

  // The refusal is only for a drawing nothing else has flagged. A typed one is already flagged, so it is written unverified.
  it("writes a CH3 carrying two radicals beside a typed Ac as unverified, since that drawing is already flagged", async () => {
    const { molecule, document } = radicalLabel("CH3", "Ac", { labelRadicals: 2 });
    expect(nativeMoleculeExportWarnings(molecule).length).toBeGreaterThan(0);
    const { code, result } = await renderCheck(document, "radical-CH3-typed-Ac");
    expect([code, result.ok], JSON.stringify(result)).toEqual([0, true]);
    expect(result.molecules[0]).toMatchObject({ canonicalSmiles: null, chemistryStatus: "unverified" });
  }, 30_000);

  // A higher valence completes these (P(V), S(IV)): the app's own literal-label check accepts them, so no diagnostic is
  // raised, and the render check must not take the lower valence the derived hydrogen count assumes for a refusal.
  it.each(["PH3", "SH2"])("writes a valid higher-valence %s radical beside a typed Ac as unverified", async (label) => {
    const { molecule, document } = radicalLabel(label);
    expect(nativeMoleculeExportWarnings(molecule)).toEqual([]);
    const { code, result } = await renderCheck(document, `radical-${label}`);
    expect([code, result.ok], JSON.stringify(result)).toEqual([0, true]);
    expect(result.molecules[0]).toMatchObject({ canonicalSmiles: null, chemistryStatus: "unverified" });
    expect(result.warnings.join(" ")).toContain("atom r has a label naming its hydrogens beside radical electrons");
  }, 30_000);

  it.each(["CH2", "CH3"])("keeps the refusal of a bond of unknown order beside a radical %s", async (label) => {
    const { code, result } = await renderCheck(radicalLabel(label, "Ac", { order: "unknown" }).document, `radical-unknown-${label}`);
    expect([code, result.ok]).toEqual([1, false]);
    expect(JSON.stringify(result)).toContain("r-x has an unknown bond order");
  }, 30_000);

  it.each([["the label's own atom", { labelRadicals: 3 }], ["another atom", { partnerRadicals: 3 }]] as const)(
    "keeps the refusal of three radical electrons on %s", async (name, options) => {
      const { code, result } = await renderCheck(radicalLabel("CH2", "C", options).document, `radical-three-${name.length}`);
      expect([code, result.ok]).toEqual([1, false]);
      expect(JSON.stringify(result)).toContain("has 3 radical electrons; MDL radical codes cannot represent this count");
    }, 30_000);

  it("writes the diagnosed drawing beside CH3 but reports no SMILES, and says why", async () => {
    const { code, result } = await renderCheck(radicalLabel("CH3").document, "radical-CH3");
    expect([code, result.ok]).toEqual([0, true]);
    // Never closed-shell acetone read past the label.
    expect(result.molecules[0]).toMatchObject({ canonicalSmiles: null, chemistryStatus: "unverified", stereoCenters: null });
    expect(result.warnings.join(" ")).toContain("radical electrons");
  }, 30_000);
});

/**
 * A neutral oxygen with four bonds (F, Cl and a double bond) at the head of a chain of carbons each bearing a typed Ts:
 * 177 drawn atoms, and past V2000's 999 bonds once every Ts is written out.
 */
function oversizedDiagnosed(bondOrder: "single" | "unknown" = "single"): { document: ChemDraftDocument; molecule: MoleculeObject } {
  const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
    ({ id, element, x, y, formalCharge: 0, ...extra });
  const atoms = [atom("c1", "O", 100, 200), atom("f", "F", 83, 170), atom("cl", "Cl", 83, 230), atom("c2", "C", 134, 200),
    atom("c3", "C", 168, 200), atom("br", "Br", 185, 170)];
  const bonds: MoleculeObject["bonds"] = [{ id: "c1-f", fromAtomId: "c1", toAtomId: "f", order: "single" },
    { id: "c1-cl", fromAtomId: "c1", toAtomId: "cl", order: "single" }, { id: "c1-c2", fromAtomId: "c1", toAtomId: "c2", order: "double" },
    { id: "c2-c3", fromAtomId: "c2", toAtomId: "c3", order: "double" }, { id: "c3-br", fromAtomId: "c3", toAtomId: "br", order: bondOrder }];
  for (let link = 0; link <= 85; link += 1) {
    const x = 185 + 30 * link, y = link % 2 ? 200 : 230;
    atoms.push(atom(`k${link}`, "C", x, y));
    bonds.push({ id: `k${link}-before`, fromAtomId: link ? `k${link - 1}` : "c3", toAtomId: `k${link}`, order: "single" });
    if (link === 0) continue;
    atoms.push(atom(`t${link}`, "Ts", x, y + (link % 2 ? -34 : 34), { labelLiteral: true }));
    bonds.push({ id: `k${link}-t`, fromAtomId: `k${link}`, toAtomId: `t${link}`, order: "single" });
  }
  const molecule: MoleculeObject = { id: "mol", type: "molecule", x: 80, y: 160, width: 2700, height: 110, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  return { molecule, document: applyPatch(createEmptyDocument({ title: "large", now: "2026-12-29T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: molecule }) };
}

describe("a diagnosed drawing too large to write out for the check", () => {
  it("is still exported, unverified, with its valence warning", async () => {
    const { code, result } = await renderCheck(oversizedDiagnosed().document, "oversized");
    expect([code, result.ok]).toEqual([0, true]);
    expect(result.molecules[0]).toMatchObject({ canonicalSmiles: null, chemistryStatus: "unverified", stereoCenters: null });
    expect(result.warnings.join(" ")).toContain("O1 has unsupported valence 4");
    expect(result.warnings.join(" ")).toContain("999");
  }, 60_000);

  it("keeps the refusal of a bond of unknown order", async () => {
    const { code, result } = await renderCheck(oversizedDiagnosed("unknown").document, "oversized-unknown");
    expect([code, result.ok]).toEqual([1, false]);
    expect(JSON.stringify(result)).toContain("c3-br has an unknown bond order");
  }, 60_000);
});

describe("the three surfaces that promise unverified output for a radical spelled label", () => {
  const root = join(__dirname, "../../../..");
  const surfaces = ["packages/chemdraft-cli/README.md", "packages/chemdraft-mcp/README.md", "skills/chemdraft/references/files.md"];
  // Each states the deliberate refusals beside the promise, so no reader takes "unverified output" for "never refused".
  it.each(surfaces)("%s states the refusals the render check keeps", async (path) => {
    const text = (await readFile(join(root, path), "utf8")).replace(/\s+/g, " ");
    const promise = text.indexOf("export.smiles_radical_loss");
    expect(promise).toBeGreaterThan(-1);
    const stated = text.slice(promise, promise + 900);
    expect(stated).toMatch(/hydrogen count the label cannot have/);
    expect(stated).toMatch(/only when nothing else has flagged the drawing/);
    expect(stated).toMatch(/typed label is written unverified/);
    expect(stated).not.toMatch(/Three cases are still refused, with no output/);
    expect(stated).toMatch(/lone "CH3" with two radical electrons/);
    expect(stated).toMatch(/bond of unknown order/);
    expect(stated).toMatch(/more than two radical electrons/);
  });
});
