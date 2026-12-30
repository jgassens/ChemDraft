// Writes src/fixtures/preparedLabelPlanner.reference.json from the trusted cd16d8476 planner.
// Run against a checkout of that commit, for example:
//   node --import tsx packages/layout-engine/scripts/generatePreparedLabelPlannerReference.ts \
//     /tmp/chemdraft-label-reference/packages/layout-engine/src/index.ts
// The input module must be cd16d8476's planner, never the optimized planner under test.

import { realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
import type { AtomLabelBondDirection, AtomLabelLayout, AtomLabelPlan } from "../src/index";
import { quatFromAxisAngle, quatMultiply, quatNormalize, type Quaternion } from "../../../apps/desktop/src/interaction/rotation3d";
import { overlayScale, projectSpin, spinFrameMolecule, type SpinProjection } from "../../../apps/desktop/src/interaction/spinOverlay";

const COMMIT = "cd16d8476";
const PRECISION = 6;
const triad = "N[C@@H](CO)C(=O)N[C@@H](CCCCN)C(=O)N[C@@H](CC(=O)O)C(=O)";
const peptideSmiles = `${triad.repeat(19)}O`;
const chargedTriad = "N[C@@H](CO)C(=O)N[C@@H](CCCC[NH3+])C(=O)N[C@@H](CC(=O)[O-])C(=O)";
const chargedPeptideSmiles = `[NH3+]${chargedTriad.slice(1)}${chargedTriad.repeat(18)}[O-]`;

interface TrustedPlanner {
  planMoleculeAtomLabels(
    object: MoleculeObject,
    resolution?: undefined,
    atomIds?: ReadonlySet<string>,
    drawingStyle?: NativeDrawingStyle,
    atomLabelStyles?: ReadonlyMap<string, NativeDrawingStyle>
  ): AtomLabelPlan[];
  atomLabelReadsBondDirections(label: string): boolean;
  atomOfDrawnLabel(atom: MoleculeAtom, anchor: AtomLabelPlan["labelAnchor"]): MoleculeAtom;
  atomLabelBondDirections(
    atom: MoleculeAtom,
    bonds: MoleculeObject["bonds"],
    atomById: ReadonlyMap<string, MoleculeAtom>,
    drawingStyle: NativeDrawingStyle,
    options: { molecule: MoleculeObject; room?: { x: number; y: number } }
  ): AtomLabelBondDirection[];
}

interface ReferenceFrame {
  points: [number, number][];
  displays: (MoleculeObject["bonds"][number]["display"] | null)[];
  plans: Record<string, unknown>[];
  signBonds: unknown[];
}

interface ReferenceCase {
  name: string;
  styles: unknown[];
  layouts: unknown[];
  frames: ReferenceFrame[];
}

function pasted(smiles: string): MoleculeObject {
  return createSmilesMolecule(createEmptyDocument(), { x: 300, y: 300 },
    pastedStructureDepictionFromMolfile(depictSmiles2D(smiles).molfile), smiles);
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

function rounded(value: number): number {
  return Number(value.toFixed(PRECISION));
}

function roundNumbers<T>(value: T): T {
  if (typeof value === "number") return rounded(value) as T;
  if (Array.isArray(value)) return value.map(roundNumbers) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roundNumbers(item)])) as T;
  }
  return value;
}

function roundedFrame(frame: MoleculeObject): MoleculeObject {
  return {
    ...frame,
    atoms: frame.atoms.map((atom) => ({ ...atom, x: rounded(atom.x), y: rounded(atom.y) }))
  };
}

function intern(values: unknown[], ids: Map<string, number>, value: unknown): number {
  const key = JSON.stringify(value);
  let id = ids.get(key);
  if (id === undefined) {
    id = values.length;
    values.push(value);
    ids.set(key, id);
  }
  return id;
}

