import { describe, expect, it } from "vitest";
import {
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  SketchStylePreset,
  stylePresetToObjectStyle,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  atomLabelBondDirections,
  atomLabelInkBoxes,
  atomLabelLayout,
  atomLabelLayoutsClearOfNeighbourLabels,
  atomLabelRunIsChargeSign,
  nativeRelabelElementAndCharge,
  nativeStatedLabelCharge,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type AtomLabelPlan
} from "./index";
import { elementFragments } from "./testing";

const style = stylePresetToObjectStyle(ChemDraftSyntheticStylePreset);
const center = { x: 300, y: 300 };

type Point = { x: number; y: number };

function molecule(
  element: string,
  formalCharge: number,
  offsets: readonly Point[],
  atom: Partial<MoleculeAtom> = {},
  objectStyle: MoleculeObject["style"] = style
): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], style: objectStyle,
    atoms: [
      { id: "g", element, ...center, formalCharge, labelLiteral: true, ...atom },
      ...offsets.map((offset, index) => ({
        id: `c${index}`, element: "C", x: center.x + offset.x, y: center.y + offset.y, formalCharge: 0
      }))
    ],
    bonds: offsets.map((_, index) => ({ id: `b${index}`, fromAtomId: "g", toAtomId: `c${index}`, order: "single" }))
  };
}

const oneBond = (
  element: string,
  formalCharge: number,
  bond: "left" | "right",
  atom: Partial<MoleculeAtom> = {},
  objectStyle: MoleculeObject["style"] = style
) => molecule(element, formalCharge, [{ x: bond === "left" ? -22 : 22, y: 0 }], atom, objectStyle);
const planOf = (object: MoleculeObject, atomIds?: ReadonlySet<string>): AtomLabelPlan =>
  planMoleculeAtomLabels(object, undefined, atomIds).find((plan) => plan.atom.id === "g")!;
const scriptsOf = (plan: AtomLabelPlan) => plan.layout.runs.map(({ text, script }) => ({ text, script }));
const at = (degrees: number): Point => ({ x: 22 * Math.cos(degrees * Math.PI / 180), y: 22 * Math.sin(degrees * Math.PI / 180) });

function expectCountAndSign(plan: AtomLabelPlan, count: string, sign: string) {
  expect(plan.layout.runs.at(-1)).toMatchObject({ text: sign, script: "superscript" });
  const counts = plan.layout.runs.filter((run) => run.text === count);
  expect(counts.length).toBeGreaterThan(0);
  expect(counts.every((run) => run.script === "subscript")).toBe(true);
}

function expectOneSign(plan: AtomLabelPlan, sign: string) {
  expect(plan.charge).toBe(sign);
  expect(plan.layout.runs.filter(atomLabelRunIsChargeSign).map(({ text, script }) => ({ text, script })))
    .toEqual([{ text: sign, script: "superscript" }]);
  expect(plan.layout.chargeHitBounds).toBeDefined();
}

describe("1. a group count is not drawn into its atom's charge", () => {
  it.each([
    ["NMe3", 1, "3", "+"], ["CO2", -1, "2", "-"], ["SO3", -1, "3", "-"],
    ["PPh3", 1, "3", "+"], ["NEt3", 1, "3", "+"], ["BF4", -1, "4", "-"],
    ["N(CH3)3", 1, "3", "+"], ["NO2", 1, "2", "+"], ["N3", -1, "3", "-"],
    ["O2", -1, "2", "-"], ["Cl2", 1, "2", "+"], ["R1", 1, "1", "+"]
  ] as const)("%s with charge %d lowers its count and raises only %s, with either bond side", (label, formalCharge, count, sign) => {
    for (const bond of ["left", "right"] as const) expectCountAndSign(planOf(oneBond(label, formalCharge, bond)), count, sign);
  });

  it.each(["NH", "FeH"] as const)("%s with charge +2 raises 2+ without inventing a hydrogen count", (label) => {
    for (const bond of ["left", "right"] as const) {
      const plan = planOf(oneBond(label, 2, bond));
      expect(plan.layout.runs.at(-1)).toMatchObject({ text: "2+", script: "superscript" });
      expect(plan.layout.runs.slice(0, -1).every((run) => run.script === "normal" && !/\d/.test(run.text))).toBe(true);
    }
  });

  it.each(["NH", "HN"] as const)("typed %s with charge +2 takes the typed-hydride path without reading 2 as a count", (label) => {
    const plan = planOf(molecule(label, 2, [{ x: -18, y: -12 }, { x: 18, y: -12 }]));
    expect(plan.label).toBe("NH2+");
    expect(plan.layout.runs.at(-1)).toMatchObject({ text: "2+", script: "superscript" });
    expect(plan.layout.runs.slice(0, -1).every((run) => run.script === "normal" && !/\d/.test(run.text))).toBe(true);
  });
});

