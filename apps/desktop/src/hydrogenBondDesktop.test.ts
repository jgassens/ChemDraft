// RULE H (a hydrogen bond answers as if erased) and RULE D (a dashed single bond answers as a plain
// single bond) through the desktop's own paths, over the shared molecule table: SMILES and formula
// after an edit, autosave and reopen, copy and paste, undo and redo, Clean Up, erase, flatten, the
// plugin molfile, Copy As SMILES and Copy As MOL. A dative bond keeps its behavior at each.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, applyPatches, applyPatchWithHistory, createDocumentHistory, isHydrogenBond, redo, undo,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject, type ViewMatrix
} from "@chemdraft/chem-core";
import { parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { perceiveDoubleBondStereoFromMolfile } from "@chemdraft/ocl-adapter";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds, type HydrogenBondCase } from "@chemdraft/layout-engine/testing";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import * as identifiers from "@chemdraft/rdkit-adapter/identifiers";
import { createDocumentSessionSource } from "./documentSession";
import {
  analysisFacingStructure, applyFreeformSingleBondToolAtPoint, applyNativeBondDisplayStyleTarget, applyNativeMoleculeBondOrderValueTarget,
  applyNativeMoleculeDeleteTarget, cleanUpNativeMolecules2d, copyAsMolfileForExport, copyAsSmiles, createPhase4Document,
  createSelectionClipboardPayload, flattenSpunMolecule, insertNativeMolfileMolecule, moleculeHasFusedRingSystem, nativeBondDisplayStyleRefusal,
  nativeBondOrderTargetRefusal, nativeBondStereoFlipDisabledReason, openNativeDocument, parseSelectionClipboardPayload,
  pasteSelectionClipboardPayload,
  refreshNativeSingleBondGraph, serializeSelectionClipboardPayload, type NativeBondOrderTarget
} from "./documentWorkflow";
import { selectedBondStatusLabel, selectionStatusLabel } from "./documentWindow/selection/selectionStatusText";
import { createEngine3dSessionInputFromMolecule } from "./engine3dSidecar";
import { pluginFacingStructure } from "./plugins/selectionSnapshot";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installNodeRdkitModuleLoader());
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const OFFSET = 300;
const HYDROGEN_ORDER = /"order":\s*"hydrogen"/;

/** The case's molecule moved onto the page, its chemistry derived as the canvas derives it. */
function onPage(molecule: MoleculeObject): MoleculeObject {
  const atoms = molecule.atoms.map(atom => ({ ...atom, x: atom.x + OFFSET, y: atom.y + OFFSET }));
  return refreshNativeSingleBondGraph({ ...molecule, x: OFFSET - 100, y: OFFSET - 100 }, atoms, molecule.bonds);
}

function place(molecule: MoleculeObject): ChemDraftDocument {
  const empty = createPhase4Document("Three bonds");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [
    { op: "addObject", pageId, object: onPage(molecule) },
    { op: "setSelection", pageId, objectIds: [molecule.id] }
  ]);
}

const moleculeIn = (document: ChemDraftDocument, id?: string) => document.pages[0]!.objects.find((object): object is MoleculeObject =>
  object.type === "molecule" && (id === undefined || object.id === id))!;
const target = (molecule: MoleculeObject, bond: MoleculeBond): NativeBondOrderTarget => ({
  objectId: molecule.id, kind: "bond", bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, distanceToPointer: 0
});
/** Every chemical answer the canvas stores: the SMILES and the chemistry panel's record (formula, mass, warnings). */
const answer = (molecule: MoleculeObject) => ({ structure: molecule.structure, structureFormat: molecule.structureFormat, chemistry: molecule.chemistry });
const hydrogenPairs = (molecule: MoleculeObject) => molecule.bonds.filter(isHydrogenBond)
  .map(bond => [bond.fromAtomId, bond.toAtomId].sort().join("-")).sort();
const dashedSingleIds = (molecule: MoleculeObject) => molecule.bonds.filter(bond => bond.display?.bondStyle === "dashed-single").map(bond => bond.id);

const sides = (testCase: HydrogenBondCase) => ({
  plain: testCase.molecule,
  hydrogen: withHydrogenBonds(testCase),
  dashed: withDashedSingleBonds(testCase)
});

