import {
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  nativeDrawingStyleFromObjectStyle,
  stylePresetToObjectStyle,
  type MoleculeAtom,
  type MoleculeObject,
  type NativeDrawingStyle
} from "@chemdraft/chem-core";
import { createSmilesMolecule, pastedStructureDepictionFromMolfile } from "@chemdraft/document-workflow-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { describe, expect, it } from "vitest";
import { overlayScale, projectSpin, spinFrameMolecule, type SpinProjection } from "../../../apps/desktop/src/interaction/spinOverlay";
import { quatFromAxisAngle, quatMultiply, quatNormalize, type Quaternion } from "../../../apps/desktop/src/interaction/rotation3d";
import {
  planMoleculeAtomLabels,
  planMoleculeAtomLabelsReferenceForTesting,
  prepareMoleculeAtomLabelPlanner,
  type PreparedMoleculeAtomLabelFrame
} from "./index";

const triad = "N[C@@H](CO)C(=O)N[C@@H](CCCCN)C(=O)N[C@@H](CC(=O)O)C(=O)";
const peptideSmiles = `${triad.repeat(19)}O`;
const chargedTriad = "N[C@@H](CO)C(=O)N[C@@H](CCCC[NH3+])C(=O)N[C@@H](CC(=O)[O-])C(=O)";
const chargedPeptideSmiles = `[NH3+]${chargedTriad.slice(1)}${chargedTriad.repeat(18)}[O-]`;

function pasted(smiles: string): MoleculeObject {
  return createSmilesMolecule(createEmptyDocument(), { x: 300, y: 300 },
    pastedStructureDepictionFromMolfile(depictSmiles2D(smiles).molfile), smiles);
}

function frames(count: number): Quaternion[] {
  const step = quatFromAxisAngle([0.3, 1, 0.2], 0.09);
  const quats: Quaternion[] = [quatNormalize(quatFromAxisAngle([1, 0, 0], 0.25))];
  while (quats.length < count) quats.push(quatNormalize(quatMultiply(step, quats[quats.length - 1]!)));
  return quats;
}

function projections(source: MoleculeObject): SpinProjection[] {
  const atomIndex = new Map(source.atoms.map((atom, index) => [atom.id, index] as const));
  const bondPairs = source.bonds.flatMap((bond) => {
    const from = atomIndex.get(bond.fromAtomId), to = atomIndex.get(bond.toAtomId);
    return from === undefined || to === undefined ? [] : [[from, to] as [number, number]];
  });
  const coords3d = new Float64Array(source.atoms.length * 3);
  source.atoms.forEach((atom, index) => {
    coords3d[index * 3] = atom.x / 20;
    coords3d[index * 3 + 1] = -atom.y / 20;
    coords3d[index * 3 + 2] = Math.sin(index * 0.7) * 0.8;
  });
  const points = source.atoms.map((atom) => ({ x: atom.x, y: atom.y }));
  const placement = {
    centerX: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    centerY: points.reduce((sum, point) => sum + point.y, 0) / points.length,
    scale: overlayScale(points, coords3d, bondPairs)
  };
  return frames(31).map((quat) => projectSpin(coords3d, bondPairs, quat, placement));
}

function preparedFrame(
  source: MoleculeObject,
  frame: MoleculeObject,
  drawingStyle = nativeDrawingStyleFromObjectStyle(source.style)
): { optimized: PreparedMoleculeAtomLabelFrame; reference: ReturnType<typeof planMoleculeAtomLabels> } {
  const sourcePlans = planMoleculeAtomLabels(source);
  const atomLabelStyles = new Map(sourcePlans.map((plan) => [plan.atom.id, plan.drawingStyle]));
  const labelledAtomIds = new Set(sourcePlans.map((plan) => plan.atom.id));
  return {
    optimized: prepareMoleculeAtomLabelPlanner(source, drawingStyle, atomLabelStyles, labelledAtomIds).plan(frame),
    reference: planMoleculeAtomLabelsReferenceForTesting(frame, drawingStyle, atomLabelStyles)
  };
}

function expectSamePlans(source: MoleculeObject, frame = source, drawingStyle?: NativeDrawingStyle): void {
  const { optimized, reference } = preparedFrame(source, frame, drawingStyle);
  expect(optimized.plans).toStrictEqual(reference);
  const referenceAtomIds = new Set(reference.map((plan) => plan.atom.id));
  expect(optimized.plans.map((plan) => plan.atom.id)).toStrictEqual(reference.map((plan) => plan.atom.id));
  optimized.plans.forEach((plan) => {
    const index = frame.atoms.findIndex((atom) => atom.id === plan.atom.id);
    if (plan.charge) expect(optimized.signBonds[index]).toBeDefined();
    expect(referenceAtomIds.has(plan.atom.id)).toBe(true);
  });
}

