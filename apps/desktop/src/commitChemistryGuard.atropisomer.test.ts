import { beforeAll, describe, expect, it } from "vitest";
import { Molecule } from "openchemlib";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { phase4Timestamp, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { depictSmiles2D, perceiveUnrepresentableStereo } from "@chemdraft/ocl-adapter";
import {
  PRESERVE_CHEMISTRY, STEREO_ENGINE_LOADING, STEREO_SCAN_ENTRY_LIMIT, commitChemistryRefusals, engineFreeStereoScanForTests, flipChemistry,
  loadCommitStereoEngine, policyChemistryRefusals, selectionTransformChemistry, type CommitChemistryPolicy, type CommitStereoEngine,
  type CommitStereoEngineOption
} from "./commitChemistryGuard";
import * as workflow from "./documentWorkflow";

// Bug chemistry-guard-unchecked-stereo (1.2.4, also in shipped 1.2.2): the commit guard's stereo
// read-back compared R/S per atom and E/Z per double bond only, so the axial chirality OpenChemLib
// perceives on a hindered biaryl (an atropisomer axis) was never compared: a mirror committed by a
// move, resize or Clean Up inverted it silently. And when a read failed (the perception molfile
// could not be written, or a perceiver threw) the guard passed the commit without any stereo check.
// Isomeric SMILES cannot carry axial chirality (OpenChemLib writes the same SMILES for both
// atropisomers), so the proof below is OpenChemLib's canonical idcode and the axis bond's parity,
// read from the app's own stereo-perception molfile, with the SMILES and formula unchanged.

const M = "atrop_mol";
/** 6,6'-dimethylbiphenyl-2,2'-diol: four ortho substituents, a stereogenic biaryl axis. */
const SMILES = "Cc1cccc(O)c1-c1c(C)cccc1O";

const moleculeOf = (document: ChemDraftDocument, id = M) =>
  document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;

function biarylDocument(smiles = SMILES): ChemDraftDocument {
  const depiction = depictSmiles2D(smiles);
  const document = workflow.insertSmilesMolecule(workflow.createPhase4Document("atrop-fixture"), { x: 400, y: 320 }, {
    atoms: depiction.atoms.map((a) => ({ element: a.element, x: a.x, y: a.y, charge: a.charge })),
    bonds: depiction.bonds.map((b) => ({ from: b.from, to: b.to, order: b.order === "unknown" ? "single" : b.order, wedge: b.wedge }))
  }, smiles);
  const molecule = document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const empty = createEmptyDocument();
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0].id, object: { ...molecule, id: M } }, { now: phase4Timestamp });
}

const withMolecule = (document: ChemDraftDocument, changes: Partial<Pick<MoleculeObject, "atoms" | "bonds">>) =>
  applyPatch(document, { op: "updateObject", objectId: M, changes }, { now: phase4Timestamp });
const mapAtoms = (document: ChemDraftDocument, map: (atom: MoleculeAtom) => MoleculeAtom) =>
  withMolecule(document, { atoms: moleculeOf(document).atoms.map(map) });

/** OpenChemLib's reading of the app's stereo-perception molfile: canonical SMILES, formula, idcode, and the axis parities. */
function reading(document: ChemDraftDocument) {
  const molecule = Molecule.fromMolfile(stereoPerceptionMolfile(moleculeOf(document)));
  molecule.ensureHelperArrays(Molecule.cHelperCIP);
  const axes: number[] = [];
  for (let bond = 0; bond < molecule.getAllBonds(); bond++) {
    if (molecule.isBINAPChiralityBond(bond)) axes.push(molecule.getBondParity(bond));
  }
  return { smiles: molecule.toIsomericSmiles(), formula: molecule.getMolecularFormula().formula, idcode: molecule.getIDCode(), axes };
}