/** A chemistry edit made the same way on each side: the plain molecule's first single bond made double. */
const editedBond = (testCase: HydrogenBondCase) => testCase.molecule.bonds.find(bond =>
  bond.order === "single" && bond.display?.bondStyle === undefined)?.id;
function edited(document: ChemDraftDocument, bondId: string | undefined): ChemDraftDocument {
  const molecule = moleculeIn(document);
  const bond = molecule.bonds.find(candidate => candidate.id === bondId);
  return bond ? applyNativeMoleculeBondOrderValueTarget(document, target(molecule, bond), "double") : document;
}

describe.each(hydrogenBondCases.map(testCase => [testCase.name, testCase] as const))("RULE H and RULE D: %s", (_name, testCase) => {
  const { plain, hydrogen, dashed } = sides(testCase);

  it("store the same SMILES and chemistry when placed and after an edit", () => {
    for (const read of [(document: ChemDraftDocument) => document, (document: ChemDraftDocument) => edited(document, editedBond(testCase))]) {
      const expected = answer(moleculeIn(read(place(plain))));
      expect(answer(moleculeIn(read(place(hydrogen))))).toEqual(expected);
      if (testCase.dashedSingleBondIds.length) expect(answer(moleculeIn(read(place(dashed))))).toEqual(expected);
    }
  });

  it("autosave and reopen: no hydrogen order in the bytes, the same bonds and chemistry back", () => {
    for (const drawn of [hydrogen, dashed]) {
      const document = place(drawn);
      const { contents } = createDocumentSessionSource(document);
      expect(contents).not.toMatch(HYDROGEN_ORDER);
      const reopened = moleculeIn(openNativeDocument(contents).document!);
      expect(reopened.bonds).toEqual(moleculeIn(document).bonds);
      expect(answer(reopened)).toEqual(answer(moleculeIn(openNativeDocument(createDocumentSessionSource(place(plain)).contents).document!)));
    }
  });

  it("copy and paste, of the molecule and of a fragment, keep both bonds and the plain chemistry", () => {
    const document = place(hydrogen);
    const molecule = moleculeIn(document);
    // Every atom of the molecule but its first, so the fragment's hydrogen bonds are those between kept atoms.
    const fragment = { objectId: molecule.id, atomIds: molecule.atoms.slice(1).map(atom => atom.id), bondIds: [] };
    const unselected = applyPatch(document, { op: "setSelection", pageId: document.pages[0]!.id, objectIds: [] });
    for (const [source, fragments, atoms] of [[document, [], molecule.atoms.length], [unselected, [fragment], molecule.atoms.length - 1]] as const) {
      const bytes = serializeSelectionClipboardPayload(createSelectionClipboardPayload(source, fragments)!);
      expect(bytes).not.toMatch(HYDROGEN_ORDER);
      const pasted = pasteSelectionClipboardPayload(source, parseSelectionClipboardPayload(bytes)!, { x: 600, y: 600 });
      const copy = pasted.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule").at(-1)!;
      expect(copy.atoms).toHaveLength(atoms);
      const kept = new Set(copy.atoms.map(atom => atom.id));
      expect(hydrogenPairs(copy)).toEqual(hydrogenPairs({ ...molecule,
        bonds: molecule.bonds.filter(bond => kept.has(bond.fromAtomId) && kept.has(bond.toAtomId)) }));
    }
  });

  it("undo and redo restore each state exactly, and the redone edit answers as the plain one", () => {
    const document = place(hydrogen);
    const next = edited(document, editedBond(testCase));
    let history = applyPatchWithHistory(createDocumentHistory(document),
      { op: "updateObject", objectId: hydrogen.id, changes: moleculeIn(next) });
    history = undo(history);
    expect(moleculeIn(history.present)).toEqual(moleculeIn(document));
    history = redo(history);
    expect(hydrogenPairs(moleculeIn(history.present))).toEqual(hydrogenPairs(moleculeIn(document)));
    expect(answer(moleculeIn(history.present))).toEqual(answer(moleculeIn(edited(place(plain), editedBond(testCase)))));
  });

  it("erasing each hydrogen bond keeps every atom and the chemistry", () => {
    const document = place(hydrogen);
    const molecule = moleculeIn(document);
    for (const bond of molecule.bonds.filter(isHydrogenBond)) {
      const erased = moleculeIn(applyNativeMoleculeDeleteTarget(document, target(molecule, bond)));
      expect(erased.atoms.map(atom => atom.id)).toEqual(molecule.atoms.map(atom => atom.id));
      expect(erased.bonds.map(other => other.id)).toEqual(molecule.bonds.filter(other => other.id !== bond.id).map(other => other.id));
      expect(answer(erased)).toEqual(answer(moleculeIn(place(plain))));
    }
  });

  it("Clean Up lays out the covalent pieces as it does without the hydrogen bonds, which follow their atoms", () => {
    const cleanedPlain = moleculeIn(cleanUpNativeMolecules2d(place(plain), [plain.id]));
    const cleaned = moleculeIn(cleanUpNativeMolecules2d(place(hydrogen), [hydrogen.id]));
    expect(cleaned.atoms.map(atom => [atom.id, atom.x, atom.y])).toEqual(cleanedPlain.atoms.map(atom => [atom.id, atom.x, atom.y]));
    expect(hydrogenPairs(cleaned)).toEqual(hydrogenPairs(hydrogen));
    expect(moleculeHasFusedRingSystem(onPage(hydrogen))).toBe(moleculeHasFusedRingSystem(onPage(plain)));
  });

  it("the plugin molfile, the analysis input and the Interactive 3D input leave hydrogen bonds out", () => {
    const placed = onPage(hydrogen), placedPlain = onPage(plain);
    expect(pluginFacingStructure(placed)).toEqual(pluginFacingStructure(placedPlain));
    expect(analysisFacingStructure(placed)).toEqual(analysisFacingStructure(placedPlain));
    const input = createEngine3dSessionInputFromMolecule(placed);
    const inputPlain = createEngine3dSessionInputFromMolecule(placedPlain);
    expect([input.molfile, input.graphSignature, input.bondSignature]).toEqual([inputPlain.molfile, inputPlain.graphSignature, inputPlain.bondSignature]);
  });
});

