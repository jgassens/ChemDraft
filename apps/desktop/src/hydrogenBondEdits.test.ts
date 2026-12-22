// The differential test over EDITS for the three bonds. Every edit a user makes on a molecule runs
// once on the shared table's molecule with its hydrogen bonds and once without them (RULE H), and once
// with its dashed single bonds and once with plain single bonds (RULE D). After each edit the stored
// source, its format and the chemistry record of every molecule on the page must be the same on
// both sides. Each edit aims at the same atoms and bonds on both sides, by id; the atoms and bonds
// chosen are those around the hydrogen bonds and dashed single bonds, where a mistake would show.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPatch, applyPatches, isHydrogenBond, moleculeToMolfileV3000, nativeDrawingStyleFromObjectStyle,
  type ChemDraftDocument, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { nativeAtomHitRadiusPx, nativeBondOrderResolution } from "@chemdraft/layout-engine";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds, type HydrogenBondCase } from "@chemdraft/layout-engine/testing";
import {
  applyChargeToolAtNativeAtom, applyEditorSaveResultWithLabelWarnings, applyFreeformSingleBondToolAtPoint, applyNativeAtomElementTarget,
  applyNativeAtomLabelClearTarget, applyNativeBondDisplayStyleTarget, applyNativeChainTool, applyNativeMoleculeBondOrderTarget,
  applyNativeMoleculeBondOrderValueTarget, applyNativeMoleculeDeleteTarget, applyNativeTemplatePlacementPlan, cleanUpNativeMolecules2d,
  commitNativeAtomLabelTarget, createPhase4Document, createSelectionClipboardPayload, findNativeMoleculeDeleteHit, flipSelectedDocumentObjects,
  nativeAtomSproutHotkeyTarget, nativeCarbonylHotkeyAtAtomTarget, nativeRingHotkeyAttachAtAtomTarget, nativeRingHotkeyFuseAtBondTarget,
  nativeSingleBondHotkeyAtAtomTarget, nativeTemplatePlacementResult, normalizeCommittedDocument, parseSelectionClipboardPayload,
  pasteSelectionClipboardPayload, refreshNativeSingleBondGraph, rotateNativeMoleculeParts, rotateSelectedDocumentObjects90,
  serializeSelectionClipboardPayload, type NativeMoleculeDeleteTarget
} from "./documentWorkflow";
import { applyEraserSweep, eraserSweepMoleculePart } from "./documentWindow/selection/regionSelection";
import { nativeDieneFuseTarget, nativeFragmentSproutTarget } from "./sproutHotkeys";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const OFFSET = 300;

type StoredSource = "smiles" | "molfile";

/**
 * The molecule on a page. Stored as the canvas stores a drawing (SMILES), or as a pasted or
 * flattened molecule is stored, as a V3000 molfile: there an edit that rebuilds the stored source
 * when it need not shows, as the molfile turns into SMILES on one side only.
 */
function place(molecule: MoleculeObject, source: StoredSource = "smiles"): ChemDraftDocument {
  const atoms = molecule.atoms.map(atom => ({ ...atom, x: atom.x + OFFSET, y: atom.y + OFFSET }));
  const refreshed = refreshNativeSingleBondGraph({ ...molecule, x: OFFSET - 100, y: OFFSET - 100 }, atoms, molecule.bonds);
  const placed = source === "smiles" ? refreshed : {
    ...refreshed, structureFormat: "molfile-v3000" as const, structure: moleculeToMolfileV3000(refreshed, {
      fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(refreshed.atoms, refreshed.bonds).kekuleOrders
    }).contents
  };
  // A lone carbon beside the molecule, for the edit that joins two molecules.
  const methane = refreshNativeSingleBondGraph({
    ...molecule, id: "methane", x: OFFSET + 200, y: OFFSET, width: 10, height: 10, bonds: [], atoms: []
  }, [{ id: "m1", element: "C", x: OFFSET + 200, y: OFFSET + 150, formalCharge: 0 }], []);
  const empty = createPhase4Document("Edits");
  const pageId = empty.pages[0]!.id;
  return applyPatches(empty, [
    { op: "addObject", pageId, object: placed },
    { op: "addObject", pageId, object: methane },
    { op: "setSelection", pageId, objectIds: [molecule.id] }
  ]);
}

