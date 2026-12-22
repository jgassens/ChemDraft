// A file an earlier release edited and saved holds a hydrogen bond (as the dative bond with a note every
// release reads) beside a cache that release derived with the bond as a real one. Reading it repairs that
// cache once, on every path that reads a document, and nothing else.
import { describe, expect, it } from "vitest";
import {
  applyPatch, bondToFileForm, createEmptyDocument, deserializeDocument, moleculeToMolfileV3000, serializeDocument,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  hydrogenBondCacheNotRefreshedText, impliedRadicalCacheNotRefreshedWarnings, moleculeSmiles, nativeSingleBondGraphSmiles,
  rederiveImpliedRadicalChemistryOf, refreshNativeSingleBondGraph, withImpliedRadicalChemistryRederived,
  withImpliedRadicalChemistryRederivedOnOpen
} from "../src/index";

const atom = (id: string, element: string, x: number) => ({ id, element, x, y: 100, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });

/** A molecule as this version derives it after an edit. */
function drawn(id: string, atoms: MoleculeObject["atoms"], bonds: MoleculeBond[]): MoleculeObject {
  const empty: MoleculeObject = { id, type: "molecule", x: 0, y: 0, width: 100, height: 20, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds };
  return refreshNativeSingleBondGraph(empty, atoms, bonds);
}

// Water hydrogen-bonded to methanol; beside it, a molecule with no hydrogen bond and a dative bond.
const waterMethanol = () => drawn("hb", [atom("w", "O", 0), atom("o", "O", 30), atom("c", "C", 55)],
  [bond("h", "w", "o", "hydrogen"), bond("co", "o", "c")]);
const plain = () => drawn("plain", [atom("p1", "C", 200), atom("p2", "O", 225)], [bond("p", "p1", "p2")]);
const dative = () => drawn("dative", [atom("n", "N", 300), atom("b", "B", 325)], [bond("d", "n", "b", "single", { bondStyle: "dashed" })]);

function documentOf(...molecules: MoleculeObject[]): ChemDraftDocument {
  let document = createEmptyDocument({ title: "Hydrogen bond reread" });
  for (const object of molecules) document = applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
  return document;
}

/**
 * The file as release 1.2.5 saves it after an edit to the hydrogen-bonded molecule (its methanol C
 * typed as N): that release reads the file's hydrogen bond as the dative bond the file holds and
 * re-derives the molecule's cache with it as a real bond. Its native writer is this version's for
 * any graph without a hydrogen bond (since v1.2.5 the derivation only learned to leave hydrogen bonds
 * out), so the record is this writer's derivation of the file-form graph. Everything else is saved
 * as read, the header and the note's declaration included.
 */
function savedByRelease125(): string {
  const raw = JSON.parse(serializeDocument(documentOf(waterMethanol(), plain(), dative())));
  const stored = raw.pages[0].objects.find((object: MoleculeObject) => object.id === "hb");
  expect(stored.bonds[0]).toMatchObject({ order: "single", display: { bondStyle: "dashed", interaction: "hydrogen" } });
  stored.atoms = stored.atoms.map((entry: MoleculeObject["atoms"][number]) => entry.id === "c" ? { ...entry, element: "N" } : entry);
  const edited = refreshNativeSingleBondGraph(stored, stored.atoms, stored.bonds);
  stored.structureFormat = edited.structureFormat;
  stored.structure = edited.structure;
  stored.chemistry = edited.chemistry;
  return JSON.stringify(raw);
}

const moleculeById = (document: ChemDraftDocument, id: string) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id)!;