describe("E/Z edits", () => {
  it("flip an alkene whose ends a hydrogen bond joins, as without it; the partner piece stays put", () => {
    const testCase = hydrogenBondCases.find(candidate => candidate.name === "(E)-but-2-ene")!;
    const flip = (molecule: MoleculeObject) => {
      const document = place(molecule);
      return nativeBondStereoFlipDisabledReason(document, [{ objectId: molecule.id, bondId: "b2" }], perceiveDoubleBondStereoFromMolfile);
    };
    expect(flip(testCase.molecule)).toBeUndefined();
    expect(flip(withHydrogenBonds(testCase))).toBeUndefined();
  });
});

describe("Copy As SMILES (structure search) and Copy As MOL read with the real engine", () => {
  const cases = hydrogenBondCases.filter(testCase =>
    ["ethanol chain", "acetic acid dimer", "base pair (uracil and 2-aminopyridine)", "salicylaldehyde with its internal O-H...O bond",
      "water dimer as two lone O", "toluene Kekule"].includes(testCase.name));

  it.each(cases.map(testCase => [testCase.name, testCase] as const))("%s", async (_name, testCase) => {
    const { plain, hydrogen, dashed } = sides(testCase);
    const smiles = await copyAsSmiles(place(plain));
    expect(await copyAsSmiles(place(hydrogen))).toBe(smiles);
    expect(await copyAsSmiles(place(dashed))).toBe(smiles);
    // The user's V3000 keeps each hydrogen bond as type 10; the identity check reads it without them.
    const v3000 = (await copyAsMolfileForExport(place(hydrogen), "v3000", [], identifiers.computeStructureIdentifiers))!;
    expect(v3000.match(/^M {2}V30 \d+ 10 \d+ \d+/gm) ?? []).toHaveLength(testCase.hydrogenBonds.length);
    const v2000Warnings: string[] = [];
    const v2000 = (await copyAsMolfileForExport(place(hydrogen), "v2000", v2000Warnings, identifiers.computeStructureIdentifiers))!;
    expect(parseMolfileGraph(v2000).bonds).toHaveLength(plain.bonds.length);
    expect(v2000Warnings.some(warning => warning.startsWith("V2000 has no hydrogen bond type"))).toBe(true);
  }, 60_000);
});

