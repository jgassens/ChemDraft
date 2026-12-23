// The first review's findings on editing the three bonds, each through the path the app takes:
// 1 a typed label on an atom held only by a hydrogen bond, 2 closures and fusions over a hydrogen
// bond, 3 benzene fusion over dashed single bonds, 4 erasing beside a hydrogen bond, 5 pasting a
// MOL with a hydrogen bond, 10 the Delete key on an atom held only by a hydrogen bond, 11 edits
// chemistry never reads keep the stored source, 12 Spin 3D's pieces. A control without the hydrogen
// bond (or with a plain single bond) sits beside each.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, applyPatches, isHydrogenBond, molfileWithoutHydrogenBonds, moleculeToMolfileV3000, nativeDrawingStyleFromObjectStyle,
  type ChemDraftDocument, type ElectronMarkObject, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { inspectClipboardPayload } from "@chemdraft/clipboard-adapter";
import { nativeBondOrderResolution, transformPointForObject } from "@chemdraft/layout-engine";
import { rdkitConformerGenerator, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { structureEditChemistry } from "./commitChemistryGuard";
import {
  applyChargeToolAtNativeAtom, applyClipboardPastePayload, applyFreeformSingleBondToolAtPoint, applyNativeAtomElementTarget,
  applyNativeAtomLabelClearTarget, applyNativeBondDisplayStyleTarget, applyNativeMoleculeBondOrderTarget,
  applyNativeMoleculeBondOrderValueTarget, applyNativeMoleculeDeleteTarget, carryElectronMarksWithMovedAtoms,
  clearElectronMarksOfNewBondsForCommit, conformerGraphSignature, createPhase4Document, insertNativeMolfileMolecule,
  insertNativeTemplateMolecule, nativeAtomSproutHotkeyTarget, nativeBondCycleMakesPlain, nativeBondOrderEditIsDisplayOnly,
  nativeFreeformSingleBondToolAtPoint, nativeRingHotkeyFuseAtBondTarget, normalizeCommittedDocument, refreshNativeSingleBondGraph
} from "./documentWorkflow";
import { applyEraserSweep, eraserSweepMoleculePart } from "./documentWindow/selection/regionSelection";
import { computeSpinFragmentArrangement, spinBondPairs } from "./interaction/spinFragmentPlacement";
import { drawingFittedViewQuaternion, overlayScale } from "./interaction/spinOverlay";
import { serializeSpin3dMolfile } from "./interaction/spin3dStereo";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(() => installRealRdkitModuleLoader());
afterAll(() => resetRdkitForTesting());
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const L = nativeDrawingStyleFromObjectStyle({}).bondLengthPx;
const atom = (id: string, element: string, x: number, y = 200, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });
const bond = (id: string, from: string, to: string, order: MoleculeBond["order"] = "single", bondStyle?: "dashed-single" | "wedge"): MoleculeBond =>
  ({ id, fromAtomId: from, toAtomId: to, order, ...(bondStyle ? { display: { bondStyle } } : {}) });

function molecule(atoms: MoleculeAtom[], bonds: MoleculeBond[]): MoleculeObject {
  return refreshNativeSingleBondGraph({
    id: "m", type: "molecule", x: 150, y: 150, width: 180, height: 100, rotation: 0, style: {},
    structure: "", structureFormat: "smiles", atoms, bonds, superatoms: [], rGroups: []
  }, atoms, bonds);
}

function place(object: MoleculeObject): ChemDraftDocument {
  const empty = createPhase4Document("Three bonds");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [{ op: "addObject", pageId, object }, { op: "setSelection", pageId, objectIds: [object.id] }]);
}

/** The internal V3000 writer, with the bond orders the drawing resolves to. */
const v3000 = (object: MoleculeObject, options: { hydrogenBonds?: "export" } = {}) => moleculeToMolfileV3000(object,
  { kekuleBondOrders: nativeBondOrderResolution(object.atoms, object.bonds).kekuleOrders, ...options }).contents;