const moleculeIn = (document: ChemDraftDocument, id: string) => document.pages[0]!.objects.find((object): object is MoleculeObject =>
  object.type === "molecule" && object.id === id);
const atomTarget = (objectId: string, atomId: string): NativeMoleculeDeleteTarget =>
  ({ objectId, kind: "atom", atomId, distanceToPointer: 0 });
const bondTarget = (objectId: string, bond: MoleculeBond) =>
  ({ objectId, kind: "bond" as const, bondId: bond.id, fromAtomId: bond.fromAtomId, toAtomId: bond.toAtomId, distanceToPointer: 0 });

/** Every chemical answer on the page: each molecule's stored source and chemistry record, by id. */
function answers(document: ChemDraftDocument) {
  return document.pages[0]!.objects.flatMap(object => object.type === "molecule"
    ? [{ id: object.id, structureFormat: object.structureFormat, structure: object.structure, chemistry: object.chemistry, atoms: object.atoms.length }]
    : []);
}

/** An edit; `plain`, when given, is what the same gesture does on the other side (where its target is not drawn). */
type Edit = { name: string; run: (document: ChemDraftDocument) => ChemDraftDocument; plain?: (document: ChemDraftDocument) => ChemDraftDocument };

/** The atoms an edit is aimed at: those a hydrogen bond or a dashed single bond touches, and their neighbors. */
function focus(testCase: HydrogenBondCase): { atomIds: string[]; bonds: MoleculeBond[] } {
  const molecule = testCase.molecule;
  const ends = new Set<string>([molecule.atoms[0]!.id]);
  for (const pair of testCase.hydrogenBonds) { ends.add(pair.from); ends.add(pair.to); }
  for (const bond of molecule.bonds) if (testCase.dashedSingleBondIds.includes(bond.id)) { ends.add(bond.fromAtomId); ends.add(bond.toAtomId); }
  const bonds = molecule.bonds.filter(bond => ends.has(bond.fromAtomId) || ends.has(bond.toAtomId));
  return { atomIds: molecule.atoms.filter(atom => ends.has(atom.id)).map(atom => atom.id), bonds };
}

function bondEdits(objectId: string, bond: MoleculeBond): Edit[] {
  const target = bondTarget(objectId, bond);
  const at = `on ${bond.id}`;
  return [
    ...(["single", "double", "triple"] as const).map(order => ({
      name: `key ${order} ${at}`, run: (document: ChemDraftDocument) => applyNativeMoleculeBondOrderValueTarget(document, target, order)
    })),
    { name: `either double ${at}`, run: document => applyNativeMoleculeBondOrderValueTarget(document, target, "double", "either") },
    { name: `one-line-dashed double ${at}`, run: document => applyNativeMoleculeBondOrderValueTarget(document, target, "double", undefined, "dashed-second-line") },
    { name: `cycle order ${at}`, run: document => applyNativeMoleculeBondOrderTarget(document, target) },
    ...(["wedge", "hashed", "wavy", "bold", "dashed"] as const).map(style => ({
      name: `${style} tool ${at}`, run: (document: ChemDraftDocument) => applyNativeBondDisplayStyleTarget(document, target, style)
    })),
    { name: `delete bond ${at}`, run: document => applyNativeMoleculeDeleteTarget(document, target) },
    ...[bond.fromAtomId, bond.toAtomId].map(end => ({
      name: `erase bond ${at} at ${end}`, run: (document: ChemDraftDocument) => applyNativeMoleculeDeleteTarget(document, { ...target, terminalAtomId: end })
    })),
    // The eraser as a click reaches it: the pointer's hit test names the bond and its end, nothing is handed in.
    ...[bond.fromAtomId, bond.toAtomId].map(end => ({
      name: `eraser click ${at} near ${end}`, run: (document: ChemDraftDocument) => {
        const molecule = moleculeIn(document, objectId)!;
        const near = molecule.atoms.find(atom => atom.id === end)!;
        const far = molecule.atoms.find(atom => atom.id === (end === bond.fromAtomId ? bond.toAtomId : bond.fromAtomId))!;
        const along = (nativeAtomHitRadiusPx + 1.5) / Math.hypot(far.x - near.x, far.y - near.y);
        const hit = findNativeMoleculeDeleteHit(molecule, { x: near.x + (far.x - near.x) * along, y: near.y + (far.y - near.y) * along });
        expect(hit, `the pointer ${at} near ${end} hits the bond`).toMatchObject({ kind: "bond", bondId: bond.id });
        return applyNativeMoleculeDeleteTarget(document, { objectId, ...hit! });
      }
    })),
    { name: `eraser sweep over ${bond.id}`, run: document => sweep(document, objectId, [], [bond.id]) },
    ...(["benzene", "cyclohexane", "cyclopentane"] as const).map(template => ({
      name: `${template} fused ${at}`, run: (document: ChemDraftDocument) => nativeRingHotkeyFuseAtBondTarget(document, target, template).document
    })),
    { name: `cyclopentadiene fused ${at}`, run: document => nativeDieneFuseTarget(document, target).document },
    { name: `benzene template clicked ${at}`, run: document => {
      const molecule = moleculeIn(document, objectId)!;
      const from = molecule.atoms.find(atom => atom.id === bond.fromAtomId)!, to = molecule.atoms.find(atom => atom.id === bond.toAtomId)!;
      const { plan } = nativeTemplatePlacementResult(document, { point: { x: (from.x + to.x) / 2 + 5, y: (from.y + to.y) / 2 + 5 }, target }, "benzene");
      return plan ? applyNativeTemplatePlacementPlan(document, plan) : document;
    } }
  ];
}