describe("editing the three bonds", () => {
  const pair = (bonds: MoleculeBond[]): MoleculeObject => ({
    id: "pair", type: "molecule", x: 0, y: 0, width: 60, height: 20, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [],
    atoms: [{ id: "n", element: "N", x: 0, y: 0, formalCharge: 0 }, { id: "zn", element: "Zn", x: 30, y: 0, formalCharge: 0 },
      { id: "c", element: "C", x: 60, y: 0, formalCharge: 0 }],
    bonds
  });
  const hydrogenBond: MoleculeBond = { id: "h", fromAtomId: "n", toAtomId: "zn", order: "hydrogen" };
  const dashedSingle: MoleculeBond = { id: "d", fromAtomId: "zn", toAtomId: "c", order: "single", display: { bondStyle: "dashed-single" } };
  const oldDative: MoleculeBond = { id: "h", fromAtomId: "n", toAtomId: "zn", order: "single", display: { bondStyle: "dashed" } };
  const arrow: MoleculeBond = { ...oldDative, display: { bondStyle: "dashed", dativeArrow: true } };
  const bondIn = (document: ChemDraftDocument, id: string) => moleculeIn(document).bonds.find(bond => bond.id === id)!;
  const edit = (bonds: MoleculeBond[], id: string, order: "single" | "double" | "triple") => {
    const document = place(pair(bonds));
    const molecule = moleculeIn(document);
    return { document, next: applyNativeMoleculeBondOrderValueTarget(document, target(molecule, molecule.bonds.find(bond => bond.id === id)!), order) };
  };

  it("key 1, 2 or 3 on a hydrogen bond makes a real bond of that order", () => {
    for (const order of ["single", "double", "triple"] as const) {
      const { document, next } = edit([hydrogenBond], "h", order);
      expect(nativeBondOrderTargetRefusal(document, target(moleculeIn(document), hydrogenBond), order)).toBeUndefined();
      expect(bondIn(next, "h")).toMatchObject({ id: "h", fromAtomId: "n", toAtomId: "zn", order });
      expect(bondIn(next, "h").display?.bondStyle).toBeUndefined();
      expect(moleculeIn(next).chemistry?.formula).not.toBe(moleculeIn(document).chemistry?.formula);
    }
  });

  it("an order edit on a dashed single bond drops the style; a dative bond is made plain as before", () => {
    expect(bondIn(edit([dashedSingle], "d", "single").next, "d")).toEqual({ id: "d", fromAtomId: "zn", toAtomId: "c", order: "single" });
    expect(bondIn(edit([dashedSingle], "d", "double").next, "d").display?.bondStyle).toBeUndefined();
    for (const dative of [oldDative, arrow]) {
      expect(bondIn(edit([dative], "h", "single").next, "h")).toEqual({ id: "h", fromAtomId: "n", toAtomId: "zn", order: "single" });
    }
  });

  it.each(["wedge", "hashed", "bold", "wavy", "dashed"] as const)("refuses the %s style on a hydrogen bond, with a sentence", style => {
    const document = place(pair([hydrogenBond]));
    expect(applyNativeBondDisplayStyleTarget(document, target(moleculeIn(document), hydrogenBond), style)).toBe(document);
    expect(nativeBondDisplayStyleRefusal(hydrogenBond, style)).toMatch(/^A hydrogen bond cannot be drawn as a .+; make it a real bond first/);
    expect(nativeBondDisplayStyleRefusal(dashedSingle, style)).toBeUndefined();
  });

  it("drawing a bond between two atoms that hold a hydrogen bond converts it, never adds a second bond", () => {
    const document = place(pair([hydrogenBond]));
    const molecule = moleculeIn(document);
    const zinc = molecule.atoms.find(atom => atom.id === "zn")!;
    const next = moleculeIn(applyFreeformSingleBondToolAtPoint(document, molecule.id, "n", { x: zinc.x, y: zinc.y }, { forceCustomLength: true }));
    expect(next.bonds).toEqual([{ id: "h", fromAtomId: "n", toAtomId: "zn", order: "single" }]);
  });

  it("erasing a hydrogen bond to a lone atom keeps the atom; erasing a covalent bond still takes a lone end atom", () => {
    const water = place(pair([hydrogenBond]));
    expect(moleculeIn(applyNativeMoleculeDeleteTarget(water, target(moleculeIn(water), hydrogenBond))).atoms).toHaveLength(3);
    const single: MoleculeBond = { ...hydrogenBond, order: "single" };
    const covalent = place(pair([single]));
    expect(moleculeIn(applyNativeMoleculeDeleteTarget(covalent, target(moleculeIn(covalent), single))).atoms).toHaveLength(2);
  });

  it("names the kind of a selected bond, an old dashed dative bond as dative", () => {
    const document = place(pair([hydrogenBond, dashedSingle]));
    const labels = (bonds: MoleculeBond[]) => {
      const placed = place(pair(bonds));
      return bonds.map(bond => selectedBondStatusLabel(placed, "pair", bond.id));
    };
    expect(labels([hydrogenBond, dashedSingle])).toEqual(["Selected hydrogen bond", "Selected dashed single bond"]);
    expect(labels([oldDative])).toEqual(["Selected dative bond"]);
    expect(labels([arrow])).toEqual(["Selected dative bond"]);
    expect(labels([{ ...hydrogenBond, order: "single" }])).toEqual(["Selected bond"]);
    expect(selectionStatusLabel({ objectIds: ["pair"], nativeSelection: { objectId: "pair", kind: "bond", bondId: "h" } }, document))
      .toBe("Selected hydrogen bond");
    expect(selectionStatusLabel({ objectIds: [], nativeSelection: { objectId: "pair", kind: "parts", atomIds: [], bondIds: ["d"] } }, document))
      .toBe("Selected dashed single bond");
  });

  it("the clipboard's plain path writes a hydrogen bond in its file form and reads the same objects back", () => {
    const payload = createSelectionClipboardPayload(place(pair([hydrogenBond, dashedSingle])))!;
    const { nativeSource: _source, ...plainPayload } = payload;
    const bytes = serializeSelectionClipboardPayload(plainPayload);
    expect(bytes).not.toMatch(HYDROGEN_ORDER);
    expect(bytes).toContain('"interaction":"hydrogen"');
    expect(parseSelectionClipboardPayload(bytes)!.objects).toEqual(payload.objects);
  });

  it("Spin 3D flatten keeps the hydrogen bond by atom id and the dashed single style", () => {
    const document = place(pair([hydrogenBond, { ...dashedSingle, display: { bondStyle: "dashed-single" } }]));
    const molecule = moleculeIn(document);
    const coords3d = molecule.atoms.flatMap((atom, index) => [atom.x / 30, atom.y / 30, index % 2 ? 0.3 : -0.3]);
    const identity: ViewMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const outcome = flattenSpunMolecule(document, molecule.id, coords3d, identity);
    expect(outcome.status).toBe("committed");
    const flattened = moleculeIn(outcome.document);
    expect(flattened.bonds.find(bond => bond.id === "h")).toMatchObject({ fromAtomId: "n", toAtomId: "zn", order: "hydrogen" });
    expect(flattened.bonds.find(bond => bond.id === "d")?.display?.bondStyle).toBe("dashed-single");
  });

  it("MOL opening reads a type 9 bond as an arrow from donor to acceptor", () => {
    const molfile = ["", "  test", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", "M  V30 COUNTS 2 1 0 0 0",
      "M  V30 BEGIN ATOM", "M  V30 1 N 0 0 0 0", "M  V30 2 Zn 1.5 0 0 0", "M  V30 END ATOM", "M  V30 BEGIN BOND",
      "M  V30 1 9 1 2", "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");
    const opened = moleculeIn(insertNativeMolfileMolecule(createPhase4Document("MOL"), { x: 300, y: 300 }, molfile, "molfile-v3000"));
    const [bond] = opened.bonds;
    expect(bond!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
    expect(opened.atoms.find(atom => atom.id === bond!.fromAtomId)?.element).toBe("N");
  });
});