const moleculeIn = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const atomTarget = (atomId: string) => ({ objectId: "m", kind: "atom" as const, atomId, distanceToPointer: 0 });
const bondTarget = (target: MoleculeBond, terminalAtomId?: string) => ({
  objectId: "m", kind: "bond" as const, bondId: target.id, fromAtomId: target.fromAtomId, toAtomId: target.toAtomId, distanceToPointer: 0,
  ...(terminalAtomId ? { terminalAtomId } : {})
});
const chemistryOf = (document: ChemDraftDocument) => {
  const { structure, structureFormat, chemistry } = moleculeIn(document);
  return { structure, structureFormat, chemistry };
};
const pairOf = (candidate: MoleculeBond) => [candidate.fromAtomId, candidate.toAtomId].sort().join("-");

const waters = [atom("a", "O", 200), atom("b", "O", 240)];
const hydrogenBond = bond("h", "a", "b", "hydrogen");

describe("finding 1: a typed label on an atom held only by a hydrogen bond reads as on a lone atom", () => {
  it("Ac+ on a hydrogen-bonded water O is the acylium ion, as on the lone O", () => {
    const typed = (bonds: MoleculeBond[]) => moleculeIn(applyNativeAtomElementTarget(place(molecule(waters, bonds)), atomTarget("a"), "Ac+", { literal: true }));
    const withBond = typed([hydrogenBond]), alone = typed([]);
    expect(withBond.atoms[0]).toMatchObject({ element: "Ac", formalCharge: 1, labelAsGroup: true });
    expect([withBond.structure, withBond.chemistry?.formula]).toEqual([alone.structure, alone.chemistry?.formula]);
    expect(alone.structure).toBe("C[C+]=O.O");
  });
});