function recordFrame(
  planner: TrustedPlanner,
  source: MoleculeObject,
  inputFrame: MoleculeObject,
  drawingStyle: NativeDrawingStyle,
  atomLabelStyles: ReadonlyMap<string, NativeDrawingStyle>,
  styles: unknown[],
  styleIds: Map<string, number>,
  layouts: unknown[],
  layoutIds: Map<string, number>
): ReferenceFrame {
  const frame = roundedFrame(inputFrame);
  const plans = planner.planMoleculeAtomLabels(frame, undefined, undefined, drawingStyle, atomLabelStyles);
  const atomIndices = new Map(source.atoms.map((atom, index) => [atom.id, index] as const));
  const atomById = new Map(frame.atoms.map((atom) => [atom.id, atom] as const));
  const signBonds: unknown[] = frame.atoms.map(() => null);
  const serialized = plans.map((plan) => {
    const { atom, layout, drawingStyle: planStyle, ...rest } = plan;
    if (planner.atomLabelReadsBondDirections(plan.label)) {
      const labeled = planner.atomOfDrawnLabel(atom, plan.labelAnchor);
      signBonds[atomIndices.get(atom.id)!] = roundNumbers(planner.atomLabelBondDirections(
        labeled, frame.bonds, atomById, planStyle,
        { molecule: frame, ...(plan.labelAnchor?.inChain?.room ? { room: plan.labelAnchor.inChain.room } : {}) }
      ));
    }
    return {
      atomIndex: atomIndices.get(atom.id)!,
      ...roundNumbers(rest),
      drawingStyle: intern(styles, styleIds, roundNumbers(planStyle)),
      layout: intern(layouts, layoutIds, roundNumbers(layout))
    };
  });
  return {
    points: frame.atoms.map((atom) => [atom.x, atom.y]),
    displays: frame.bonds.map((bond) => bond.display ?? null),
    plans: serialized,
    signBonds
  };
}

function makeCase(
  planner: TrustedPlanner,
  name: string,
  source: MoleculeObject,
  inputs: readonly { frame: MoleculeObject; drawingStyle?: NativeDrawingStyle }[]
): ReferenceCase {
  const styles: unknown[] = [], layouts: unknown[] = [];
  const styleIds = new Map<string, number>(), layoutIds = new Map<string, number>();
  const styleCache = new Map<NativeDrawingStyle, ReadonlyMap<string, NativeDrawingStyle>>();
  const records = inputs.map(({ frame, drawingStyle = nativeDrawingStyleFromObjectStyle(source.style) }) => {
    let atomLabelStyles = styleCache.get(drawingStyle);
    if (!atomLabelStyles) {
      const sourcePlans = planner.planMoleculeAtomLabels(source, undefined, undefined, drawingStyle);
      atomLabelStyles = new Map(sourcePlans.map((plan) => [plan.atom.id, plan.drawingStyle]));
      styleCache.set(drawingStyle, atomLabelStyles);
    }
    return recordFrame(planner, source, frame, drawingStyle, atomLabelStyles, styles, styleIds, layouts, layoutIds);
  });
  return { name, styles, layouts, frames: records };
}

