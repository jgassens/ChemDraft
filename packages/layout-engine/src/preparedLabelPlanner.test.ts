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
import {
  planMoleculeAtomLabels,
  prepareMoleculeAtomLabelPlanner,
  type PreparedMoleculeAtomLabelPlanner
} from "./index";
import reference from "./fixtures/preparedLabelPlanner.reference.json";

const triad = "N[C@@H](CO)C(=O)N[C@@H](CCCCN)C(=O)N[C@@H](CC(=O)O)C(=O)";
const peptideSmiles = `${triad.repeat(19)}O`;
const chargedTriad = "N[C@@H](CO)C(=O)N[C@@H](CCCC[NH3+])C(=O)N[C@@H](CC(=O)[O-])C(=O)";
const chargedPeptideSmiles = `[NH3+]${chargedTriad.slice(1)}${chargedTriad.repeat(18)}[O-]`;

interface ReferencePlan extends Record<string, unknown> {
  atomIndex: number;
  drawingStyle: number;
  layout: number;
}

interface ReferenceFrame {
  points: [number, number][];
  displays: (MoleculeObject["bonds"][number]["display"] | null)[];
  plans: ReferencePlan[];
  signBonds: unknown[];
}

interface ReferenceCase {
  name: string;
  styles: NativeDrawingStyle[];
  layouts: unknown[];
  frames: ReferenceFrame[];
}

const fixture = reference as unknown as { commit: string; precision: number; cases: ReferenceCase[] };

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

function sourceForCase(name: string): MoleculeObject {
  if (name === "peptide") return pasted(peptideSmiles);
  if (name === "charged peptide") return pasted(chargedPeptideSmiles);
  const staticCases: Record<string, () => MoleculeObject> = {
    "NH2-F at 160 degrees with F at 24 px": () => pair({ element: "N" }, { element: "F" }, 160, 22, { atomLabelFontSizes: { c0: 24 } }),
    "coupled 15NH2-NH2 at 20 degrees": () => pair({ element: "N", isotope: 15 }, { element: "N" }, 20),
    "NH2-O- at 150 degrees": () => pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20),
    "movable centred NH+": () => pair({ element: "N", formalCharge: 1 }, { element: "C" }, 150, 18),
    "isotope-prefixed 15NH+": () => pair({ element: "N", isotope: 15, formalCharge: 1 }, { element: "C" }, 150, 18),
    "impossible 15NH2-F at 45 degrees with F at 24 px": () => pair({ element: "N", isotope: 15 }, { element: "F" }, 45, 22, { atomLabelFontSizes: { c0: 24 } }),
    "typed hydride": () => pair({ element: "NH2", labelLiteral: true }, { element: "C" }, 150),
    "typed terminal ammonium": () => pair({ element: "NH3", labelLiteral: true, formalCharge: 1 }, { element: "C" }, 0),
    "typed unread group": () => pair({ element: "N(CH3)2", labelLiteral: true }, { element: "C" }, 15),
    "mixed per-atom and per-bond styles": () => star({ element: "N", formalCharge: 1 }, [150, 240], {
      atomLabelFontFamilies: { a: "Courier New", c0: "Arial" },
      atomLabelFontSizes: { a: 18, c0: 24 },
      atomLabelFontWeights: { c1: 700 },
      atomLabelBondClearances: { a: 2 },
      bondStrokeWidths: { b0: 3 },
      bondBoldWidths: { b1: 4 }
    }),
    "hashed and wedge bonds": () => {
      const molecule = star({ element: "N" }, [150, 240]);
      molecule.bonds = molecule.bonds.map((bond, index) => ({
        ...bond,
        display: { bondStyle: index === 0 ? "hashed" as const : "wedge" as const }
      }));
      return molecule;
    },
    "changed double-bond side": () => {
      const molecule = star({ element: "N" }, [150, 240]);
      molecule.bonds[0] = { ...molecule.bonds[0]!, order: "double", display: { doubleBondSide: "left" } };
      return molecule;
    },
    "changed bond display style": () => pair({ element: "N", formalCharge: 1 }, { element: "C" }, 150, 18),
    "style and font changes": () => pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20)
  };
  const make = staticCases[name];
  if (!make) throw new Error(`No source builder for reference case ${name}`);
  return make();
}

