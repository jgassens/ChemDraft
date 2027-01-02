// The page's label planner (`planMoleculeAtomLabels`) draws what the trusted cd16d8476 planner drew, on targeted cases of the
// bond floor (P1: a readable bond never disappears under its own hydrogen label) and on frames of a turning peptide, as the
// Spin 3D overlay plans them. The inputs and that planner's plans are in `fixtures/labelPlannerReference.json`, generated once
// from a checkout of cd16d8476 outside the repository; each frame is the molecule as `spinFrameMolecule` gave it, its atoms
// rounded to 0.01 px and its double bonds' sides kept.
//
// The only change from cd16d8476 allowed here is the bond floor's own reading of a label's failing bonds with both of their
// ends (`HydrogenSideFloor.failing`); none of these cases is changed by it.
import { createHash } from "node:crypto";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import reference from "./fixtures/labelPlannerReference.json";
import { type AtomLabelPlan, planMoleculeAtomLabels } from "./index";

interface Expected {
  /** SHA-256 (first 32 hex) of the plans as JSON (`canonical`). */
  digest: string;
  count: number;
  /** Each label ("atomId label anchor"); for a peptide frame only those with an anchor. */
  drawn: string[];
}

interface ReferenceCase {
  name: string;
  molecule: Omit<MoleculeObject, "style"> & { style: number };
  expected: Expected;
}

interface ReferencePeptide {
  name: string;
  id: string;
  style: number;
  /** Each atom's element, space separated; atom i is "a{i}". */
  elements: string;
  /** Formal charges by atom index, where not 0. */
  charges: Record<string, number>;
  /** Bond i ("b{i}"): "from to order [bondStyle]", atoms by index, order "1", "2", "3", "a" or "h". */
  bonds: string[];
  frames: { name: string; xy: number[]; sides: Record<string, "left" | "right" | "center">; expected: Expected }[];
}

const fixture = reference as unknown as {
  commit: string;
  styles: MoleculeObject["style"][];
  cases: ReferenceCase[];
  peptides: ReferencePeptide[];
};

const orders = { 1: "single", 2: "double", 3: "triple", a: "aromatic", h: "hydrogen" } as const;

/** The value with its object keys sorted, undefined members left out and numbers to 6 decimals. */
function canonical(value: unknown): unknown {
  if (typeof value === "number") return Number(value.toFixed(6));
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

const digest = (plans: readonly AtomLabelPlan[]) => createHash("sha256").update(JSON.stringify(canonical(plans))).digest("hex").slice(0, 32);
const drawn = (plans: readonly AtomLabelPlan[], all: boolean) => plans.filter((plan) => all || plan.labelAnchor)
  .map((plan) => `${plan.atom.id} ${plan.label}${plan.labelAnchor ? ` ${JSON.stringify(plan.labelAnchor)}` : ""}`);

function caseMolecule({ molecule }: ReferenceCase): MoleculeObject {
  return { ...molecule, style: fixture.styles[molecule.style]! } as MoleculeObject;
}

function peptideFrame(peptide: ReferencePeptide, frame: ReferencePeptide["frames"][number]): MoleculeObject {
  return {
    id: peptide.id, type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation: 0, structureFormat: "molfile-v2000", structure: "",
    superatoms: [], rGroups: [], style: fixture.styles[peptide.style]!,
    atoms: peptide.elements.split(" ").map((element, index) => ({
      id: `a${index}`, element, x: frame.xy[index * 2]!, y: frame.xy[index * 2 + 1]!, formalCharge: peptide.charges[index] ?? 0
    })),
    bonds: peptide.bonds.map((text, index) => {
      const [from, to, order, bondStyle] = text.split(" ") as [string, string, keyof typeof orders, ("hashed" | "wedge")?];
      const side = frame.sides[index];
      const display = { ...(bondStyle ? { bondStyle } : {}), ...(side ? { doubleBondSide: side } : {}) };
      return { id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: orders[order], ...(Object.keys(display).length ? { display } : {}) };
    })
  } as MoleculeObject;
}

function expectPlans(molecule: MoleculeObject, expected: Expected, all: boolean): void {
  const plans = planMoleculeAtomLabels(molecule);
  // The readable list first, so a difference says which label moved.
  expect(drawn(plans, all)).toEqual(expected.drawn);
  expect(plans).toHaveLength(expected.count);
  expect(digest(plans)).toBe(expected.digest);
}

describe("the label planner draws what cd16d8476 drew", () => {
  it("reads a fixture generated from that planner, small enough to keep", () => {
    expect(fixture.commit).toBe("cd16d8476");
    expect(fixture.cases.length).toBeGreaterThanOrEqual(40);
    expect(fixture.peptides.map(({ name, frames }) => [name, frames.length])).toEqual([["peptide", 4], ["charged peptide", 4]]);
    // The cases the floor moves a label in, and the one it cannot mend, are among them as that planner drew them.
    const byName = new Map(fixture.cases.map((entry) => [entry.name, entry.expected.drawn]));
    expect(byName.get("NH2-F at 160 degrees with F at 24 px")).toEqual(['a NH2 {"side":"start","length":1}', "c0 F"]);
    expect(byName.get("impossible 15NH2-F at 45 degrees with F at 24 px")).toEqual(["a 15NH2", "c0 F"]);
  });

  it.each(fixture.cases.map((entry) => [entry.name, entry] as const))("%s", (_name, entry) => {
    expectPlans(caseMolecule(entry), entry.expected, true);
  });

  it.each(fixture.peptides.flatMap((peptide) => peptide.frames.map((frame) => [frame.name, peptide, frame] as const)))(
    "%s", (_name, peptide, frame) => {
      expectPlans(peptideFrame(peptide, frame), frame.expected, false);
    }, 60_000);
});