function sweep(document: ChemDraftDocument, objectId: string, atomIds: string[], bondIds: string[]): ChemDraftDocument {
  const molecule = moleculeIn(document, objectId)!;
  return applyEraserSweep(document, { objectIds: [], moleculeParts: [{ objectId, kind: "parts", ...eraserSweepMoleculePart(molecule, atomIds, bondIds) }] });
}

function atomEdits(objectId: string, atomId: string, otherAtomIds: readonly string[]): Edit[] {
  const target = atomTarget(objectId, atomId);
  const at = `on ${atomId}`;
  return [
    ...["N", "O", "Cl", "C"].map(element => ({
      name: `element key ${element} ${at}`, run: (document: ChemDraftDocument) => applyNativeAtomElementTarget(document, target, element)
    })),
    ...["OMe", "Ac", "Ac+", "NH2", "CN", "Zn2+"].map(label => ({
      name: `typed ${label} ${at}`, run: (document: ChemDraftDocument) => commitNativeAtomLabelTarget(document, target, label, { literal: true }).document
    })),
    ...([1, -1] as const).map(charge => ({
      name: `charge ${charge} ${at}`, run: (document: ChemDraftDocument) => normalizeCommittedDocument(applyChargeToolAtNativeAtom(document, charge, target))
    })),
    { name: `delete key ${at}`, run: document => {
      // As the Delete key does: a label goes first, the atom on the next press.
      const cleared = applyNativeAtomLabelClearTarget(document, target);
      return cleared !== document ? cleared : applyNativeMoleculeDeleteTarget(document, target);
    } },
    { name: `delete atom ${at}`, run: document => applyNativeMoleculeDeleteTarget(document, target) },
    { name: `eraser sweep over ${atomId}`, run: document => sweep(document, objectId, [atomId], []) },
    { name: `key 1 sprout ${at}`, run: document => nativeSingleBondHotkeyAtAtomTarget(document, target).document },
    ...(["cyclic", "gemDimethyl", "methylidene", "wedge", "hashed"] as const).map(kind => ({
      name: `${kind} sprout ${at}`, run: (document: ChemDraftDocument) => nativeAtomSproutHotkeyTarget(document, target, kind).document
    })),
    { name: `carbonyl sprout ${at}`, run: document => nativeCarbonylHotkeyAtAtomTarget(document, target).document },
    ...(["phenyl", "alkyne", "cyclopropyl"] as const).map(kind => ({
      name: `${kind} fragment ${at}`, run: (document: ChemDraftDocument) => nativeFragmentSproutTarget(document, target, kind).document
    })),
    ...(["benzene", "cyclohexane"] as const).map(template => ({
      name: `${template} attached ${at}`, run: (document: ChemDraftDocument) => nativeRingHotkeyAttachAtAtomTarget(document, target, template).document
    })),
    { name: `chain ${at}`, run: document => {
      const atom = moleculeIn(document, objectId)!.atoms.find(candidate => candidate.id === atomId)!;
      return applyNativeChainTool(document, atom, { x: atom.x + 60, y: atom.y + 25 }, { objectId, atomId });
    } },
    ...otherAtomIds.map(otherId => ({
      name: `bond drawn ${at} to ${otherId}`, run: (document: ChemDraftDocument) => {
        const other = moleculeIn(document, objectId)!.atoms.find(candidate => candidate.id === otherId)!;
        return applyFreeformSingleBondToolAtPoint(document, objectId, atomId, other, { forceCustomLength: true });
      }
    })),
    { name: `bond drawn ${at} to another molecule`, run: document => {
      const methane = moleculeIn(document, "methane")!.atoms[0]!;
      return applyFreeformSingleBondToolAtPoint(document, objectId, atomId, methane, { forceCustomLength: true });
    } }
  ];
}

