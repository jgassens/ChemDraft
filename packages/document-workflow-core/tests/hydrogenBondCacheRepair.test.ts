// A file an earlier release edited and saved holds a hydrogen bond (as the dative bond with a note every
// release reads) beside a cache that release derived with the bond as a real one. Reading it repairs that
// cache once, on every path that reads a document, and nothing else.
import { describe, expect, it } from "vitest";
import {
  applyPatch, bondToFileForm, createEmptyDocument, deserializeDocument, moleculeToMolfileV3000, serializeDocument,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  IMPLIED_RADICAL_CACHE_NOT_REFRESHED_CODE, impliedRadicalCacheNotRefreshedWarnings, moleculeSmiles, nativeSingleBondGraphSmiles,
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
    // A stored string that describes the drawing (water and hydroxylamine) is right, and is used. "N.OO" has as many
    // pieces but is ammonia and hydrogen peroxide: this line once expected it to be used, when only pieces were counted.
    expect(await moleculeSmiles({ ...stale, structure: "ON.O" }, 0, [], undefined)).toBe("ON.O");
    expect(await moleculeSmiles({ ...stale, structure: "N.OO" }, 0, [], undefined)).toBe(smiles);
    // A molecule with no hydrogen bond still exports its stored string.
    const control = moleculeById(read, "plain");
    expect(await moleculeSmiles({ ...control, structure: "OC" }, 0, [], undefined)).toBe("OC");
  });

  // An earlier release's chemistry write stores a CTAB, here with the hydrogen bond as its dative type 9.
  const joinedCtab = () => {
    const asDative = { ...stale, bonds: stale.bonds.map(entry => bondToFileForm(entry)) };
    const ctab = moleculeToMolfileV3000(asDative, { fromDocFrame: true }).contents;
    expect(ctab).toMatch(/^M {2}V30 \d+ 9 /m);
    return ctab;
  };
  const withSource = (changes: Partial<MoleculeObject>) => applyPatch(read, { op: "updateObject", objectId: "hb", changes });

  it("repairs a cache whose stored connection table is that release's too: it joins what the bond holds apart", () => {
    const opened = withImpliedRadicalChemistryRederivedOnOpen(withSource({ structureFormat: "molfile-v3000", structure: joinedCtab() }));
    const repaired = moleculeById(opened.document, "hb");
    expect(repaired.structureFormat).toBe("smiles");
    expect(repaired.structure).toBe(today.structure);
    expect(repaired.chemistry).toEqual(today.chemistry);
    expect(opened.warnings).toEqual([]);
  });

  it("refreshes only the record when the stored connection table still holds the pieces", () => {
    const ctab = moleculeToMolfileV3000(today, { fromDocFrame: true }).contents;
    expect(ctab).not.toMatch(/^M {2}V30 \d+ 9 /m);
    const opened = withImpliedRadicalChemistryRederivedOnOpen(withSource({ structureFormat: "molfile-v3000", structure: ctab }));
    const repaired = moleculeById(opened.document, "hb");
    expect(repaired.structureFormat).toBe("molfile-v3000");
    expect(repaired.structure).toBe(ctab);
    expect(repaired.chemistry).toEqual(today.chemistry);
    expect(opened.warnings).toEqual([]);
  });

  it("keeps a right connection table and its atom maps when the hydrogen bond lies inside one piece", () => {
    const raw = drawn("hb", [atom("n", "N", 0), atom("c", "C", 25), atom("o", "O", 50)],
      [bond("nc", "n", "c"), bond("co", "c", "o"), bond("h", "n", "o", "hydrogen")]);
    const earlier = refreshNativeSingleBondGraph(raw, raw.atoms, raw.bonds.map(entry => bondToFileForm(entry)));
    const right = moleculeToMolfileV3000(raw, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
    const mapped = right.replace(/^(M {2}V30 1 N .+ )0$/m, (_match, prefix: string) => `${prefix}7`);
    expect(mapped).not.toBe(right);
    const open = (structure: string) => moleculeById(withImpliedRadicalChemistryRederivedOnOpen(
      documentOf({ ...raw, structureFormat: "molfile-v3000", structure, chemistry: earlier.chemistry })).document, "hb");
    expect(open(mapped)).toMatchObject({ structureFormat: "molfile-v3000", structure: mapped, chemistry: raw.chemistry });
    const joined = moleculeToMolfileV3000({ ...raw, bonds: raw.bonds.map(entry => bondToFileForm(entry)) }, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
    expect(open(joined)).toMatchObject({ structureFormat: "smiles", structure: raw.structure });
  });

  it("keeps a right text with its atom maps, and a right cached copy, beside the earlier record", () => {
    const compatibility = { warnings: [], unknown: { smiles: "O.ON" } };
    const joined = moleculeById(withImpliedRadicalChemistryRederivedOnOpen(withSource({ compatibility })).document, "hb");
    expect(joined).toMatchObject({ structure: today.structure, chemistry: today.chemistry, compatibility });
    const mapped = moleculeById(withImpliedRadicalChemistryRederivedOnOpen(withSource({ structure: "N[OH:7].O", compatibility })).document, "hb");
    expect(mapped).toMatchObject({ structure: "N[OH:7].O", chemistry: today.chemistry, compatibility });
  });

  it("is not blocked by a cached SMILES copy that predates the edit, and the copy follows the repair", () => {
    const copy = { warnings: [], unknown: { smiles: "O.CO" } };
    const opened = withImpliedRadicalChemistryRederivedOnOpen(withSource({ compatibility: copy }));
    const repaired = moleculeById(opened.document, "hb");
    expect(repaired.structure).toBe(today.structure);
    expect(repaired.chemistry?.bondCount).toBe(1);
    expect(repaired.compatibility?.unknown.smiles).toBe(today.structure);
    expect(opened.warnings).toEqual([]);
  });

  // This once kept text and record as saved, with a warning, because the record holds a label the native writer never
  // writes. Release 1.2.5's Validate writes such records; kept, a wrong formula and a joined text outlived the bond.
  it("rebuilds a wrong record and text whatever else the record holds, and warns only of stereo the drawing does not show", () => {
    const document = withSource({ structureFormat: "molfile-v3000", structure: joinedCtab(),
      chemistry: { ...stale.chemistry!, stereochemistry: ["R"] } });
    const opened = withImpliedRadicalChemistryRederivedOnOpen(document);
    expect(moleculeById(opened.document, "hb")).toMatchObject({ structureFormat: "smiles", structure: today.structure, chemistry: today.chemistry });
    const text = "The stored copy of a molecule with a hydrogen bond did not match its drawing and was written again from it. " +
      "Lost with the old copy: stereochemistry the drawing does not show.";
    const warning = { code: IMPLIED_RADICAL_CACHE_NOT_REFRESHED_CODE, message: `ChemDraft document: ${text}`, sourceObjectId: "hb" };
    expect(opened.warnings).toEqual([warning]);
    expect(impliedRadicalCacheNotRefreshedWarnings(document)).toEqual([warning]);
    const pasted: string[] = [];
    withImpliedRadicalChemistryRederived(document, { warningsOut: pasted });
    expect(pasted).toEqual([`Molecule "hb": ${text}`]);
    expect(withImpliedRadicalChemistryRederivedOnOpen(opened.document)).toEqual({ document: opened.document, warnings: [] });
  });

  it("leaves a cache this version wrote alone, whatever it holds", () => {
    const current = documentOf(waterMethanol());
    expect(withImpliedRadicalChemistryRederived(current)).toBe(current);
    const withCtab = applyPatch(current, { op: "updateObject", objectId: "hb", changes: {
      structureFormat: "molfile-v3000", structure: moleculeToMolfileV3000(waterMethanol(), { fromDocFrame: true }).contents } });
    expect(withImpliedRadicalChemistryRederivedOnOpen(withCtab)).toEqual({ document: withCtab, warnings: [] });
  });
});

