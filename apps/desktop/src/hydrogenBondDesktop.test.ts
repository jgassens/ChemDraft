// RULE H (a hydrogen bond answers as if erased) and RULE D (a dashed single bond answers as a plain
// single bond) through the desktop's own paths, over the shared molecule table: SMILES and formula
// after an edit, autosave and reopen, copy and paste, undo and redo, Clean Up, erase, flatten, the
// plugin molfile, Copy As SMILES and Copy As MOL. A dative bond keeps its behavior at each.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, applyPatches, applyPatchWithHistory, createDocumentHistory, isHydrogenBond, moleculeToMolfileV3000, redo, undo,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject, type ViewMatrix
} from "@chemdraft/chem-core";
import { inspectClipboardPayload, parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import { perceiveDoubleBondStereoFromMolfile, perceiveStereoCentersFromMolfile, relayoutMolfile2D } from "@chemdraft/ocl-adapter";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds, type HydrogenBondCase } from "@chemdraft/layout-engine/testing";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import * as identifiers from "@chemdraft/rdkit-adapter/identifiers";
import { createDocumentSessionSource } from "./documentSession";
import {
  analysisFacingStructure, applyClipboardPastePayload, applyFreeformSingleBondToolAtPoint, applyNativeBondDisplayStyleTarget, applyNativeMoleculeBondOrderValueTarget,
  EDITOR_SAVE_LOST_BOND_REFUSAL, applyEditorSaveResultWithLabelWarnings, applyNativeMoleculeDeleteTarget, applyNativeMoleculeEngineRelayout, cleanUpNativeMolecules2d, cleanUpStructureStatus, copyAsMolfileForExport, copyAsSmiles, createPhase4Document,
  createSelectionClipboardPayload, flattenSpunMolecule, insertNativeMolfileMolecule, moleculeHasFusedRingSystem, nativeBondDisplayStyleRefusal,
  nativeBondOrderTargetRefusal, nativeBondStereoFlipDisabledReason, openNativeDocument, parseSelectionClipboardPayload,
  pasteSelectionClipboardPayload,
  refreshNativeSingleBondGraph, serializeSelectionClipboardPayload, type NativeBondOrderTarget
} from "./documentWorkflow";
import { selectedBondStatusLabel, selectionStatusLabel } from "./documentWindow/selection/selectionStatusText";
import { atomPullEngineInput } from "./atomPull/engineInput";
import { serializeEngine3dMolfile } from "./engine3dSidecar";
import { doubleBondStereoState } from "./interaction/doubleBondStereo";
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

  it("the plugin molfile, the analysis input and the 3D engines' molfile leave hydrogen bonds out", () => {
    const placed = onPage(hydrogen), placedPlain = onPage(plain);
    expect(pluginFacingStructure(placed)).toEqual(pluginFacingStructure(placedPlain));
    expect(analysisFacingStructure(placed)).toEqual(analysisFacingStructure(placedPlain));
    expect(serializeEngine3dMolfile(placed)).toBe(serializeEngine3dMolfile(placedPlain));
    // What atom pulling gives the engine, its graph and bond signatures included.
    const pulled = (molecule: MoleculeObject) =>
      atomPullEngineInput(molecule, serializeEngine3dMolfile(molecule), { coords: new Float64Array(0), parents: [] }).input;
    expect(pulled(placed)).toEqual(pulled(placedPlain));
  });
});