describe("2. genuine charges and the existing ammonium form stay as they are", () => {
  it.each([
    ["Zn", 2, undefined, "2+"], ["Fe", 3, undefined, "3+"], ["O", -2, undefined, "2-"],
    ["N", 2, undefined, "2+"], ["SO4", -2, "4", "2-"], ["PO3", -2, "3", "2-"],
    ["CO2", -2, "2", "2-"], ["NMe3", 2, "3", "2+"], ["NH3", 1, "3", "+"]
  ] as const)("%s with charge %d keeps its raised charge", (label, formalCharge, count, sign) => {
    const plan = planOf(oneBond(label, formalCharge, "left"));
    expect(plan.layout.runs.at(-1)).toMatchObject({ text: sign, script: "superscript" });
    if (count) expect(plan.layout.runs.at(-2)).toMatchObject({ text: count, script: "subscript" });
    else expect(plan.layout.runs.slice(0, -1).every((run) => run.script === "normal")).toBe(true);
  });
});

describe("3. a sign in stored label text uses the label grammar's count rule", () => {
  it.each([
    ["NMe3+", "3", "+"], ["CO2-", "2", "-"], ["SO3-", "3", "-"],
    ["BF4-", "4", "-"], ["N(CH3)3+", "3", "+"]
  ] as const)("stored %s lowers the count and raises only the sign", (label, count, sign) => {
    expectCountAndSign(planOf(oneBond(label, 0, "left")), count, sign);
  });

  it.each([
    ["SO42-", "4", "2-"], ["Zn2+", undefined, "2+"], ["M2+", undefined, "2+"],
    ["Ln3+", undefined, "3+"], ["[Fe(CN)6]3-", "6", "3-"]
  ] as const)("stored %s keeps its real raised charge", (label, count, sign) => {
    const plan = planOf(oneBond(label, 0, "left"));
    expect(plan.layout.runs.at(-1)).toMatchObject({ text: sign, script: "superscript" });
    if (count) expect(plan.layout.runs.filter((run) => run.text === count).at(-1)).toMatchObject({ script: "subscript" });
  });
});

describe("3a. text and atom charges that agree draw one sign", () => {
  it.each([
    ["NMe3+", 1, "+", "3"], ["CO2-", -1, "-", "2"],
    ["SO42-", -2, "2-", "4"], ["NH3+", 1, "+", "3"]
  ] as const)("%s with charge %d, with either bond side", (label, formalCharge, sign, count) => {
    for (const bond of ["left", "right"] as const) {
      const plan = planOf(oneBond(label, formalCharge, bond));
      expectOneSign(plan, sign);
      expect(plan.layout.runs.filter((run) => run.text === count).every((run) => run.script === "subscript")).toBe(true);
      if (label === "NMe3+" && bond === "right") expect(plan.label).toBe("Me3N+");
    }
  });

  it("draws one sign after typed relabeling keeps NMe3+ and its charge", () => {
    const relabeled = nativeRelabelElementAndCharge("NMe3+", 1);
    expectOneSign(planOf(oneBond(relabeled.element, relabeled.formalCharge, "left")), "+");
  });

  it("keeps a charge mark's NMe3+ exactly as it was", () => {
    const plan = planOf(oneBond("NMe3+", 1, "left", { markCharge: 1 }));
    expect(plan.label).toBe("NMe3+");
    expect(plan.charge).toBeUndefined();
    expect(scriptsOf(plan)).toEqual([
      { text: "NMe", script: "normal" },
      { text: "3", script: "subscript" },
      { text: "+", script: "superscript" }
    ]);
    expect(plan.layout.chargeHitBounds).toBeDefined();
  });
});