async function generate(referencePath: string): Promise<void> {
  const planner = await import(pathToFileURL(referencePath).href) as TrustedPlanner;
  const cases: ReferenceCase[] = [];
  for (const [name, smiles] of [["peptide", peptideSmiles], ["charged peptide", chargedPeptideSmiles]] as const) {
    const source = pasted(smiles);
    cases.push(makeCase(planner, name, source,
      projections(source).map((projection) => ({ frame: spinFrameMolecule(source, projection) }))));
  }
  const staticCases: [string, MoleculeObject][] = [
    ["NH2-F at 160 degrees with F at 24 px", pair({ element: "N" }, { element: "F" }, 160, 22, { atomLabelFontSizes: { c0: 24 } })],
    ["coupled 15NH2-NH2 at 20 degrees", pair({ element: "N", isotope: 15 }, { element: "N" }, 20)],
    ["NH2-O- at 150 degrees", pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20)],
    ["movable centred NH+", pair({ element: "N", formalCharge: 1 }, { element: "C" }, 150, 18)],
    ["isotope-prefixed 15NH+", pair({ element: "N", isotope: 15, formalCharge: 1 }, { element: "C" }, 150, 18)],
    ["impossible 15NH2-F at 45 degrees with F at 24 px", pair({ element: "N", isotope: 15 }, { element: "F" }, 45, 22, { atomLabelFontSizes: { c0: 24 } })],
    ["typed hydride", pair({ element: "NH2", labelLiteral: true }, { element: "C" }, 150)],
    ["typed terminal ammonium", pair({ element: "NH3", labelLiteral: true, formalCharge: 1 }, { element: "C" }, 0)],
    ["typed unread group", pair({ element: "N(CH3)2", labelLiteral: true }, { element: "C" }, 15)]
  ];
  for (const [name, source] of staticCases) cases.push(makeCase(planner, name, source, [{ frame: source }]));

  const mixed = star({ element: "N", formalCharge: 1 }, [150, 240], {
    atomLabelFontFamilies: { a: "Courier New", c0: "Arial" },
    atomLabelFontSizes: { a: 18, c0: 24 },
    atomLabelFontWeights: { c1: 700 },
    atomLabelBondClearances: { a: 2 },
    bondStrokeWidths: { b0: 3 },
    bondBoldWidths: { b1: 4 }
  });
  cases.push(makeCase(planner, "mixed per-atom and per-bond styles", mixed, [{ frame: mixed }]));

  const hashed = star({ element: "N" }, [150, 240]);
  hashed.bonds = hashed.bonds.map((bond, index) => ({
    ...bond,
    display: { bondStyle: index === 0 ? "hashed" as const : "wedge" as const }
  }));
  cases.push(makeCase(planner, "hashed and wedge bonds", hashed, [{ frame: hashed }]));

  const double = star({ element: "N" }, [150, 240]);
  double.bonds[0] = { ...double.bonds[0]!, order: "double", display: { doubleBondSide: "left" } };
  const turned = {
    ...double,
    bonds: double.bonds.map((bond, index) => index === 0
      ? { ...bond, display: { ...bond.display, doubleBondSide: "right" as const } }
      : bond)
  };
  cases.push(makeCase(planner, "changed double-bond side", double, [{ frame: double }, { frame: turned }]));

  const display = pair({ element: "N", formalCharge: 1 }, { element: "C" }, 150, 18);
  const bold = { ...display, bonds: display.bonds.map((bond) => ({ ...bond, display: { bondStyle: "bold" as const } })) };
  cases.push(makeCase(planner, "changed bond display style", display, [{ frame: display }, { frame: bold }]));

  const changing = pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20);
  const ordinary = nativeDrawingStyleFromObjectStyle(changing.style);
  const larger = { ...ordinary, atomLabelFontSizePx: ordinary.atomLabelFontSizePx + 3 };
  const monospace = { ...larger, atomLabelFontFamily: "Courier New" };
  cases.push(makeCase(planner, "style and font changes", changing, [
    { frame: changing }, { frame: changing },
    { frame: changing, drawingStyle: larger }, { frame: changing, drawingStyle: larger },
    { frame: changing, drawingStyle: monospace }, { frame: changing, drawingStyle: monospace }
  ]));

  const fixture = { commit: COMMIT, precision: PRECISION, cases };
  writeFileSync(new URL("../src/fixtures/preparedLabelPlanner.reference.json", import.meta.url),
    `{"commit":${JSON.stringify(COMMIT)},"precision":${PRECISION},"cases":[\n${cases.map((entry) => JSON.stringify(entry)).join(",\n")}\n]}\n`);
  console.log(`Wrote ${cases.length} cases from ${COMMIT}: ${fixture.cases.reduce((sum, entry) => sum + entry.frames.length, 0)} frames.`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const referencePath = process.argv[2];
  if (!referencePath) throw new Error("Pass the path to cd16d8476's packages/layout-engine/src/index.ts.");
  await generate(resolve(referencePath));
}