describe("a stored SMILES beside a hydrogen bond, with no structure engine", () => {
  // Fluoro-chloro-bromomethane with a water hydrogen-bonded to its fluorine: the stereo lives only in the string.
  const atoms = [atom("c", "C", 100), atom("f", "F", 125), atom("l", "Cl", 150), atom("b", "Br", 175), atom("w", "O", 200)];
  const bonds = [bond("1", "c", "f"), bond("2", "c", "l"), bond("3", "c", "b"), bond("h", "f", "w", "hydrogen")];
  const molecule = () => ({ ...drawn("ster", atoms, bonds), structure: "F[C@H](Cl)Br.O" });

  const dropped = (warnings: { code: string }[]) => warnings.filter(warning => warning.code === "export.smiles_stereo_dropped").length;

  it("is used when it describes the drawing: its stereo stays, and no loss is reported", async () => {
    const warnings: Parameters<typeof moleculeSmiles>[2] = [];
    const recorded = { ...molecule(), chemistry: { ...molecule().chemistry!, stereochemistry: ["R"] } };
    expect(await moleculeSmiles(recorded, 0, warnings, undefined)).toBe("F[C@H](Cl)Br.O");
    expect(dropped(warnings)).toBe(0);
  });

  it("reports the loss when the string used states no stereo, or the string not used did", async () => {
    const silent: Parameters<typeof moleculeSmiles>[2] = [], stale: Parameters<typeof moleculeSmiles>[2] = [];
    await moleculeSmiles({ ...molecule(), structure: "FC(Cl)Br.O", chemistry: { ...molecule().chemistry!, stereochemistry: ["R"] } }, 0, silent, undefined);
    await moleculeSmiles({ ...molecule(), structure: "F(O)[C@H](Cl)Br" }, 0, stale, undefined);
    expect([dropped(silent), dropped(stale)]).toEqual([1, 1]);
  });

  it("is not used when it joins the pieces, as an earlier release wrote it", async () => {
    const smiles = await moleculeSmiles({ ...molecule(), structure: "F(O)[C@H](Cl)Br" }, 0, [], undefined);
    expect(smiles).toContain(".");
  });

  // Counting pieces could not tell here, so a right string was refused and its stereo lost; the drawing itself tells.
  it("is used when it describes the drawing, also with the hydrogen bond inside one piece", async () => {
    const inside = [...bonds.slice(0, 3), bond("h2", "f", "l", "hydrogen")];
    const same = { ...drawn("inside", atoms, inside), structure: "F[C@H](Cl)Br.O" };
    expect(await moleculeSmiles(same, 0, [], undefined)).toBe("F[C@H](Cl)Br.O");
    expect(await moleculeSmiles({ ...same, structure: "F1[C@H](Cl1)Br.O" }, 0, [], undefined)).toBe(nativeSingleBondGraphSmiles(atoms, inside));
  });

  it("is not used when a ring closure crosses its dot: O1.O1CC is one molecule, ethyl hydroperoxide", async () => {
    const ethanol = drawn("eth", [atom("c", "C", 100), atom("m", "C", 125), atom("o", "O", 150), atom("w", "O", 180)],
      [bond("1", "c", "m"), bond("2", "m", "o"), bond("h", "o", "w", "hydrogen")]);
    expect(await moleculeSmiles({ ...ethanol, structure: "O1.O1CC" }, 0, [], undefined)).toBe(ethanol.structure);
  });
});