/** The biaryl axis bond (by OpenChemLib), and the drawing with one ortho ring bond wedged so the axis has a defined configuration. */
function definedAtropisomer() {
  const plainDocument = biarylDocument();
  const plainMolecule = moleculeOf(plainDocument);
  const axes = perceiveUnrepresentableStereo(stereoPerceptionMolfile(plainMolecule)).atropisomerBonds;
  expect(axes).toHaveLength(1);
  const axis = plainMolecule.bonds[axes[0]];
  for (const end of [axis.fromAtomId, axis.toAtomId]) {
    for (const bond of plainMolecule.bonds) {
      if (bond === axis || (bond.fromAtomId !== end && bond.toAtomId !== end)) continue;
      // Narrow end on the axis atom.
      const other = bond.fromAtomId === end ? bond.toAtomId : bond.fromAtomId;
      const wedged: MoleculeBond = { ...bond, fromAtomId: end, toAtomId: other, display: { bondStyle: "wedge" } };
      const document = withMolecule(plainDocument, { bonds: plainMolecule.bonds.map((candidate) => candidate === bond ? wedged : candidate) });
      const parity = reading(document).axes[0];
      if (parity === Molecule.cBondParityEor1 || parity === Molecule.cBondParityZor2) {
        return { plainDocument, document, axis, wedged };
      }
    }
  }
  throw new Error("no ortho ring bond defines the axis");
}

let engine: CommitStereoEngine;
beforeAll(async () => {
  engine = (await loadCommitStereoEngine())!;
  expect(engine).toBeDefined();
});

const funnel = (before: ChemDraftDocument, after: ChemDraftDocument, policy: CommitChemistryPolicy = PRESERVE_CHEMISTRY,
  stereoEngine: CommitStereoEngineOption = engine) =>
  policyChemistryRefusals(policy, {
    before, next: after, after: workflow.committedNormalForm(after), normalize: workflow.committedNormalForm,
    markAtoms: workflow.committedElectronMarkAtoms, stereoEngine
  });

const exact = (before: ChemDraftDocument, after: ChemDraftDocument, stereoEngine: CommitStereoEngineOption = engine) =>
  commitChemistryRefusals({ before, next: after, after, normalize: (document) => document,
    markAtoms: workflow.committedElectronMarkAtoms, operation: "move", stereoEngine });

const centre = (document: ChemDraftDocument) => {
  const atoms = moleculeOf(document).atoms;
  return { x: atoms.reduce((sum, atom) => sum + atom.x, 0) / atoms.length, y: atoms.reduce((sum, atom) => sum + atom.y, 0) / atoms.length };
};