describe("Clean Up by the layout engine", () => {
  const cases = ["salicylaldehyde", "ethanol chain", "(E)-but-2-ene", "acetic acid dimer", "base pair"]
    .map(name => hydrogenBondCases.find(testCase => testCase.name.startsWith(name))!);

  it.each(cases.map(testCase => [testCase.name, testCase] as const))(
    "%s: internal hydrogen bonds and those between pieces leave the layout and its status as without them", (_name, testCase) => {
      for (const kind of ["within", "between", undefined] as const) {
        const hydrogen = withHydrogenBonds(testCase, kind);
        if (!hydrogen.bonds.some(isHydrogenBond)) continue;
        for (const options of [{}, { targetBondLengthPx: 22 }]) {
          const relayout = (molecule: MoleculeObject) => applyNativeMoleculeEngineRelayout(place(molecule), molecule.id, relayoutMolfile2D,
            { perceiveStereo: perceiveStereoCentersFromMolfile, ...options });
          const plainResult = relayout(testCase.molecule), result = relayout(hydrogen);
          const cleaned = moleculeIn(result);
          expect(cleaned.atoms, `${kind ?? "all"} ${JSON.stringify(options)}`).toEqual(moleculeIn(plainResult).atoms);
          expect(cleaned.bonds.filter(bond => !isHydrogenBond(bond))).toEqual(moleculeIn(plainResult).bonds);
          expect(hydrogenPairs(cleaned)).toEqual(hydrogenPairs(hydrogen));
          expect(cleanUpStructureStatus(result, [hydrogen.id], false)).toBe(cleanUpStructureStatus(plainResult, [hydrogen.id], false));
        }
      }
    });
});