function moleculeEdits(testCase: HydrogenBondCase): Edit[] {
  const objectId = testCase.molecule.id;
  const editorSave = (document: ChemDraftDocument, keep: (index: number) => boolean) => {
    const molecule = moleculeIn(document, objectId)!;
    const kept = molecule.atoms.filter((_, index) => keep(index)).map(atom => atom.id);
    const inEditor = { ...molecule, atoms: molecule.atoms.filter(atom => kept.includes(atom.id)),
      bonds: molecule.bonds.filter(bond => !isHydrogenBond(bond) && kept.includes(bond.fromAtomId) && kept.includes(bond.toAtomId)) };
    // The editor returns what it was given: the stored molfile's atoms and bonds, which leave hydrogen bonds out.
    const structure = moleculeToMolfileV3000(inEditor, {
      fromDocFrame: true, kekuleBondOrders: nativeBondOrderResolution(inEditor.atoms, inEditor.bonds).kekuleOrders
    }).contents;
    return applyEditorSaveResultWithLabelWarnings(document, { object: { ...molecule, structure, structureFormat: "molfile-v3000" }, warnings: [] }).document;
  };
  const paste = (document: ChemDraftDocument, fragments: Parameters<typeof createSelectionClipboardPayload>[1]) => {
    const source = fragments?.length ? applyPatch(document, { op: "setSelection", pageId: document.pages[0]!.id, objectIds: [] }) : document;
    const payload = createSelectionClipboardPayload(source, fragments);
    return payload ? pasteSelectionClipboardPayload(document, parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x: 700, y: 700 }) : document;
  };
  const firstHalf = testCase.molecule.atoms.slice(0, Math.ceil(testCase.molecule.atoms.length / 2)).map(atom => atom.id);
  return [
    { name: "Clean Up", run: document => cleanUpNativeMolecules2d(document, [objectId]) },
    { name: "flip horizontal", run: document => flipSelectedDocumentObjects(document, "horizontal") },
    { name: "flip vertical", run: document => flipSelectedDocumentObjects(document, "vertical") },
    { name: "rotate 90", run: document => rotateSelectedDocumentObjects90(document) },
    { name: "rotate part by 30", run: document => rotateNativeMoleculeParts(document, { objectId, kind: "parts", atomIds: firstHalf, bondIds: [] }, 30) },
    { name: "copy and paste", run: document => paste(document, []) },
    { name: "copy and paste a fragment", run: document => paste(document, [{ objectId, atomIds: testCase.molecule.atoms.slice(1).map(atom => atom.id), bondIds: [] }]) },
    { name: "editor save unchanged", run: document => editorSave(document, () => true) },
    { name: "editor save without the last atom", run: document => editorSave(document, index => index < testCase.molecule.atoms.length - 1) },
    { name: "editor save without the first atom", run: document => editorSave(document, index => index > 0) }
  ];
}

/** Erasing a hydrogen bond, by the Delete key and by an eraser sweep: on the other side nothing is there. */
function hydrogenBondEdits(testCase: HydrogenBondCase): Edit[] {
  const objectId = testCase.molecule.id;
  return withHydrogenBonds(testCase).bonds.filter(isHydrogenBond).flatMap(bond => [
    { name: `delete bond on ${bond.id}`, run: (document: ChemDraftDocument) => applyNativeMoleculeDeleteTarget(document, bondTarget(objectId, bond)),
      plain: (document: ChemDraftDocument) => document },
    { name: `eraser sweep over ${bond.id}`, run: (document: ChemDraftDocument) => sweep(document, objectId, [], [bond.id]),
      plain: (document: ChemDraftDocument) => document }
  ]);
}