describe("an atropisomer axis is stereo: its configuration is read back and compared", () => {
  it("refuses a mirror of a defined atropisomer under any commit but Flip", () => {
    const { document: before, axis } = definedAtropisomer();
    const { x } = centre(before);
    const mirrored = mapAtoms(before, (atom) => ({ ...atom, x: 2 * x - atom.x }));
    const was = reading(before);
    const now = reading(mirrored);
    // SMILES and formula cannot tell the two atropisomers apart; the axis parity and idcode can.
    expect(now.smiles).toBe(was.smiles);
    expect(was.smiles).toBe("Cc(cccc1O)c1-c(c(C)ccc1)c1O");
    expect(now.formula).toBe(was.formula);
    expect(was.formula).toBe("C14H14O2");
    expect(now.idcode).not.toBe(was.idcode);
    expect(new Set([was.axes[0], now.axes[0]])).toEqual(new Set([Molecule.cBondParityEor1, Molecule.cBondParityZor2]));
    const detail = `its axial stereochemistry would read differently (the atropisomer axis between atoms "${axis.fromAtomId}" ` +
      `and "${axis.toAtomId}")`;
    for (const operation of ["move", "resize", "rotate"]) {
      expect(funnel(before, mirrored, selectionTransformChemistry(operation)), operation).toEqual([
        `Cannot ${operation} without changing the chemistry of molecule "${M}": ${detail}.`]);
    }
    expect(funnel(before, mirrored)).toEqual([`Cannot complete this edit without changing the chemistry of molecule "${M}": ${detail}.`]);
    // Without the engine it waits rather than skipping.
    expect(exact(before, mirrored, STEREO_ENGINE_LOADING)).toEqual([
      `Cannot move yet: checking the stereochemistry of molecule "${M}" is still starting; try again in a moment.`]);
  });

  it("commits a move, rotation and scaling of a defined atropisomer, and a re-layout that keeps its axis", () => {
    const { document: before } = definedAtropisomer();
    const { x, y } = centre(before);
    const angle = 0.7;
    const moved = mapAtoms(before, (atom) => ({ ...atom, x: atom.x + 37, y: atom.y - 11 }));
    const rotated = mapAtoms(before, (atom) => ({ ...atom,
      x: x + (atom.x - x) * Math.cos(angle) - (atom.y - y) * Math.sin(angle),
      y: y + (atom.x - x) * Math.sin(angle) + (atom.y - y) * Math.cos(angle) }));
    const scaled = mapAtoms(before, (atom) => ({ ...atom, x: x + (atom.x - x) * 1.6, y: y + (atom.y - y) * 1.6 }));
    for (const [operation, after] of [["move", moved], ["rotate", rotated], ["resize", scaled]] as const) {
      expect(reading(after).idcode, operation).toBe(reading(before).idcode);
      expect(funnel(before, after, selectionTransformChemistry(operation)), operation).toEqual([]);
    }
    // Not an affine image (one methyl nudged): the read-back runs, and the axis reads the same.
    const methyl = moleculeOf(before).atoms[0];
    const nudged = mapAtoms(before, (atom) => atom.id === methyl.id ? { ...atom, x: atom.x + 2, y: atom.y + 1 } : atom);
    expect(reading(nudged).idcode).toBe(reading(before).idcode);
    expect(funnel(before, nudged, selectionTransformChemistry("move"))).toEqual([]);
  });

  it("commits Flip Horizontal / Vertical of a defined atropisomer (mirroring is what the command means)", () => {
    const { document: before } = definedAtropisomer();
    const point = centre(before);
    for (const axis of ["horizontal", "vertical"] as const) {
      const flipped = workflow.flipDocumentObjectsAroundPoint(before, [M], point, axis);
      expect(reading(flipped).idcode, axis).not.toBe(reading(before).idcode);
      expect(funnel(before, flipped, flipChemistry()), axis).toEqual([]);
    }
  });

  it("counts a hindered biaryl as possible stereo even with no wedge: it waits for the engine; an unhindered one does not", () => {
    const { plainDocument } = definedAtropisomer();
    const nudge = (document: ChemDraftDocument) => {
      const first = moleculeOf(document).atoms[0];
      return mapAtoms(document, (atom) => atom.id === first.id ? { ...atom, x: atom.x + 2 } : atom);
    };
    expect(exact(plainDocument, nudge(plainDocument), STEREO_ENGINE_LOADING)).toEqual([
      `Cannot move yet: checking the stereochemistry of molecule "${M}" is still starting; try again in a moment.`]);
    // With the engine the same re-layout reads back unchanged (no wedge, so no defined axis).
    expect(exact(plainDocument, nudge(plainDocument))).toEqual([]);
    // Biphenyl: no ortho substituent, no axis, nothing to wait for.
    const biphenyl = biarylDocument("c1ccccc1-c1ccccc1");
    expect(exact(biphenyl, nudge(biphenyl), STEREO_ENGINE_LOADING)).toEqual([]);
  });
});