describe("finding 2: a closure or fusion over a hydrogen bond replaces it with the new bond", () => {
  const hexagon = Array.from({ length: 6 }, (_, i) => atom(`c${i}`, "C", 200 + L * Math.cos(Math.PI * i / 3), 200 + L * Math.sin(Math.PI * i / 3)));
  const chainBonds = hexagon.slice(1).map((next, i) => bond(`q${i}`, `c${i}`, next.id));

  it("the cyclic key closes cyclohexane; the hydrogen bond goes and no second bond joins the pair", () => {
    const close = (extra: MoleculeBond[]) => moleculeIn(nativeAtomSproutHotkeyTarget(place(molecule(hexagon, [...chainBonds, ...extra])), atomTarget("c5"), "cyclic").document);
    const closed = close([bond("x", "c0", "c5", "hydrogen")]);
    expect(closed.chemistry?.formula).toBe("C6H12");
    expect(closed.structure).toBe(close([]).structure);
    expect(closed.atoms).toHaveLength(6);
    expect(closed.bonds.filter(candidate => pairOf(candidate) === "c0-c5")).toEqual([expect.objectContaining({ order: "single" })]);
    // The new bond is new: it does not take the hydrogen bond's id.
    expect(closed.bonds.some(candidate => candidate.id === "x")).toBe(false);
  });

  it.each(["cyclohexane", "benzene"] as const)("a %s fused onto a bond closes onto carbons a hydrogen bond held", template => {
    const rim = [atom("a", "C", 200), atom("b", "C", 200 + L), atom("c", "C", 200 + 1.5 * L, 200 + L * Math.sqrt(3) / 2),
      atom("e", "C", 200 + 1.5 * L, 200 - L * Math.sqrt(3) / 2)];
    const fuse = (extra: MoleculeBond[]) => {
      const fixed = molecule(rim, [bond("q", "a", "b"), ...extra]);
      return moleculeIn(nativeRingHotkeyFuseAtBondTarget(place(fixed), bondTarget(fixed.bonds[0]!), template).document);
    };
    const control = fuse([]);
    for (const hydrogenBonds of [[bond("hc", "b", "c", "hydrogen")], [bond("hc", "b", "c", "hydrogen"), bond("he", "b", "e", "hydrogen")]]) {
      const fused = fuse(hydrogenBonds);
      expect([fused.structure, fused.chemistry?.formula]).toEqual([control.structure, control.chemistry?.formula]);
      // A hydrogen bond on an edge the ring took is gone; one the ring did not take stays.
      const ringPairs = new Set(fused.bonds.filter(candidate => !isHydrogenBond(candidate)).map(pairOf));
      for (const kept of fused.bonds.filter(isHydrogenBond)) expect(ringPairs.has(pairOf(kept))).toBe(false);
    }
  });

  it("a bond drawn between two atoms a hydrogen bond joins replaces it, in the place a new bond takes", () => {
    const atoms = [atom("n", "N", 200), atom("c", "C", 200 + L), atom("o", "O", 200 + 2 * L)];
    const draw = (bonds: MoleculeBond[]) => {
      const document = place(molecule(atoms, bonds));
      return moleculeIn(applyFreeformSingleBondToolAtPoint(document, "m", "n", atoms[2]!, { forceCustomLength: true }));
    };
    const drawn = draw([bond("h", "n", "o", "hydrogen"), bond("b1", "n", "c")]);
    expect(drawn.bonds.map(candidate => [pairOf(candidate), candidate.order])).toEqual([["c-n", "single"], ["n-o", "single"]]);
    expect(drawn.bonds.some(candidate => candidate.id === "h")).toBe(false);
    expect(drawn.structure).toBe(draw([bond("b1", "n", "c")]).structure);
  });

  it("the drawn bond is a new bond to the commit, which moves the marks off its line as without the hydrogen bond", () => {
    const policy = structureEditChemistry("draw this bond");
    const drawOver = (withHydrogenBond: boolean) => {
      let document = insertNativeTemplateMolecule(createPhase4Document("Marks"), { x: 300, y: 300 }, "cyclohexane");
      const ring = moleculeIn(document);
      const [first, , third] = ring.atoms;
      if (withHydrogenBond) {
        document = applyPatch(document, { op: "updateObject", objectId: ring.id,
          changes: { bonds: [...ring.bonds, bond("hb", first!.id, third!.id, "hydrogen")] } });
      }
      const start = transformPointForObject(ring, first!), end = transformPointForObject(ring, third!);
      document = applyChargeToolAtNativeAtom(document, 1, { objectId: ring.id, kind: "atom", atomId: first!.id, distanceToPointer: 0 });
      const mark = document.pages[0]!.objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
      const onLine = { x: start.x + (end.x - start.x) * 0.3 - mark.width / 2, y: start.y + (end.y - start.y) * 0.3 - mark.height / 2 };
      document = applyPatch(document, { op: "updateObject", objectId: mark.id, changes: onLine });
      const raw = nativeFreeformSingleBondToolAtPoint(document, ring.id, first!.id, end).document;
      const committed = normalizeCommittedDocument(
        clearElectronMarksOfNewBondsForCommit(document, carryElectronMarksWithMovedAtoms(document, raw, policy), policy));
      const moved = committed.pages[0]!.objects.find(object => object.id === mark.id)!;
      return { placed: [onLine.x, onLine.y], moved: [moved.x, moved.y], bonds: moleculeIn(committed).bonds.length };
    };
    const plain = drawOver(false);
    expect(plain.moved).not.toEqual(plain.placed);
    expect(drawOver(true)).toEqual(plain);
  });
});