describe("3b. text and atom charges that disagree both stay visible", () => {
  it.each([
    ["NMe3+", 2, [
      { text: "NMe", script: "normal" },
      { text: "3", script: "subscript" },
      { text: "+", script: "superscript" },
      { text: "2+", script: "superscript" }
    ]],
    ["NMe3+", -1, [
      { text: "NMe", script: "normal" },
      { text: "3", script: "subscript" },
      { text: "+", script: "superscript" },
      { text: "-", script: "superscript" }
    ]],
    ["SO42-", -1, [
      { text: "SO", script: "normal" },
      { text: "42", script: "subscript" },
      { text: "-", script: "superscript" },
      { text: "-", script: "superscript" }
    ]]
  ] as const)("%s with charge %d keeps its literal runs", (label, formalCharge, runs) => {
    for (const bond of ["left", "right"] as const) expect(scriptsOf(planOf(oneBond(label, formalCharge, bond)))).toEqual(runs);
  });
});

describe("4. charge hit bounds cover only the drawn sign", () => {
  it("is as wide for NMe3 +1 as for NH3 +1", () => {
    const group = planOf(oneBond("NMe3", 1, "left"));
    const ammonium = planOf(oneBond("NH3", 1, "left"));
    expect(group.layout.chargeHitBounds).toBeDefined();
    expect(group.layout.chargeHitBounds!.width).toBeCloseTo(ammonium.layout.chargeHitBounds!.width, 9);
  });
});

describe("5. a charge drawn by its mark leaves no sign in the label", () => {
  it("keeps the NMe3 count low", () => {
    const plan = planOf(oneBond("NMe3", 1, "left", { markCharge: 1 }));
    expect(plan.label).toBe("NMe3");
    expect(plan.layout.runs.at(-1)).toMatchObject({ text: "3", script: "subscript" });
    expect(plan.layout.chargeHitBounds).toBeUndefined();
  });
});

describe("6. the neighbor pass and subset planning preserve the runs", () => {
  it("re-lays a centered CO2 sign beside another label without raising its count", () => {
    const object = molecule("CO2", -1, [{ x: -22, y: 0 }]);
    object.atoms.push({ id: "near", element: "N", x: 310, y: 300, formalCharge: 1, hydrogenCount: 0 });
    const full = planOf(object), subset = planOf(object, new Set(["g"]));
    const expectedRuns = [
      { text: "CO", script: "normal" },
      { text: "2", script: "subscript" },
      { text: "-", script: "superscript" }
    ];
    expect(scriptsOf(full)).toEqual(expectedRuns);
    expect(scriptsOf(subset)).toEqual(expectedRuns);

    const near = planMoleculeAtomLabels(object).find((plan) => plan.atom.id === "near")!;
    const bonds = atomLabelBondDirections(full.atom, object.bonds, new Map(object.atoms.map((atom) => [atom.id, atom])), full.drawingStyle);
    const initial = atomLabelLayout(full.label, full.drawingStyle, full.labelAnchor, bonds, undefined, full.charge);
    const neighbourInk = atomLabelInkBoxes(near).map((box) => ({
      ...box, x: box.x + near.anchor.x - full.anchor.x, y: box.y + near.anchor.y - full.anchor.y
    }));
    const expected = atomLabelLayout(full.label, full.drawingStyle, full.labelAnchor, bonds, neighbourInk, full.charge);
    const second = atomLabelLayoutsClearOfNeighbourLabels([
      { anchor: full.anchor, label: full.label, charge: full.charge, drawingStyle: full.drawingStyle, layout: initial, bondDirections: bonds },
      { anchor: near.anchor, label: near.label, charge: near.charge, drawingStyle: near.drawingStyle, layout: near.layout }
    ])[0]!;
    expect(second).toEqual(expected);
    expect(second.runs.at(-1)).toEqual(full.layout.runs.at(-1));
    expect(second.runs.map(({ text, script }) => ({ text, script }))).toEqual(expectedRuns);
  });
});