describe("a stereo read-back that cannot run refuses the commit, naming why", () => {
  const unchecked = (reason: string) => `Cannot move: the stereochemistry of molecule "${M}" cannot be checked because ${reason}.`;

  it("refuses when a perceiver throws", () => {
    const { document: before } = definedAtropisomer();
    const { x } = centre(before);
    const mirrored = mapAtoms(before, (atom) => ({ ...atom, x: 2 * x - atom.x }));
    const throwing: CommitStereoEngine = { ...engine, perceiveStereoCentersFromMolfile: () => { throw new Error("unreadable"); } };
    expect(exact(before, mirrored, throwing)).toEqual([
      unchecked("the stereocentre perceiver failed on the drawing before the edit (unreadable)")]);
    const axialThrowing: CommitStereoEngine = { ...engine, perceiveUnrepresentableStereo: () => { throw new Error("axis unreadable"); } };
    expect(exact(before, mirrored, axialThrowing)).toEqual([
      unchecked("the atropisomer perceiver failed on the drawing before the edit (axis unreadable)")]);
    const short: CommitStereoEngine = { ...engine, perceiveStereoCentersFromMolfile: () => [] };
    expect(exact(before, mirrored, short)).toEqual([
      unchecked(`the stereocentre perceiver read 0 of the ${moleculeOf(before).atoms.length} atoms of the drawing before the edit`)]);
  });

  it("refuses a molecule that may carry an axis when the engine cannot read axes", () => {
    const { document: before } = definedAtropisomer();
    const { x } = centre(before);
    const mirrored = mapAtoms(before, (atom) => ({ ...atom, x: 2 * x - atom.x }));
    const noAxes: CommitStereoEngine = {
      perceiveStereoCentersFromMolfile: engine.perceiveStereoCentersFromMolfile,
      perceiveDoubleBondStereoFromMolfile: engine.perceiveDoubleBondStereoFromMolfile
    };
    expect(exact(before, mirrored, noAxes)).toEqual([unchecked("the stereo engine cannot read atropisomer axes")]);
  });

  it("refuses when the perception molfile cannot be written (an unknown-order bond)", () => {
    const { document: defined } = definedAtropisomer();
    const molecule = moleculeOf(defined);
    const last = molecule.atoms[molecule.atoms.length - 1];
    const before = withMolecule(defined, {
      atoms: [...molecule.atoms, { id: "q", element: "C", x: last.x + 20, y: last.y, formalCharge: 0 }],
      bonds: [...molecule.bonds, { id: "bq", fromAtomId: last.id, toAtomId: "q", order: "unknown" }]
    });
    const { x } = centre(before);
    const mirrored = mapAtoms(before, (atom) => ({ ...atom, x: 2 * x - atom.x }));
    expect(exact(before, mirrored)).toEqual([
      unchecked("the stereo perception molfile could not be written for the drawing before the edit (Bond bq has an unknown bond order.)")]);
  });

  it("never refuses a molecule with no stereo element, whatever the engine does", () => {
    // Cyclohexene: its only double bond is in a six-membered ring (no E/Z), no wedge, no axis.
    const before = biarylDocument("C1CCC=CC1");
    const first = moleculeOf(before).atoms[0];
    const nudged = mapAtoms(before, (atom) => atom.id === first.id ? { ...atom, x: atom.x + 3 } : atom);
    const throwing: CommitStereoEngine = {
      perceiveStereoCentersFromMolfile: () => { throw new Error("unreadable"); },
      perceiveDoubleBondStereoFromMolfile: () => { throw new Error("unreadable"); }
    };
    expect(exact(before, nudged, throwing)).toEqual([]);
  });
});

/** A molecule `M` of carbons only, from atoms `[id, x, y]` and single bonds `[id, from, to]` unless an order is given. */
function carbonMolecule(atoms: readonly [string, number, number][],
  bonds: readonly [string, string, string, MoleculeBond["order"]?][]): MoleculeObject {
  return { id: M, type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation: 0, style: {},
    atoms: atoms.map(([id, x, y]): MoleculeAtom => ({ id, element: "C", x, y, formalCharge: 0 })),
    bonds: bonds.map(([id, fromAtomId, toAtomId, order]): MoleculeBond => ({ id, fromAtomId, toAtomId, order: order ?? "single" })),
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [] } as MoleculeObject;
}

function documentOf(molecule: MoleculeObject): ChemDraftDocument {
  const empty = createEmptyDocument();
  return applyPatch(empty, { op: "addObject", pageId: empty.pages[0].id, object: molecule }, { now: phase4Timestamp });
}