function pair(
  atom: Partial<MoleculeAtom>,
  other: Partial<MoleculeAtom>,
  degrees: number,
  length = 22,
  style: Record<string, unknown> = {}
): MoleculeObject {
  const angle = degrees * Math.PI / 180;
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 520, height: 520, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: { ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset), ...style },
    atoms: [
      { id: "a", element: "N", x: 260, y: 260, formalCharge: 0, ...atom },
      { id: "c0", element: "C", formalCharge: 0,
        x: 260 + length * Math.cos(angle), y: 260 + length * Math.sin(angle), ...other }
    ],
    bonds: [{ id: "b0", fromAtomId: "a", toAtomId: "c0", order: "single" }]
  };
}

function star(atom: Partial<MoleculeAtom>, directions: readonly number[], style: Record<string, unknown> = {}): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 520, height: 520, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: { ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset), ...style },
    atoms: [{ id: "a", element: "N", x: 260, y: 260, formalCharge: 0, ...atom },
      ...directions.map((degrees, index): MoleculeAtom => ({
        id: `c${index}`, element: "C", formalCharge: 0,
        x: 260 + 22 * Math.cos(degrees * Math.PI / 180), y: 260 + 22 * Math.sin(degrees * Math.PI / 180)
      }))],
    bonds: directions.map((_, index) => ({ id: `b${index}`, fromAtomId: "a", toAtomId: `c${index}`, order: "single" as const }))
  };
}

describe("prepared molecule atom label planner", () => {
  it.each([
    { name: "peptide", smiles: peptideSmiles },
    { name: "charged peptide", smiles: chargedPeptideSmiles }
  ])("matches the reference bit for bit on all 31 benchmark frames: $name", ({ smiles }) => {
    const source = pasted(smiles);
    for (const projection of projections(source)) {
      expectSamePlans(source, spinFrameMolecule(source, projection));
    }
  }, 120_000);

  it.each([
    { name: "NH2-F at 160 degrees with F at 24 px", molecule: pair({ element: "N" }, { element: "F" }, 160, 22, { atomLabelFontSizes: { c0: 24 } }) },
    { name: "coupled 15NH2-NH2 at 20 degrees", molecule: pair({ element: "N", isotope: 15 }, { element: "N" }, 20) },
    { name: "NH2-O- at 150 degrees", molecule: pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20) },
    { name: "movable centred NH+", molecule: pair({ element: "N", formalCharge: 1 }, { element: "C" }, 150, 18) },
    { name: "isotope-prefixed 15NH+", molecule: pair({ element: "N", isotope: 15, formalCharge: 1 }, { element: "C" }, 150, 18) },
    { name: "impossible 15NH2-F at 45 degrees with F at 24 px", molecule: pair({ element: "N", isotope: 15 }, { element: "F" }, 45, 22, { atomLabelFontSizes: { c0: 24 } }) },
    { name: "typed hydride", molecule: pair({ element: "NH2", labelLiteral: true }, { element: "C" }, 150) },
    { name: "typed terminal ammonium", molecule: pair({ element: "NH3", labelLiteral: true, formalCharge: 1 }, { element: "C" }, 0) },
    { name: "typed unread group", molecule: pair({ element: "N(CH3)2", labelLiteral: true }, { element: "C" }, 15) }
  ])("matches the reference on $name", ({ molecule }) => {
    expectSamePlans(molecule);
  });

  it("matches the reference with mixed per-atom and per-bond styles", () => {
    const molecule = star({ element: "N", formalCharge: 1 }, [150, 240], {
      atomLabelFontFamilies: { a: "Courier New", c0: "Arial" },
      atomLabelFontSizes: { a: 18, c0: 24 },
      atomLabelFontWeights: { c1: 700 },
      atomLabelBondClearances: { a: 2 },
      bondStrokeWidths: { b0: 3 },
      bondBoldWidths: { b1: 4 }
    });
    expectSamePlans(molecule);
  });

  it("matches the reference on hashed and wedge bonds", () => {
    const molecule = star({ element: "N" }, [150, 240]);
    molecule.bonds = molecule.bonds.map((bond, index) => ({
      ...bond,
      display: { bondStyle: index === 0 ? "hashed" as const : "wedge" as const }
    }));
    expectSamePlans(molecule);
  });

  it("rebinds a changed double-bond side on every frame", () => {
    const molecule = star({ element: "N" }, [150, 240]);
    molecule.bonds[0] = { ...molecule.bonds[0]!, order: "double", display: { doubleBondSide: "left" } };
    expectSamePlans(molecule);
    const turned = {
      ...molecule,
      bonds: molecule.bonds.map((bond, index) => index === 0
        ? { ...bond, display: { ...bond.display, doubleBondSide: "right" as const } }
        : bond)
    };
    expectSamePlans(molecule, turned);
  });

  it("invalidates prepared layouts when style or font changes", () => {
    const source = pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20);
    const ordinary = nativeDrawingStyleFromObjectStyle(source.style);
    const larger = { ...ordinary, atomLabelFontSizePx: ordinary.atomLabelFontSizePx + 3 };
    const monospace = { ...larger, atomLabelFontFamily: "Courier New" };
    expectSamePlans(source, source, larger);
    expectSamePlans(source, source, monospace);
  });
});