describe("finding 3: benzene fusion reads a dashed single bond as an ordinary single bond", () => {
  const atoms = [atom("a", "C", 200), atom("b", "C", 200 + L), atom("c", "C", 200 + 1.5 * L, 200 + L * Math.sqrt(3) / 2),
    atom("e", "C", 200 + 1.5 * L, 200 - L * Math.sqrt(3) / 2)];
  const fuse = (style?: "dashed-single") => {
    const drawn = molecule(atoms, [bond("q", "a", "b", "single", style), bond("c", "b", "c", "single", style), bond("e", "b", "e", "single", style)]);
    return nativeRingHotkeyFuseAtBondTarget(place(drawn), bondTarget(drawn.bonds[0]!), "benzene");
  };

  it("gives methylbenzene as the plain drawing does, with no warning", () => {
    const plain = fuse(), dashed = fuse("dashed-single");
    expect(moleculeIn(dashed.document).chemistry?.formula).toBe("C7H8");
    expect(chemistryOf(dashed.document)).toEqual(chemistryOf(plain.document));
    expect(dashed.fusionWarning).toBe(plain.fusionWarning);
  });

  it("a dashed single bond made double loses its style; one left single keeps it", () => {
    const bonds = moleculeIn(fuse("dashed-single").document).bonds;
    expect(bonds.filter(candidate => candidate.order === "double" && candidate.display?.bondStyle === "dashed-single")).toEqual([]);
    expect(bonds.filter(candidate => ["q", "c", "e"].includes(candidate.id) && candidate.order === "single")
      .every(candidate => candidate.display?.bondStyle === "dashed-single")).toBe(true);
  });

  it("the order cycle takes a dashed single bond to double, as a plain one; key 1 makes it plain without a chemistry edit", () => {
    const drawn = molecule(atoms.slice(0, 2), [bond("q", "a", "b", "single", "dashed-single")]);
    const document = place(drawn);
    const target = bondTarget(drawn.bonds[0]!);
    expect(nativeBondCycleMakesPlain(drawn.bonds[0])).toBe(false);
    expect(moleculeIn(applyNativeMoleculeBondOrderTarget(document, target)).bonds[0]).toEqual(expect.objectContaining({ order: "double" }));
    expect(moleculeIn(applyNativeMoleculeBondOrderTarget(document, target)).bonds[0]!.display?.bondStyle).toBeUndefined();
    expect(nativeBondOrderEditIsDisplayOnly(document, target, "single")).toBe(true);
    expect(moleculeIn(applyNativeMoleculeBondOrderValueTarget(document, target, "single")).bonds[0]).toEqual(bond("q", "a", "b"));
  });
});

describe("finding 4: erasing counts chemical bonds only", () => {
  it("erasing C-O at its O end takes the O, as without the O's hydrogen bond", () => {
    const erase = (extra: MoleculeBond[]) => {
      const drawn = molecule([atom("a", "O", 200), atom("b", "O", 240), atom("c", "C", 175)], [...extra, bond("co", "a", "c")]);
      return moleculeIn(applyNativeMoleculeDeleteTarget(place(drawn), bondTarget(drawn.bonds.at(-1)!, "a")));
    };
    const erased = erase([hydrogenBond]);
    expect(erased.atoms.map(candidate => candidate.id)).toEqual(["b", "c"]);
    expect(erased.bonds).toEqual([]);
    expect(erased.structure).toBe(erase([]).structure);
  });

  it("an eraser sweep over only a hydrogen bond takes no atom, even a bare carbon", () => {
    const drawn = molecule([atom("a", "C", 200, 200, { hydrogenCount: 4 }), waters[1]!], [hydrogenBond]);
    expect(eraserSweepMoleculePart(drawn, [], ["h"])).toEqual({ atomIds: [], bondIds: ["h"] });
    const swept = moleculeIn(applyEraserSweep(place(drawn), { objectIds: [], moleculeParts: [{ objectId: "m", kind: "parts", atomIds: [], bondIds: ["h"] }] }));
    expect(swept.atoms.map(candidate => candidate.id)).toEqual(["a", "b"]);
  });

  it("a sweep that cuts a bare carbon loose takes it, though a hydrogen bond still reaches it", () => {
    const drawn = molecule([atom("a", "C", 200), atom("b", "C", 240), atom("w", "O", 200, 240)], [bond("cc", "a", "b"), bond("h", "a", "w", "hydrogen")]);
    expect(eraserSweepMoleculePart(drawn, [], ["cc"])).toEqual({ atomIds: ["a", "b"], bondIds: ["cc"] });
  });
});