// Bug chemistry-guard-too-narrow, round 4: the read-back kept only the atropisomer axes of
// `perceiveUnrepresentableStereo`, and the centre perceiver reads an allene centre as unspecified
// on purpose, so a change of an allene axis was never compared.
describe("an allene axis is stereo: a layout change that is not a rigid move is compared by canonical identity", () => {
  /** Penta-2,3-diene, C-C=C=C-C, drawn flat; "a3" is the allene centre (index 2). */
  const allene = () => documentOf(carbonMolecule(
    [["a1", 281, 311], ["a2", 300, 300], ["a3", 322, 300], ["a4", 344, 300], ["a5", 363, 289]],
    [["ab1", "a1", "a2"], ["ab2", "a2", "a3", "double"], ["ab3", "a3", "a4", "double"], ["ab4", "a4", "a5"]]));
  /** One end atom nudged: not a rigid move, so the read-back runs. */
  const nudge = (document: ChemDraftDocument) => mapAtoms(document, (atom) => atom.id === "a1" ? { ...atom, x: atom.x + 3, y: atom.y + 2 } : atom);
  /** The real centre and double-bond perceivers; the axial ones report the allene centre and compare as told. */
  const alleneEngine = (identity: "same" | "different"): CommitStereoEngine => ({
    perceiveStereoCentersFromMolfile: engine.perceiveStereoCentersFromMolfile,
    perceiveDoubleBondStereoFromMolfile: engine.perceiveDoubleBondStereoFromMolfile,
    perceiveUnrepresentableStereo: () => ({ alleneAtoms: [2], atropisomerBonds: [] }),
    assertConstrainedLayoutIdentity: identity === "same" ? () => undefined : () => {
      throw new Error("Clean Up Selection refused: the constrained layout would change stereochemistry. The drawing was kept unchanged.");
    }
  });

  it("refuses, naming the allene centre, when the canonical identity differs", () => {
    const before = allene();
    expect(exact(before, nudge(before), alleneEngine("different"))).toEqual([
      `Cannot move without changing the chemistry of molecule "${M}": its axial stereochemistry would read differently ` +
      `(the allene centre at atom "a3").`]);
  });

  it("commits when the canonical identity is the same", () => {
    const before = allene();
    expect(exact(before, nudge(before), alleneEngine("same"))).toEqual([]);
  });

  it("refuses as unreadable when the engine cannot read axes", () => {
    const before = allene();
    const noAxes: CommitStereoEngine = {
      perceiveStereoCentersFromMolfile: engine.perceiveStereoCentersFromMolfile,
      perceiveDoubleBondStereoFromMolfile: engine.perceiveDoubleBondStereoFromMolfile
    };
    expect(exact(before, nudge(before), noAxes)).toEqual([
      `Cannot move: the stereochemistry of molecule "${M}" cannot be checked because the stereo engine cannot read allene axes.`]);
  });
});