function editsFor(testCase: HydrogenBondCase, rule?: "H"): Edit[] {
  const objectId = testCase.molecule.id;
  const { atomIds, bonds } = focus(testCase);
  const bonded = (a: string, b: string) => testCase.molecule.bonds.some(bond =>
    (bond.fromAtomId === a && bond.toAtomId === b) || (bond.fromAtomId === b && bond.toAtomId === a));
  return [
    ...bonds.flatMap(bond => bondEdits(objectId, bond)),
    ...atomIds.flatMap(atomId => atomEdits(objectId, atomId, atomIds.filter(other => other !== atomId && !bonded(atomId, other)))),
    ...moleculeEdits(testCase),
    ...(rule === "H" ? hydrogenBondEdits(testCase) : [])
  ];
}

/** Runs each edit on both drawings; returns the edits whose answers differ, with both answers. */
function differences(testCase: HydrogenBondCase, drawn: MoleculeObject, source: StoredSource, rule?: "H") {
  const plainDocument = place(testCase.molecule, source), drawnDocument = place(drawn, source);
  return editsFor(testCase, rule).flatMap(edit => {
    const expected = answers((edit.plain ?? edit.run)(plainDocument));
    const actual = answers(edit.run(drawnDocument));
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ edit: edit.name, expected, actual }];
  });
}

const L = nativeDrawingStyleFromObjectStyle({}).bondLengthPx;
const carbon = (id: string, x: number, y: number) => ({ id, element: "C", x, y, formalCharge: 0 });
const chain = (id: string, atoms: ReturnType<typeof carbon>[], bonds: MoleculeBond[]): MoleculeObject => ({
  id, type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0, style: {}, structureFormat: "smiles", structure: "",
  superatoms: [], rGroups: [], atoms, bonds
});
const hexagon = Array.from({ length: 6 }, (_, i) => carbon(`c${i + 1}`, L * Math.cos(Math.PI * i / 3), L * Math.sin(Math.PI * i / 3)));

/**
 * Two drawings where a closure lands on atoms a hydrogen bond already joins, which the shared table
 * has no geometry for: a six-carbon chain bent into an open hexagon (the cyclic key and key 1 close
 * it), and a bond with lone carbons at its benzene vertices (a fusion closes onto them).
 */
const closureCases: HydrogenBondCase[] = [
  {
    name: "an open hexagon chain whose ends hold a hydrogen bond",
    molecule: chain("hexagon", hexagon, hexagon.slice(1).map((atom, i) => ({ id: `q${i + 1}`, fromAtomId: `c${i + 1}`, toAtomId: atom.id, order: "single" as const }))),
    hydrogenBonds: [{ from: "c1", to: "c6", kind: "within" }],
    dashedSingleBondIds: ["q1", "q5"]
  },
  {
    name: "a bond whose fused ring closes onto two hydrogen-bonded carbons",
    molecule: chain("rim", [carbon("a", 0, 0), carbon("b", L, 0), carbon("c", 1.5 * L, L * Math.sqrt(3) / 2), carbon("e", 1.5 * L, -L * Math.sqrt(3) / 2)],
      [{ id: "q", fromAtomId: "a", toAtomId: "b", order: "single" }]),
    hydrogenBonds: [{ from: "b", to: "c", kind: "between" }, { from: "b", to: "e", kind: "between" }],
    dashedSingleBondIds: ["q"]
  }
];
const editCases = [...hydrogenBondCases, ...closureCases];

describe.each(editCases.map(testCase => [testCase.name, testCase] as const))("edits: %s", (_name, testCase) => {
  it.each(["smiles", "molfile"] as const)("RULE H: every edit answers as on the same atoms without the hydrogen bonds (stored as %s)", source => {
    expect(differences(testCase, withHydrogenBonds(testCase), source, "H")).toEqual([]);
  }, 120_000);

  // A case with no dashed single bond has no plain single bond to swap, so RULE D has nothing to compare.
  it.runIf(testCase.dashedSingleBondIds.length > 0).each(["smiles", "molfile"] as const)(
    testCase.dashedSingleBondIds.length > 0
      ? "RULE D: every edit answers as on plain single bonds (stored as %s)"
      : "RULE D skipped: this case has no plain single bond to swap (stored as %s)", source => {
      expect(differences(testCase, withDashedSingleBonds(testCase), source)).toEqual([]);
    }, 120_000);
});