describe("a hydrogen bond whose cache an earlier release derived as a real bond", () => {
  const read = deserializeDocument(savedByRelease125());
  const stale = moleculeById(read, "hb");
  const today = refreshNativeSingleBondGraph(stale, stale.atoms, stale.bonds);

  it("reads with the hydrogen bond and the earlier release's joined cache", () => {
    expect(stale.bonds.find(entry => entry.id === "h")?.order).toBe("hydrogen");
    expect(stale.structure).not.toContain(".");
    expect(stale.chemistry?.bondCount).toBe(2);
    expect(today.structure).toContain(".");
    expect(today.chemistry?.bondCount).toBe(1);
  });

  it("is repaired on open and restore (the desktop commit), with no open warning", () => {
    const opened = withImpliedRadicalChemistryRederived(read);
    const repaired = moleculeById(opened, "hb");
    expect(repaired.structure).toBe(today.structure);
    expect(repaired.chemistry).toEqual(today.chemistry);
    expect(repaired.atoms).toBe(stale.atoms);
    expect(repaired.bonds).toBe(stale.bonds);
    expect(impliedRadicalCacheNotRefreshedWarnings(read)).toEqual([]);
    // Molecules without a hydrogen bond are not touched; a second pass changes nothing.
    expect(moleculeById(opened, "plain")).toBe(moleculeById(read, "plain"));
    expect(moleculeById(opened, "dative")).toBe(moleculeById(read, "dative"));
    expect(withImpliedRadicalChemistryRederived(opened)).toBe(opened);
  });

  it("is repaired by the headless loader's open pass, and by a paste or plugin insert of the molecule", () => {
    const { document, warnings } = withImpliedRadicalChemistryRederivedOnOpen(read);
    expect(warnings).toEqual([]);
    expect(moleculeById(document, "hb").structure).toBe(today.structure);
    const inserted = rederiveImpliedRadicalChemistryOf(read, [{ pageId: read.pages[0]!.id, objectId: "hb" }]);
    expect(inserted.declined).toEqual([]);
    expect(moleculeById(inserted.document, "hb").chemistry?.bondCount).toBe(1);
  });

  it("is never exported from its stale string when the engine is unavailable", async () => {
    const warnings: Parameters<typeof moleculeSmiles>[2] = [];
    const smiles = await moleculeSmiles(stale, 0, warnings, undefined);
    expect(smiles).toBe(nativeSingleBondGraphSmiles(stale.atoms, stale.bonds));
    expect(smiles).toContain(".");
    // A molecule with no hydrogen bond still exports its stored string.
    const control = moleculeById(read, "plain");
    expect(await moleculeSmiles({ ...control, structure: "OC" }, 0, [], undefined)).toBe("OC");
  });

  it("keeps a cache it cannot rebuild exactly as saved, and says so", () => {
    // An earlier release's chemistry write stores a CTAB, here with the hydrogen bond as its dative type 9.
    const asDative = { ...stale, bonds: stale.bonds.map(entry => bondToFileForm(entry)) };
    const ctab = moleculeToMolfileV3000(asDative, { fromDocFrame: true }).contents;
    expect(ctab).toMatch(/^M {2}V30 \d+ 9 /m);
    const kept = { ...stale, structureFormat: "molfile-v3000" as const, structure: ctab };
    const document = applyPatch(read, { op: "updateObject", objectId: "hb", changes: { structureFormat: kept.structureFormat, structure: ctab } });
    const opened = withImpliedRadicalChemistryRederivedOnOpen(document);
    expect(moleculeById(opened.document, "hb").structure).toBe(ctab);
    expect(opened.warnings).toEqual([expect.objectContaining({ sourceObjectId: "hb", message: `ChemDraft document: ${hydrogenBondCacheNotRefreshedText()}` })]);
    expect(impliedRadicalCacheNotRefreshedWarnings(document).map(warning => warning.sourceObjectId)).toEqual(["hb"]);
  });

  it("leaves a cache this version wrote alone, whatever it holds", () => {
    const current = documentOf(waterMethanol());
    expect(withImpliedRadicalChemistryRederived(current)).toBe(current);
    const withCtab = applyPatch(current, { op: "updateObject", objectId: "hb", changes: {
      structureFormat: "molfile-v3000", structure: moleculeToMolfileV3000(waterMethanol(), { fromDocFrame: true }).contents } });
    expect(withImpliedRadicalChemistryRederivedOnOpen(withCtab)).toEqual({ document: withCtab, warnings: [] });
  });
});