// PR #528 round 2: the allene tests above use a hand-made axial engine, so they prove the guard's
// logic but not that the engine the app really loads reads an allene or a biaryl axis. These use
// that engine itself (`loadCommitStereoEngine`, the default `@chemdraft/ocl-adapter` import), and
// commit through the guard's production path: no `stereoEngine` option, so the guard takes the
// engine it loaded, as MainWindow's commits do. Each "invert" case is a re-layout that is not an
// affine image of the drawing, so the rigid-move shortcut cannot pass it; only the axis compare can
// refuse it (with that compare disabled the guard passes it, which these tests then catch).
describe("the app's real stereo engine reads allene and biaryl axes, and the guard compares them", () => {
  /** The guard as MainWindow calls it: the preserving policy and the engine the guard itself loaded. */
  const preserving = (before: ChemDraftDocument, after: ChemDraftDocument) =>
    policyChemistryRefusals(PRESERVE_CHEMISTRY, {
      before, next: after, after: workflow.committedNormalForm(after), normalize: workflow.committedNormalForm,
      markAtoms: workflow.committedElectronMarkAtoms
    });
  const refusal = (detail: string) =>
    [`Cannot complete this edit without changing the chemistry of molecule "${M}": its axial stereochemistry would read differently (${detail}).`];

  it("is the OpenChemLib adapter the app loads, with both axial perceivers", () => {
    expect(engine.perceiveStereoCentersFromMolfile).toBe(oclAdapter.perceiveStereoCentersFromMolfile);
    expect(engine.perceiveDoubleBondStereoFromMolfile).toBe(oclAdapter.perceiveDoubleBondStereoFromMolfile);
    expect(engine.perceiveUnrepresentableStereo).toBe(oclAdapter.perceiveUnrepresentableStereo);
    expect(engine.assertConstrainedLayoutIdentity).toBe(oclAdapter.assertConstrainedLayoutIdentity);
  });

  /**
   * Penta-2,3-diene with explicit hydrogens, C1-C2=C3=C4-C5: "a3" is the allene centre. The C4 end
   * is wedged (C5 toward the viewer, its H away); the C2 end lies flat, methyl "a1" at `methyl` and
   * hydrogen "h2" at `hydrogen`. Which side of the axis line (y = 300) "a1" is on sets the hand.
   */
  const allene = (methyl: [number, number], hydrogen: [number, number]): MoleculeObject => {
    const molecule = carbonMolecule(
      [["a1", ...methyl], ["a2", 300, 300], ["a3", 322, 300], ["a4", 344, 300], ["a5", 355, 281], ["h2", ...hydrogen], ["h4", 355, 319]],
      [["ab1", "a1", "a2"], ["ab2", "a2", "a3", "double"], ["ab3", "a3", "a4", "double"], ["ab4", "a4", "a5"], ["ab5", "a2", "h2"], ["ab6", "a4", "h4"]]);
    return {
      ...molecule,
      atoms: molecule.atoms.map((atom) => atom.id.startsWith("h") ? { ...atom, element: "H" } : atom),
      bonds: molecule.bonds.map((bond): MoleculeBond => bond.id === "ab4" ? { ...bond, display: { bondStyle: "wedge" } }
        : bond.id === "ab6" ? { ...bond, display: { bondStyle: "hashed" } } : bond)
    };
  };
  const alleneBefore = () => documentOf(allene([289, 281], [289, 319]));
  /** The methyl moved to a new position on the same side of the axis: the same hand. */
  const alleneKept = () => documentOf(allene([284, 287], [289, 319]));
  /** The flat end's methyl and hydrogen swapped across the axis, the wedges unchanged: the other hand. */
  const alleneInverted = () => documentOf(allene([289, 319], [289, 281]));

  it("reads the wedged penta-2,3-diene as a defined allene axis", () => {
    const before = alleneBefore();
    const molfile = stereoPerceptionMolfile(moleculeOf(before));
    // The real perceiver reports the allene centre (input atom index 2, "a3") and no atropisomer axis.
    expect(engine.perceiveUnrepresentableStereo!(molfile)).toEqual({ alleneAtoms: [2], atropisomerBonds: [] });
    // The centre perceiver reads it as an unspecified centre on purpose; the hand lives in the idcode.
    expect(engine.perceiveStereoCentersFromMolfile(molfile)[2]).toEqual({ isStereoCenter: true, descriptor: "unspecified" });
    const flat = documentOf({ ...moleculeOf(before), bonds: moleculeOf(before).bonds.map(({ display: _display, ...bond }) => bond) });
    expect(reading(flat).smiles).toBe("CC=C=CC");
    expect(reading(before).smiles).toBe("CC=[C@@]=CC");
    expect(reading(alleneKept()).smiles).toBe("CC=[C@@]=CC");
    expect(reading(alleneInverted()).smiles).toBe("CC=[C@]=CC");
    expect(reading(alleneInverted()).formula).toBe(reading(before).formula);
  });

  it("commits a non-rigid re-layout of the allene that keeps its axis", () => {
    const before = alleneBefore();
    const after = alleneKept();
    expect(reading(after).idcode).toBe(reading(before).idcode);
    expect(preserving(before, after)).toEqual([]);
  });

  it("refuses a re-layout that inverts the allene axis, naming the allene centre", () => {
    const before = alleneBefore();
    const after = alleneInverted();
    expect(reading(after).idcode).not.toBe(reading(before).idcode);
    expect(preserving(before, after)).toEqual(refusal(`the allene centre at atom "a3"`));
    // Under a move, too.
    expect(funnel(before, after, selectionTransformChemistry("move"))).toEqual([
      `Cannot move without changing the chemistry of molecule "${M}": its axial stereochemistry would read differently ` +
      `(the allene centre at atom "a3").`]);
  });

  /**
   * The defined biaryl, with the ring at the axis end that carries no wedge: its atom ids, and a
   * re-layout of only those atoms (`map`, given coordinates relative to that axis atom and the unit
   * vector along the axis from the wedged end).
   */
  function biarylHalf() {
    const defined = definedAtropisomer();
    const molecule = moleculeOf(defined.document);
    const near = defined.wedged.fromAtomId;
    const far = defined.axis.fromAtomId === near ? defined.axis.toAtomId : defined.axis.fromAtomId;
    const half = new Set([far]);
    for (let frontier = [far]; frontier.length > 0;) {
      const next: string[] = [];
      for (const atomId of frontier) {
        for (const bond of molecule.bonds) {
          if (bond.id === defined.axis.id) continue;
          const other = bond.fromAtomId === atomId ? bond.toAtomId : bond.toAtomId === atomId ? bond.fromAtomId : undefined;
          if (other === undefined || half.has(other)) continue;
          half.add(other);
          next.push(other);
        }
      }
      frontier = next;
    }
    const atom = (id: string) => molecule.atoms.find((candidate) => candidate.id === id)!;
    const origin = atom(far);
    const length = Math.hypot(origin.x - atom(near).x, origin.y - atom(near).y);
    const ux = (origin.x - atom(near).x) / length, uy = (origin.y - atom(near).y) / length;
    /** Re-lay the far half: `map` takes (along, across) the axis from the far axis atom and returns the new (along, across). */
    const relayout = (map: (along: number, across: number) => [number, number]) => mapAtoms(defined.document, (candidate) => {
      if (!half.has(candidate.id)) return candidate;
      const dx = candidate.x - origin.x, dy = candidate.y - origin.y;
      const [along, across] = map(dx * ux + dy * uy, -dx * uy + dy * ux);
      return { ...candidate, x: origin.x + along * ux - across * uy, y: origin.y + along * uy + across * ux };
    });
    return { ...defined, near, far, half, relayout };
  }

  it("reads the hindered biaryl's axis with the real engine, and its half is one ring and two substituents", () => {
    const { document, axis, half } = biarylHalf();
    expect(engine.perceiveUnrepresentableStereo!(stereoPerceptionMolfile(moleculeOf(document))).atropisomerBonds)
      .toEqual([moleculeOf(document).bonds.findIndex((bond) => bond.id === axis.id)]);
    // One benzene ring (6) with its methyl and hydroxyl (2) on the far side; the other 8 heavy atoms stay.
    expect(half.size).toBe(8);
    expect(moleculeOf(document).atoms).toHaveLength(16);
  });

  it("commits a non-rigid re-layout of the biaryl that keeps its axis (the far ring turned 12 degrees)", () => {
    const { document: before, relayout } = biarylHalf();
    const angle = (12 * Math.PI) / 180;
    const after = relayout((along, across) => [along * Math.cos(angle) - across * Math.sin(angle), along * Math.sin(angle) + across * Math.cos(angle)]);
    expect(reading(after).idcode).toBe(reading(before).idcode);
    expect(preserving(before, after)).toEqual([]);
  });

  it("refuses a re-layout that inverts the biaryl axis (the far ring's substituents swapped across it), naming the axis", () => {
    const { document: before, relayout, axis } = biarylHalf();
    const after = relayout((along, across) => [along, -across]);
    const was = reading(before), now = reading(after);
    expect(now.smiles).toBe(was.smiles);
    expect(now.formula).toBe(was.formula);
    expect(now.idcode).not.toBe(was.idcode);
    expect(new Set([was.axes[0], now.axes[0]])).toEqual(new Set([Molecule.cBondParityEor1, Molecule.cBondParityZor2]));
    expect(preserving(before, after)).toEqual(refusal(`the atropisomer axis between atoms "${axis.fromAtomId}" and "${axis.toAtomId}"`));
  });
});