describe("the edits cover what they claim", () => {
  it("each edit changes the plain drawing of some case, so none passes by doing nothing", () => {
    const changed = new Set<string>();
    for (const testCase of editCases) {
      const document = place(testCase.molecule);
      for (const edit of editsFor(testCase)) {
        if (JSON.stringify(answers(edit.run(document))) !== JSON.stringify(answers(document))) changed.add(edit.name.replace(/ (on|over|at|to) .*$/, ""));
      }
    }
    const kinds = new Set(editCases.flatMap(testCase => editsFor(testCase).map(edit => edit.name.replace(/ (on|over|at|to) .*$/, ""))));
    // Moving the drawing changes no chemical answer: flips, rotations and Clean Up are compared, not counted.
    const layoutOnly = new Set(["Clean Up", "flip horizontal", "flip vertical", "rotate 90", "rotate part by 30", "editor save unchanged"]);
    expect([...kinds].filter(kind => !changed.has(kind) && !layoutOnly.has(kind))).toEqual([]);
  }, 300_000);
});

describe("an eraser click near the oxygen of a C-O bond whose oxygen is hydrogen-bonded to water", () => {
  const o = { id: "o", element: "O", x: 200, y: 200, formalCharge: 0 }, c = carbon("c", 240, 200);
  const water = { id: "w", element: "O", x: 200, y: 245, formalCharge: 0 };
  const covalent: MoleculeBond = { id: "co", fromAtomId: "c", toAtomId: "o", order: "single" };
  const hydrogen: MoleculeBond = { id: "h", fromAtomId: "o", toAtomId: "w", order: "hydrogen" };
  const erase = (bonds: MoleculeBond[], point: { x: number; y: number }) => {
    const molecule = refreshNativeSingleBondGraph({ ...chain("m", [], []), id: "m", x: 100, y: 100 }, [o, c, water], bonds);
    const hit = findNativeMoleculeDeleteHit(molecule, point);
    expect(hit).toMatchObject({ kind: "bond", bondId: "co" });
    const empty = createPhase4Document("Erase");
    const pageId = empty.pages[0]!.id;
    const document = applyPatches(empty, [{ op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["m"] }]);
    return moleculeIn(applyNativeMoleculeDeleteTarget(document, { objectId: "m", ...hit! }), "m")!;
  };

  it("deletes the oxygen, as without the hydrogen bond, and the carbon from the carbon end", () => {
    expect(erase([covalent], { x: 213, y: 200 }).atoms.map(atom => atom.id)).toEqual(["c", "w"]);
    expect(erase([covalent, hydrogen], { x: 213, y: 200 }).atoms.map(atom => atom.id)).toEqual(["c", "w"]);
    expect(erase([covalent, hydrogen], { x: 227, y: 200 }).atoms.map(atom => atom.id)).toEqual(["o", "w"]);
  });
});

describe("the ring hotkey on an atom a hydrogen bond alone holds", () => {
  it("keeps the hovered growth aim, as on a bare atom", () => {
    const atoms = [carbon("a", 250, 200), { id: "b", element: "O", x: 320, y: 200, formalCharge: 0 }];
    const attach = (bonds: MoleculeBond[]) => {
      const molecule = refreshNativeSingleBondGraph({ ...chain("m", [], []), id: "m", x: 150, y: 150 }, atoms, bonds);
      const empty = createPhase4Document("Ring");
      const pageId = empty.pages[0]!.id;
      const document = applyPatches(empty, [{ op: "addObject", pageId, object: molecule }, { op: "setSelection", pageId, objectIds: ["m"] }]);
      const aim = { objectId: "m", atomId: "a", origin: atoms[0]!, direction: { x: 0, y: 1 }, point: { x: 250, y: 230 } };
      return moleculeIn(nativeRingHotkeyAttachAtAtomTarget(document, atomTarget("m", "a"), "cyclohexane", aim as never).document, "m")!.atoms;
    };
    const hydrogen: MoleculeBond = { id: "h", fromAtomId: "a", toAtomId: "b", order: "hydrogen" };
    expect(attach([hydrogen])).toEqual(attach([]));
  });
});