describe("finding 5: a pasted MOL with a hydrogen bond stores no V3000 type 10", () => {
  const paste = (text: string) => moleculeIn(applyClipboardPastePayload(createPhase4Document("Paste"), inspectClipboardPayload({
    types: ["chemical/x-mdl-molfile"], textItems: [{ type: "chemical/x-mdl-molfile", text }]
  }), { x: 300, y: 300 }).document);

  it("stores the pasted source without its type 10 records and nothing else, and the paste keeps the hydrogen bond", () => {
    const source = v3000(molecule([...waters, atom("c", "C", 280)], [hydrogenBond, bond("q", "b", "c")]), { hydrogenBonds: "export" });
    expect(source).toMatch(/^M {2}V30 \d+ 10 /m);
    const pasted = paste(source);
    expect(pasted.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect(pasted.structureFormat).toBe("molfile-v3000");
    expect(pasted.structure).not.toMatch(/^M {2}V30 \d+ 10 /m);
    // The pasted bytes less that one record, not the internal writer's rewrite of the drawing.
    expect(pasted.structure).toBe(molfileWithoutHydrogenBonds(source));
    // The direct insert takes the same path.
    expect(moleculeIn(insertNativeMolfileMolecule(createPhase4Document("MOL"), { x: 200, y: 200 }, source, "molfile-v3000")).structure)
      .not.toMatch(/^M {2}V30 \d+ 10 /m);
  });

  it("a MOL without a hydrogen bond is still stored as given", () => {
    const source = v3000(molecule([...waters, atom("c", "C", 280)], [bond("q", "b", "c")]));
    expect(paste(source).structure).toBe(source);
  });
});

describe("finding 10: Delete on an atom held only by a hydrogen bond acts as on the lone atom", () => {
  it("the label stays and the atom goes, taking its hydrogen bond", () => {
    const press = (bonds: MoleculeBond[]) => {
      const document = place(molecule(waters, bonds));
      // The Delete key: a label goes first, the atom on the next press.
      const cleared = applyNativeAtomLabelClearTarget(document, atomTarget("a"));
      return { cleared: cleared !== document, after: moleculeIn(cleared !== document ? cleared : applyNativeMoleculeDeleteTarget(document, atomTarget("a"))) };
    };
    const withBond = press([hydrogenBond]), alone = press([]);
    expect(withBond.cleared).toBe(false);
    expect(withBond.after.atoms.map(candidate => [candidate.id, candidate.element])).toEqual([["b", "O"]]);
    expect(withBond.after.bonds).toEqual([]);
    expect([withBond.after.structure, withBond.after.chemistry?.formula]).toEqual([alone.after.structure, alone.after.chemistry?.formula]);
  });

  it("a covalently bonded label is still cleared first", () => {
    const document = place(molecule([...waters, atom("c", "C", 175)], [hydrogenBond, bond("q", "a", "c")]));
    expect(moleculeIn(applyNativeAtomLabelClearTarget(document, atomTarget("a"))).atoms[0]!.element).toBe("C");
  });
});

describe("finding 11: an edit chemistry never reads keeps the stored source", () => {
  // A wedged stereocenter stored as V3000 with its CFG, a dashed single bond and a hydrogen bond.
  const atoms = [atom("a", "C", 225), atom("f", "F", 250), atom("cl", "Cl", 220, 220), atom("br", "Br", 220, 180),
    atom("e", "C", 180), atom("g", "C", 155), atom("o", "O", 270)];
  const bonds = [bond("w", "a", "f", "single", "wedge"), bond("1", "a", "cl"), bond("2", "a", "br"), bond("3", "a", "e"),
    bond("4", "e", "g", "single", "dashed-single"), bond("hb", "f", "o", "hydrogen")];
  const drawn = molecule(atoms, bonds);
  // Page y runs downward, while molfile y runs upward; preserve the drawn stereocenter.
  const structure = moleculeToMolfileV3000(drawn, {
    kekuleBondOrders: nativeBondOrderResolution(drawn.atoms, drawn.bonds).kekuleOrders, fromDocFrame: true
  }).contents;
  const document = place({ ...drawn, structure, structureFormat: "molfile-v3000" });
  const stored = (next: ChemDraftDocument) => [moleculeIn(next).structureFormat, moleculeIn(next).structure, moleculeIn(next).chemistry];
  const before = stored(document);

  it("the stored molfile has the stereocenter", () => expect(structure).toMatch(/CFG=1/));

  it.each([
    ["erasing the hydrogen bond", () => applyNativeMoleculeDeleteTarget(document, bondTarget(bonds[5]!))],
    ["sweeping over the hydrogen bond", () => applyEraserSweep(document, { objectIds: [], moleculeParts: [{ objectId: "m", kind: "parts", atomIds: [], bondIds: ["hb"] }] })],
    ["key 1 on the dashed single bond", () => applyNativeMoleculeBondOrderValueTarget(document, bondTarget(bonds[4]!), "single")],
    ["the dashed single style on a plain bond", () => applyNativeBondDisplayStyleTarget(document, bondTarget(bonds[1]!), "dashed-single")]
  ])("%s", (_name, edit) => {
    const next = edit();
    expect(next).not.toBe(document);
    expect(stored(next)).toEqual(before);
  });

  it("erasing the hydrogen bond replaces mirrored stored text", () => {
    const mirrored = v3000(drawn);
    const mirroredDocument = place({ ...drawn, structure: mirrored, structureFormat: "molfile-v3000" });
    expect(moleculeIn(applyNativeMoleculeDeleteTarget(mirroredDocument, bondTarget(bonds[5]!))).structure).not.toBe(mirrored);
  });

  it("a chemistry edit beside them still rebuilds it", () => {
    expect(moleculeIn(applyNativeMoleculeBondOrderValueTarget(document, bondTarget(bonds[4]!), "double")).structureFormat).toBe("smiles");
  });
});

describe("finding 12: Spin 3D separates the chemical pieces the engine embedded apart", () => {
  it("two hydrogen-bonded methanols are placed apart, as without the hydrogen bond", async () => {
    const atoms = [atom("a", "O", 200), atom("b", "O", 240), atom("c", "C", 175), atom("d", "C", 265)];
    const covalent = [bond("l", "a", "c"), bond("r", "b", "d")];
    const plain = molecule(atoms, covalent), drawn = molecule(atoms, [bond("h", "a", "b", "hydrogen"), ...covalent]);
    expect(serializeSpin3dMolfile(drawn)).toBe(serializeSpin3dMolfile(plain));
    expect(conformerGraphSignature(drawn)).toBe(conformerGraphSignature(plain));
    const coords = (await rdkitConformerGenerator.generate3DConformer({ molfile: serializeSpin3dMolfile(drawn) }, { seed: 42, optimize: "none" }))
      .mapping.coords3dByOriginalAtom;
    const orientation = drawingFittedViewQuaternion(coords, atoms);
    const pairs = spinBondPairs(drawn), plainPairs = spinBondPairs(plain);
    expect(pairs.bondPairs).toHaveLength(3);
    expect(pairs.chemicalBondPairs).toEqual(plainPairs.chemicalBondPairs);
    const arrangement = computeSpinFragmentArrangement(atoms, coords, pairs.chemicalBondPairs, orientation);
    expect(arrangement?.fragments).toHaveLength(2);
    expect(arrangement).toEqual(computeSpinFragmentArrangement(atoms, coords, plainPairs.bondPairs, orientation));
    expect(overlayScale(atoms, coords, pairs.chemicalBondPairs)).toBe(overlayScale(atoms, coords, plainPairs.bondPairs));
    // Read over every drawn bond, the two methanols would be one piece and stay where the engine put them.
    expect(computeSpinFragmentArrangement(atoms, coords, pairs.bondPairs, orientation)).toBeUndefined();
  }, 30_000);
});