function frameFromReference(source: MoleculeObject, record: ReferenceFrame): MoleculeObject {
  return {
    ...source,
    rotation: 0,
    atoms: source.atoms.map((atom, index) => ({ ...atom, x: record.points[index]![0], y: record.points[index]![1] })),
    bonds: source.bonds.map((bond, index) => ({ ...bond, display: record.displays[index] ?? undefined }))
  };
}

function roundNumbers<T>(value: T): T {
  if (typeof value === "number") return Number(value.toFixed(fixture.precision)) as T;
  if (Array.isArray(value)) return value.map(roundNumbers) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, roundNumbers(item)])) as T;
  }
  return value;
}

function plannerFor(
  source: MoleculeObject,
  drawingStyle: NativeDrawingStyle
): PreparedMoleculeAtomLabelPlanner {
  const sourcePlans = planMoleculeAtomLabels(source, undefined, undefined, drawingStyle);
  return prepareMoleculeAtomLabelPlanner(source, drawingStyle,
    new Map(sourcePlans.map((plan) => [plan.atom.id, plan.drawingStyle])),
    new Set(sourcePlans.map((plan) => plan.atom.id)));
}

function expectFrame(
  entry: ReferenceCase,
  record: ReferenceFrame,
  source: MoleculeObject,
  planner: PreparedMoleculeAtomLabelPlanner
): void {
  const frame = frameFromReference(source, record);
  const actual = planner.plan(frame);
  const actualPlans = actual.plans.map(({ atom, ...rest }) => roundNumbers({
    atomIndex: frame.atoms.findIndex((candidate) => candidate.id === atom.id), ...rest
  }));
  const expectedPlans = record.plans.map(({ drawingStyle, layout, ...rest }) => ({
    ...rest, drawingStyle: entry.styles[drawingStyle], layout: entry.layouts[layout]
  }));
  expect(actualPlans).toStrictEqual(expectedPlans);
  const signBonds = Array.from({ length: frame.atoms.length }, (_, index) => roundNumbers(actual.signBonds[index] ?? null));
  expect(signBonds).toStrictEqual(record.signBonds);
}

describe("prepared molecule atom label planner", () => {
  it("was generated from the trusted planner", () => {
    expect(fixture.commit).toBe("cd16d8476");
    expect(fixture.cases).toHaveLength(16);
    expect(fixture.cases.filter((entry) => entry.name.includes("peptide")).map((entry) => entry.frames.length)).toEqual([31, 31]);
  });

  it.each(fixture.cases.map((entry) => [entry.name, entry] as const))("matches cd16d8476 with one reused planner: %s", (_name, entry) => {
    const source = sourceForCase(entry.name);
    if (entry.name === "style and font changes") {
      const ordinary = nativeDrawingStyleFromObjectStyle(source.style);
      const larger = { ...ordinary, atomLabelFontSizePx: ordinary.atomLabelFontSizePx + 3 };
      const monospace = { ...larger, atomLabelFontFamily: "Courier New" };
      const planners = [ordinary, larger, monospace].map((style) => plannerFor(source, style));
      entry.frames.forEach((record, index) => expectFrame(entry, record, source, planners[Math.floor(index / 2)]!));
      return;
    }
    const planner = plannerFor(source, nativeDrawingStyleFromObjectStyle(source.style));
    for (const record of entry.frames) expectFrame(entry, record, source, planner);
  }, 120_000);

  it("does not read another preparation's atom data after a charge changes", () => {
    const neutral = pair({ element: "N" }, { element: "C" }, 150, 18);
    const charged = {
      ...neutral,
      atoms: neutral.atoms.map((atom, index) => index === 0 ? { ...atom, formalCharge: 1 } : atom)
    };
    const neutralPlanner = plannerFor(neutral, nativeDrawingStyleFromObjectStyle(neutral.style));
    const chargedPlanner = plannerFor(charged, nativeDrawingStyleFromObjectStyle(charged.style));
    expect(neutralPlanner.plan(neutral).plans.find((plan) => plan.atom.id === "a")?.label).toBe("NH2");
    expect(chargedPlanner.plan(charged).plans.find((plan) => plan.atom.id === "a")?.label).toBe("NH3+");
    expect(neutralPlanner.plan(neutral).plans.find((plan) => plan.atom.id === "a")?.label).toBe("NH2");
  });
});