describe("Clean Up's checks read no hydrogen bond", () => {
  it("the status after Clean Up judges the layout without them", () => {
    // Three waters in a row, the outer two joined by a hydrogen bond whose line runs through the middle O.
    const row = (bonds: MoleculeBond[]): MoleculeObject => ({
      id: "row", type: "molecule", x: 0, y: 0, width: 100, height: 10, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
      superatoms: [], rGroups: [],
      atoms: ["w1", "w2", "w3"].map((id, index) => ({ id, element: "O", x: 50 * index, y: 0, formalCharge: 0 })),
      bonds
    });
    const status = (molecule: MoleculeObject) => cleanUpStructureStatus(place(molecule), [molecule.id], false);
    expect(status(row([]))).toBe("Selected structure already clean");
    expect(status(row([{ id: "h", fromAtomId: "w1", toAtomId: "w3", order: "hydrogen" }]))).toBe(status(row([])));
  });

  it("the E/Z guard reads the ligands of a double bond, never a hydrogen-bonded partner", () => {
    // Salicylaldehyde's C=O: its O has no ligand but the hydrogen-bonded phenol O, so it has no drawn E/Z.
    const testCase = hydrogenBondCases.find(entry => entry.name.startsWith("salicylaldehyde"))!;
    expect([...doubleBondStereoState(withHydrogenBonds(testCase))]).toEqual([...doubleBondStereoState(testCase.molecule)]);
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
    // The drawn bond is new (a fresh id), so the steps that find new bonds by id see it as drawn.
    expect(next.bonds).toEqual([{ id: expect.not.stringMatching(/^h$/), fromAtomId: "n", toAtomId: "zn", order: "single" }]);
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

  it("pasting our own V3000 export keeps the hydrogen bond, the arrow and its direction", async () => {
    // Water hydrogen-bonded to ammonia, which donates to zinc; a methyl on zinc by a dashed single bond.
    const drawn: MoleculeObject = {
      ...pair([{ ...arrow, id: "a" }, dashedSingle]),
      atoms: [...pair([]).atoms, { id: "o", element: "O", x: -30, y: 0, formalCharge: 0 }]
    };
    drawn.bonds.push({ id: "w", fromAtomId: "o", toAtomId: "n", order: "hydrogen" });
    const source = place(drawn);
    const v3000 = (await copyAsMolfileForExport(source, "v3000", [], identifiers.computeStructureIdentifiers))!;
    expect(v3000).toMatch(/^M {2}V30 \d+ 9 \d+ \d+/m);
    expect(v3000).toMatch(/^M {2}V30 \d+ 10 \d+ \d+/m);
    const paste = (text: string) => applyClipboardPastePayload(createPhase4Document("Paste"), inspectClipboardPayload({
      types: ["chemical/x-mdl-molfile"], textItems: [{ type: "chemical/x-mdl-molfile", text }]
    }), { x: 300, y: 300 });
    const result = paste(v3000);
    expect(result.status).toMatch(/^Pasted editable MOL V3000 structure/);
    const pasted = moleculeIn(result.document);
    const element = (id: string) => pasted.atoms.find(atom => atom.id === id)?.element;
    const ends = (bond: MoleculeBond) => [element(bond.fromAtomId), element(bond.toAtomId)];
    const arrows = pasted.bonds.filter(bond => bond.display?.dativeArrow === true);
    expect(arrows).toHaveLength(1);
    expect(arrows[0]!.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
    expect(ends(arrows[0]!)).toEqual(["N", "Zn"]);
    const hydrogens = pasted.bonds.filter(isHydrogenBond);
    expect(hydrogens).toHaveLength(1);
    expect(hydrogens[0]!.display).toBeUndefined();
    expect(ends(hydrogens[0]!).sort()).toEqual(["N", "O"]);
    expect(pasted.bonds).toHaveLength(3);
    expect(pasted.chemistry?.formula).toBe(moleculeIn(source).chemistry?.formula);
    // The same bytes with depth take the verified 3D paste, which names the bond it cannot check.
    const deep = v3000.replace(/^(M {2}V30 1 N \S+ \S+ )\S+/m, "$10.8");
    expect(deep).not.toBe(v3000);
    const refused = paste(deep);
    expect(refused.status).toBe("3D MOL paste refused: the source has a hydrogen bond (V3000 bond type 10), which a 3D paste cannot check yet.");
    expect(refused.document.pages[0]!.objects).toEqual(createPhase4Document("Paste").pages[0]!.objects);
  });

  describe("the structure editor, which drops these bonds without a word", () => {
    const metal = (display: MoleculeBond["display"], extra: MoleculeBond[] = []): MoleculeObject => ({
      id: "cu", type: "molecule", x: 0, y: 0, width: 90, height: 20, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
      superatoms: [], rGroups: [],
      atoms: [["o", "O", -30], ["n", "N", 0], ["m", "Cu", 30]].map(([id, element, x]) =>
        ({ id: id as string, element: element as string, x: x as number, y: 0, formalCharge: 0 })),
      bonds: [{ id: "d", fromAtomId: "n", toAtomId: "m", order: "single", display }, ...extra]
    });
    const save = (drawn: MoleculeObject, edit: (molfile: string) => string = molfile => molfile) => {
      const document = place(drawn);
      const structure = edit(moleculeToMolfileV3000(moleculeIn(document), { fromDocFrame: true, kekuleBondOrders: new Map() }).contents);
      return { document, applied: applyEditorSaveResultWithLabelWarnings(document,
        { object: { ...moleculeIn(document), structure, structureFormat: "molfile-v3000" }, warnings: [] }) };
    };

    it.each([
      ["a hydrogen bond", metal(undefined, [{ id: "h", fromAtomId: "o", toAtomId: "n", order: "hydrogen" }]), undefined],
      ["a dative arrow", metal({ bondStyle: "dashed", dativeArrow: true }), undefined],
      ["a dashed dative bond the save lost", metal({ bondStyle: "dashed" }), (molfile: string) => molfile.replace("M  V30 1 9 2 3", "M  V30 1 1 2 3")]
    ])("refuses the save, leaving the document alone: %s", (_name, drawn, edit) => {
      const { document, applied } = save(drawn, edit);
      expect(applied.refusal).toBe(EDITOR_SAVE_LOST_BOND_REFUSAL);
      expect(applied.document).toBe(document);
    });

    it("applies a save that brings the dashed dative bond back", () => {
      const { applied } = save(metal({ bondStyle: "dashed" }));
      expect(applied.refusal).toBeUndefined();
      expect(moleculeIn(applied.document).bonds[0]!.display).toEqual({ bondStyle: "dashed" });
    });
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