describe("7. display styles keep the count low", () => {
  it.each([
    ["above", { ...style, atomLabelPlacement: "above" }],
    ["below", { ...style, atomLabelPlacement: "below" }],
    ["explicit alignment", { ...style, atomLabelAlignment: "left" }],
    ["handwriting", stylePresetToObjectStyle(SketchStylePreset)]
  ] as const)("NMe3 +1 with %s", (_name, objectStyle) => {
    expectCountAndSign(planOf(oneBond("NMe3", 1, "left", {}, objectStyle as MoleculeObject["style"])), "3", "+");
  });
});

describe("8. an in-chain count and charge share the same split", () => {
  it("keeps NO2 centered between its recorded ends and leaves its right bond drawn", () => {
    const object = molecule("NO2", 1, [{ x: -30, y: 0 }, { x: 30, y: 0 }], {
      labelEnds: [{ text: "NO", atomId: "c0" }, { text: "O", atomId: "c1" }]
    });
    const plan = planOf(object);
    expect(plan.labelAnchor).toEqual({ side: "start", length: 3, inChain: { body: 3, redrawn: false } });
    expect(scriptsOf(plan)).toEqual([
      { text: "NO", script: "normal" },
      { text: "2", script: "subscript" },
      { text: "+", script: "superscript" }
    ]);
    const page = createEmptyDocument({ now: "2026-12-24T00:00:00.000Z" }).pages[0]!;
    const bond = planPageSvgRender({ ...page, objects: [object] }).fragments.flatMap(elementFragments)
      .find((fragment) => fragment.attrs["data-bond-id"] === "b1");
    expect(bond?.attrs).toMatchObject({ x1: 324, y1: 300, x2: 330, y2: 300 });
  });

  it.each([
    ["one line", [{ x: -26, y: 15 }, { x: 26, y: 15 }], false, [
      { text: "CO", script: "normal" }, { text: "2", script: "subscript" }, { text: "-", script: "superscript" }
    ]],
    ["turned", [{ x: 26, y: 15 }, { x: -26, y: 15 }], false, [
      { text: "O", script: "normal" }, { text: "2", script: "subscript" },
      { text: "C", script: "normal" }, { text: "-", script: "superscript" }
    ]],
    ["stacked", [at(120), at(-120)], true, [
      { text: "O", script: "normal" }, { text: "CO", script: "normal" }, { text: "-", script: "superscript" }
    ]]
  ] as const)("CO2 with labelEnds and charge -1, %s", (_name, offsets, stacked, runs) => {
    const plan = planOf(molecule("CO2", -1, offsets, {
      labelEnds: [{ text: "CO", atomId: "c0" }, { text: "O", atomId: "c1" }]
    }));
    expect(Boolean(plan.labelAnchor?.stacked)).toBe(stacked);
    expect(scriptsOf(plan)).toEqual(runs);
    expect(plan.layout.chargeHitBounds).toBeDefined();
  });

  it.each([
    ["one line", [{ x: -26, y: 15 }, { x: 26, y: 15 }]],
    ["turned", [{ x: 26, y: 15 }, { x: -26, y: 15 }]],
    ["stacked", [at(120), at(-120)]]
  ] as const)("CO2- with labelEnds that no longer match its stored-text split uses ordinary placement, %s", (_name, offsets) => {
    const plan = planOf(molecule("CO2-", -1, offsets, {
      labelEnds: [{ text: "CO", atomId: "c0" }, { text: "O", atomId: "c1" }]
    }));
    expect(plan.labelAnchor).toBeUndefined();
    expectOneSign(plan, "-");
    expect(scriptsOf(plan)).toEqual([
      { text: "CO", script: "normal" },
      { text: "2", script: "subscript" },
      { text: "-", script: "superscript" }
    ]);
  });
});

describe("9. nativeStatedLabelCharge keeps its existing answers", () => {
  it.each([
    ["NMe3+", undefined], ["CO2-", undefined], ["Zn2+", undefined], ["NH3+", 1], ["OMe-", -1]
  ] as const)("%s", (label, charge) => {
    expect(nativeStatedLabelCharge(label)).toBe(charge);
  });
});