// Codex security review, PR #528 (P2, "Bound atropisomer scans on imported graphs"): the engine-free
// scan for possible atropisomer axes walked rings with no bound on breadth, for the neighbours of
// both ends of every single bond, so a crafted star-shaped graph made every commit do cubic work.
describe("the engine-free stereo scan does a bounded amount of work on any imported graph", () => {
  /** A tree of `size` carbons, single bonds only: the root has three branches, inner atoms three or four bonds. */
  function tree(size: number): MoleculeObject {
    const atoms: [string, number, number][] = [["t0", 0, 0]];
    const bonds: [string, string, string][] = [];
    for (let parent = 0; atoms.length < size; parent++) {
      const children = parent === 0 ? 3 : parent % 2 === 0 ? 3 : 2;
      for (let child = 0; child < children && atoms.length < size; child++) {
        const id = `t${atoms.length}`;
        atoms.push([id, atoms.length * 7, parent * 5]);
        bonds.push([`tb${bonds.length}`, `t${parent}`, id]);
      }
    }
    return carbonMolecule(atoms, bonds);
  }

  /** One carbon centre with a single bond to each other atom, every bond drawn from the centre (the review's sample shape). */
  function star(size: number): MoleculeObject {
    const atoms: [string, number, number][] = [["s0", 0, 0]];
    for (let index = 1; index < size; index++) {
      const angle = (2 * Math.PI * index) / (size - 1);
      atoms.push([`s${index}`, 100 * Math.cos(angle), 100 * Math.sin(angle)]);
    }
    return carbonMolecule(atoms, atoms.slice(1).map(([id], index): [string, string, string] => [`sb${index}`, "s0", id]));
  }

  it("scans a 3,000-atom tree within the limit, and finds nothing that may carry stereo", () => {
    const molecule = tree(3000);
    expect(molecule.atoms).toHaveLength(3000);
    const scan = engineFreeStereoScanForTests(molecule);
    expect(scan.visited).toBeLessThanOrEqual(STEREO_SCAN_ENTRY_LIMIT);
    expect(scan.limitReached).toBe(false);
    expect(scan.mayCarryStereo).toBe(false);
  });

  it("scans a 400-atom star within the same limit", () => {
    const molecule = star(400);
    expect(molecule.bonds.every((bond) => bond.fromAtomId === "s0")).toBe(true);
    const scan = engineFreeStereoScanForTests(molecule);
    expect(scan.visited).toBeLessThanOrEqual(STEREO_SCAN_ENTRY_LIMIT);
    expect(scan.limitReached).toBe(false);
    expect(scan.mayCarryStereo).toBe(false);
  });

  it("answers that the molecule may carry stereo when the limit is reached", () => {
    const scan = engineFreeStereoScanForTests(tree(3000), 10);
    expect(scan.limitReached).toBe(true);
    expect(scan.visited).toBeLessThanOrEqual(10);
    expect(scan.mayCarryStereo).toBe(true);
  });

  it("keeps the biaryl answers: a hindered biaryl may carry an axis, biphenyl does not", () => {
    const { plainDocument } = definedAtropisomer();
    const hindered = engineFreeStereoScanForTests(moleculeOf(plainDocument));
    expect(hindered.mayCarryStereo).toBe(true);
    expect(hindered.limitReached).toBe(false);
    const biphenyl = engineFreeStereoScanForTests(moleculeOf(biarylDocument("c1ccccc1-c1ccccc1")));
    expect(biphenyl.limitReached).toBe(false);
    // Biphenyl's aromatic bonds are in six-membered rings: no E/Z, and no hindered axis.
    expect(biphenyl.mayCarryStereo).toBe(false);
  });
});
