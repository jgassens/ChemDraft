// The bond floor (P1 of 1.2.7): a readable bond never disappears under its own labels. Where an element label with hydrogens
// ("NH2", "OH", "NH3+", "15NH2", "13CH3", "NH", "NH2+") is placed so that a bond of its atom keeps less than its floor visible
// (3 pt or a fifth of the bond, whichever is more, never more than the bond), its hydrogens, letters and sign take a place that
// keeps the floor on every bond of the atom; where no place does, nothing moves and the case is listed
// (`hydrogenSideFloorUnkeptCases`). Typed groups and labels centred on their atom unread are not read by it at all.
//
// Every length here is measured from the final page plan (`planPageSvgRender`) as the bond-visibility harness measures it: each
// bond's primary lines less what the labels' glyph-ink boxes (`atomLabelRunClipShapes`, the sign's included) cover, in document
// units (1 pt is 4/3 of a unit), none of the floor's own helpers.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  Acs1996StylePreset,
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  DocumentStylePreset,
  nativeDrawingStyleFromObjectStyle,
  stylePresetToObjectStyle,
  type ChemDraftStylePreset,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  atomDisplayLabelPlacement,
  atomLabelBondDirections,
  atomLabelLayout,
  atomLabelRunClipShapes,
  HYDROGEN_SIDE_PLACE_NAMES,
  hydrogenSideFloorKept,
  hydrogenSideFloorPlaceReadings,
  hydrogenSideFloorUnkeptCases,
  isCentredUnreadLabel,
  planMoleculeAtomLabels,
  planPageSvgRender,
  type AtomLabelPlan,
  type HydrogenSidePlaceName,
  type LayoutBounds,
  type PageSvgElementFragment,
  type PageSvgFragment
} from "./index";
import { setAtomLabelSignRelocationForTesting } from "./testing";

const presets = { acs: Acs1996StylePreset, default: ChemDraftSyntheticStylePreset, document: DocumentStylePreset } as const;
type StyleName = keyof typeof presets;
const page = createEmptyDocument({ title: "bond floor", now: "2026-12-29T00:00:00.000Z" }).pages[0]!;

/** Atom "a" (`atom`) at (260, 260) with a carbon at each of `directions` (degrees, clockwise on the page from the right, as the
 * harness draws them), one bond length of the style away; `fontScale` scales the label font. */
function star(atom: Partial<MoleculeAtom>, style: StyleName, directions: readonly number[], fontScale = 1): MoleculeObject {
  const preset: ChemDraftStylePreset = presets[style];
  const length = preset.drawing.bondLengthPx;
  const objectStyle = stylePresetToObjectStyle(preset);
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 520, height: 520, rotation: 0, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: fontScale === 1 ? objectStyle : { ...objectStyle, atomLabelFontSizePx: Number(objectStyle.atomLabelFontSizePx) * fontScale },
    atoms: [{ id: "a", element: "N", x: 260, y: 260, formalCharge: 0, ...atom },
      ...directions.map((degrees, index): MoleculeAtom => ({ id: `c${index}`, element: "C", formalCharge: 0,
        x: 260 + length * Math.cos(degrees * Math.PI / 180), y: 260 + length * Math.sin(degrees * Math.PI / 180) }))],
    bonds: directions.map((_, index) => ({ id: `b${index}`, fromAtomId: "a", toAtomId: `c${index}`, order: "single" as const }))
  };
}

/** Tropinone with its N ("a") protonated, as it is drawn on a page (the cage of `hydrogenLabelSide.test.ts`), turned `degrees`
 * counter-clockwise on the page about the N, in the default style. */
function tropinonium(degrees: number): MoleculeObject {
  const atoms: [string, string, number, number, number][] = [["c0", "C", 311.96, 290.09, 0], ["a", "N", 295.97, 299.32, 1], ["c1", "C", 276.93, 290.85, 0],
    ["c2", "C", 262.99, 306.33, 0], ["c3", "C", 273.41, 324.37, 0], ["c4", "C", 293.79, 320.04, 0], ["c5", "C", 318.96, 306.88, 0],
    ["c6", "C", 319.97, 285.46, 0], ["o", "O", 337.01, 275.63, 0], ["c7", "C", 300.92, 275.63, 0]];
  const bonds: [string, string, string, "single" | "double"][] = [["b0", "c0", "a", "single"], ["b1", "a", "c1", "single"],
    ["b2", "c1", "c2", "single"], ["b3", "c2", "c3", "single"], ["b4", "c3", "c4", "single"], ["b5", "a", "c4", "single"], ["b6", "c4", "c5", "single"],
    ["b7", "c5", "c6", "single"], ["b8", "c6", "o", "double"], ["b9", "c6", "c7", "single"], ["b10", "c1", "c7", "single"]];
  const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
  const [px, py] = [295.97, 299.32];
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: stylePresetToObjectStyle(ChemDraftSyntheticStylePreset),
    atoms: atoms.map(([id, element, x, y, formalCharge]) => ({ id, element, formalCharge,
      x: px + (x - px) * cos + (y - py) * sin, y: py - (x - px) * sin + (y - py) * cos })),
    bonds: bonds.map(([id, fromAtomId, toAtomId, order]) => ({ id, fromAtomId, toAtomId, order }))
  };
}

function elements(fragment: PageSvgFragment): PageSvgElementFragment[] {
  return fragment.kind === "text" ? [] : [fragment, ...fragment.children.flatMap(elements)];
}

type Line = { x1: number; y1: number; x2: number; y2: number };

/** The part of `line` no box covers. */
function visibleOutside(line: Line, boxes: readonly LayoutBounds[]): number {
  const total = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  if (total === 0) return 0;
  const [dx, dy] = [(line.x2 - line.x1) / total, (line.y2 - line.y1) / total];
  const spans = boxes.flatMap((box): [number, number][] => {
    let [low, high] = [0, total];
    for (const [origin, delta, min, max] of [[line.x1, dx, box.x, box.x + box.width], [line.y1, dy, box.y, box.y + box.height]] as const) {
      if (Math.abs(delta) < 1e-9) {
        if (origin < min || origin > max) return [];
        continue;
      }
      const [first, second] = [(min - origin) / delta, (max - origin) / delta];
      [low, high] = [Math.max(low, Math.min(first, second)), Math.min(high, Math.max(first, second))];
    }
    return high > low ? [[low, high]] : [];
  }).sort((left, right) => left[0] - right[0]);
  let [covered, end] = [0, 0];
  for (const [low, high] of spans) {
    const start = Math.max(end, low);
    if (high > start) covered += high - start;
    end = Math.max(end, high);
  }
  return total - covered;
}

/** Every bond of `molecule` as the final page plan draws it: what stays visible of its primary lines past every label's glyph
 * ink (the sign's too), and its floor, in document units. */
function drawnBonds(molecule: MoleculeObject): Map<string, { visible: number; floor: number }> {
  const lines = new Map<string, Line[]>();
  const visit = (fragment: PageSvgElementFragment, bondId?: string, segment?: string) => {
    const own = fragment.attrs["data-bond-id"] === undefined ? bondId : String(fragment.attrs["data-bond-id"]);
    const part = fragment.attrs["data-bond-segment"] === undefined ? segment : String(fragment.attrs["data-bond-segment"]);
    if (own !== undefined && part === "primary" && fragment.tag === "line" && String(fragment.attrs.class ?? "").split(/\s+/).includes("native-bond-line")) {
      lines.set(own, [...lines.get(own) ?? [], { x1: Number(fragment.attrs.x1), y1: Number(fragment.attrs.y1), x2: Number(fragment.attrs.x2), y2: Number(fragment.attrs.y2) }]);
    }
    for (const child of fragment.children) if (child.kind === "element") visit(child, own, part);
  };
  for (const fragment of planPageSvgRender({ ...page, objects: [molecule] }).fragments) if (fragment.kind === "element") visit(fragment);
  const ink = planMoleculeAtomLabels(molecule).flatMap((plan) => (atomLabelRunClipShapes(plan.layout.runs, plan.drawingStyle) ?? [{ box: plan.layout.bounds }])
    .map(({ box }) => ({ ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y })));
  return new Map(molecule.bonds.map((bond) => {
    const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => molecule.atoms.find((atom) => atom.id === id)!);
    const full = Math.hypot(to!.x - from!.x, to!.y - from!.y);
    const visible = (lines.get(bond.id) ?? []).reduce((sum, line) => sum + visibleOutside(line, ink), 0);
    // 3 pt is 4 document units.
    return [bond.id, { visible, floor: Math.min(full, Math.max(4, full / 5)) }];
  }));
}

/** The bonds of atom "a" left below their floor on the page, as "b0 0.15 of 3.30 pt". */
function belowFloor(molecule: MoleculeObject): string[] {
  return [...drawnBonds(molecule)].filter(([id]) => molecule.bonds.some((bond) => bond.id === id && (bond.fromAtomId === "a" || bond.toAtomId === "a")))
    .filter(([, { visible, floor }]) => visible + 1e-7 < floor)
    .map(([id, { visible, floor }]) => `${id} ${(visible * 0.75).toFixed(2)} of ${(floor * 0.75).toFixed(2)} pt`);
}

const planOf = (molecule: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(molecule).find((plan) => plan.atom.id === "a")!;
const placeOf = (plan: AtomLabelPlan): HydrogenSidePlaceName => plan.labelAnchor?.hydrogens ?? (plan.labelAnchor ? "right" : "centered");
/** A label's letters, counts and sign, in any order: the same atoms, hydrogens and charge wherever they stand. */
const characters = (label: string) => [...label].sort().join("");

/** A page plan's drawing of each molecule, hashed: byte for byte what the page draws. */
function drawingHash(molecules: readonly MoleculeObject[]): string {
  const hash = createHash("sha256");
  for (const molecule of molecules) hash.update(JSON.stringify(planPageSvgRender({ ...page, objects: [molecule] }).fragments));
  return hash.digest("hex").slice(0, 16);
}

describe("the bond floor places an element label's hydrogens where every bond keeps its floor", () => {
  // The in-scope cases the harness (tools/bond-visibility) recorded as breaks or near before the floor, the label each drew then
  // (no anchor: centered, or "H3N+" with its bond from the right), and more of a moved place: an isotope at 30 degrees, a
  // cation's N in a cage. `place` is where the hydrogens stand now; unset, the label is "H3N+", none of the floor's places.
  const cases: { name: string; molecule: MoleculeObject; before: string; place?: HydrogenSidePlaceName }[] = [
    ...([["15NH2", { element: "N", isotope: 15 }], ["13CH3", { element: "C", isotope: 13 }]] as const).flatMap(([name, atom]) => [
      // Near before (3.30 pt of 3.30): kept where they were.
      { name: `${name} at 0`, molecule: star(atom, "default", [0]), before: name, place: "centered" as const },
      { name: `${name} at 45`, molecule: star(atom, "default", [45]), before: name, place: "centered" as const },
      // A break before (3.27 and 3.07 pt of 3.30): the element is centered on its atom with its mass number before it, its hydrogens after.
      { name: `${name} at 225`, molecule: star(atom, "default", [225]), before: name, place: "right" as const },
      { name: `${name} at 30, the document style`, molecule: star(atom, "document", [30]), before: name, place: "below" as const }
    ]),
    // Near before (3.9 and 4.2 pt): kept, "H3N+" as before.
    { name: "NH3+ at 345, ACS 1996", molecule: star({ element: "N", formalCharge: 1 }, "acs", [345]), before: "H3N+" },
    { name: "NH3+ at 345, the default style", molecule: star({ element: "N", formalCharge: 1 }, "default", [345]), before: "H3N+" },
    // The H to the left of the N left b1 3.09 pt of 3.13 and b0 2.77 and 1.73 pt of 3.00.
    { name: "tropinonium at 0", molecule: tropinonium(0), before: "NH+", place: "centered" },
    { name: "tropinonium at 120", molecule: tropinonium(120), before: "NH+", place: "centered" },
    { name: "tropinonium at 123", molecule: tropinonium(123), before: "NH+", place: "centered" }
  ];

  it.each(cases)("keeps every bond of the atom at its floor: $name", ({ molecule, before, place }) => {
    const plan = planOf(molecule);
    expect(belowFloor(molecule)).toEqual([]);
    if (place) expect(placeOf(plan)).toBe(place);
    else expect([plan.label, plan.labelAnchor]).toEqual([before, undefined]);
    // Display only: the same element, hydrogens, mass number and charge.
    expect(characters(plan.label)).toBe(characters(before));
    expect(molecule.atoms.find((atom) => atom.id === "a")).toMatchObject({ formalCharge: before.endsWith("+") ? 1 : 0 });
  });

  const placed = cases.filter(({ place }) => place !== undefined);

  it.each(placed)("reads each place with the function that draws the bond lines, as the page measures it: $name", ({ molecule }) => {
    // The floor's own reading of the place taken is what the page then draws, to a thousandth of a unit.
    const readings = hydrogenSideFloorPlaceReadings(molecule, "a")!;
    const chosen = readings[placeOf(planOf(molecule))]!;
    const drawn = drawnBonds(molecule);
    for (const { bondId, visiblePx, floorPx } of chosen) {
      expect(visiblePx, bondId).toBeCloseTo(drawn.get(bondId)!.visible, 3);
      expect(floorPx, bondId).toBeCloseTo(drawn.get(bondId)!.floor, 9);
    }
    expect(HYDROGEN_SIDE_PLACE_NAMES.filter((name) => readings[name])).toEqual(molecule.atoms[0]!.isotope === undefined
      ? HYDROGEN_SIDE_PLACE_NAMES : HYDROGEN_SIDE_PLACE_NAMES.filter((name) => name !== "left"));
  });

  it("takes no place that leaves a bond below its floor while another keeps it, and moves nothing that keeps it", () => {
    for (const { name, molecule } of placed) {
      const readings = hydrogenSideFloorPlaceReadings(molecule, "a")!;
      const keeps = (place: HydrogenSidePlaceName) => readings[place]!.every(({ visiblePx, floorPx }) => visiblePx + 1e-7 >= floorPx);
      expect(keeps(placeOf(planOf(molecule))), name).toBe(true);
    }
  });
});

describe("a label no place keeps at its floor stays exactly as it was drawn, and is listed", () => {
  // Drawn by the code before the floor (588460cef) and hashed: the floor reads these and moves nothing.
  const asBefore: [string, number, Partial<MoleculeAtom>, string][] = [
    ["15NH2", 180, { element: "N", isotope: 15 }, "5f980d384feca465"], ["15NH2", 195, { element: "N", isotope: 15 }, "2934ead6215f1bd7"],
    ["15NH2", 210, { element: "N", isotope: 15 }, "c08ed9659effd3c7"], ["13CH3", 180, { element: "C", isotope: 13 }, "9cbb80cdc78fee86"],
    ["13CH3", 195, { element: "C", isotope: 13 }, "31ee1ae0f7a168f2"], ["13CH3", 210, { element: "C", isotope: 13 }, "be49261009252ab9"]
  ];

  it.each(asBefore)("%s with its bond at %d degrees: byte for byte as before, and listed", (label, degrees, atom, hash) => {
    const molecule = star(atom, "default", [degrees]);
    expect(drawingHash([molecule])).toBe(hash);
    const listed = hydrogenSideFloorUnkeptCases(molecule);
    expect(listed.map(({ atomId, label: text, bonds }) => ({ atomId, label: text, bonds: bonds.map(({ bondId }) => bondId) })))
      .toEqual([{ atomId: "a", label, bonds: ["b0"] }]);
    // The mass number stands on the bond in every place: what it leaves is the bond as drawn, below its floor.
    const { visiblePx, floorPx } = listed[0]!.bonds[0]!;
    expect(visiblePx).toBeLessThan(floorPx);
    expect(visiblePx).toBeCloseTo(drawnBonds(molecule).get("b0")!.visible, 3);
  });

  it("lists exactly these of every element label with hydrogens, at every 15 degrees in three styles: isotopes with a bond leaving to the left", () => {
    const labels: [string, Partial<MoleculeAtom>, number][] = [
      ["NH2", { element: "N" }, 1], ["NH3+", { element: "N", formalCharge: 1 }, 1], ["15NH2", { element: "N", isotope: 15 }, 1], ["13CH3", { element: "C", isotope: 13 }, 1],
      ["OH", { element: "O" }, 1], ["SH", { element: "S" }, 1], ["NH", { element: "N" }, 2], ["NH2+", { element: "N", formalCharge: 1 }, 2], ["15NH", { element: "N", isotope: 15 }, 2]
    ];
    const listed: string[] = [];
    for (const [name, atom, count] of labels) for (const style of ["acs", "default", "document"] as const) {
      for (let degrees = 0; degrees < 360; degrees += 15) for (const spread of count === 1 ? [0] : [90, 120, 150]) {
        const directions = count === 1 ? [degrees] : [degrees, degrees + spread];
        if (hydrogenSideFloorUnkeptCases(star(atom, style, directions)).length) listed.push(`${name}/${style}/${directions.join("-")}`);
      }
    }
    const terminal = (name: string) => [`${name}/acs/195`, `${name}/acs/210`, ...["default", "document"].flatMap((style) => [180, 195, 210].map((degrees) => `${name}/${style}/${degrees}`))];
    const twoBond = (style: string, pairs: string) => pairs.split(" ").map((pair) => `15NH/${style}/${pair}`);
    const defaultPairs = "30-180 45-195 60-180 60-210 75-195 90-180 90-210 105-195 120-210 180-270 180-300 180-330 195-285 195-315 195-345 210-300 210-330 210-360";
    expect(listed).toEqual([
      ...terminal("15NH2"), ...terminal("13CH3"),
      ...twoBond("acs", "45-195 60-210 75-195 90-210 105-195 120-210 195-285 195-315 195-345 210-300 210-330 210-360"),
      ...twoBond("default", defaultPairs), ...twoBond("document", defaultPairs)
    ]);
  });
});

describe("the bond floor reads only element labels the app already reads", () => {
  // Typed groups, each at ten single-bond directions in ACS 1996 and the default style and between two bonds, drawn by the code
  // before the floor (588460cef) and hashed: unchanged byte for byte. The floor does not read them at all.
  const typed: [string, Partial<MoleculeAtom>, string][] = [
    ["CONH2", { element: "CONH2", labelLiteral: true }, "36d6f8389e1a87a1"], ["N(CH3)2", { element: "N(CH3)2", labelLiteral: true }, "ed51e71d564fa5f5"],
    ["NMe3+", { element: "NMe3", formalCharge: 1, labelLiteral: true }, "273d70f6c3ec6a45"], ["Si(CH3)3", { element: "Si(CH3)3", labelLiteral: true }, "f5fdfcf2237d75da"],
    ["B(OH)2", { element: "B(OH)2", labelLiteral: true }, "8269405908805e4b"], ["OCH3", { element: "OCH3", labelLiteral: true }, "fe88895511f0e2d4"]
  ];
  const angles = [0, 15, 45, 90, 165, 180, 195, 225, 270, 345];

  it.each(typed)("does not move %s", (_name, atom, hash) => {
    const molecules = [
      ...(["acs", "default"] as const).flatMap((style) => angles.map((degrees) => star(atom, style, [degrees]))),
      ...[[0, 120], [45, 165], [90, 270]].map((directions) => star(atom, "default", directions))
    ];
    expect(drawingHash(molecules)).toBe(hash);
    for (const molecule of molecules) {
      expect(hydrogenSideFloorPlaceReadings(molecule, "a")).toBeUndefined();
      expect(hydrogenSideFloorUnkeptCases(molecule)).toEqual([]);
    }
  });

  it("does not read a label centred on its atom unread, which breaks its bond as before", () => {
    for (const element of ["CONH2", "N(CH3)2"]) {
      const molecule = star({ element, labelLiteral: true }, "default", [15]);
      const plan = planOf(molecule);
      expect(isCentredUnreadLabel(plan.atom, molecule, plan.drawingStyle, plan.layout), element).toBe(true);
      expect(hydrogenSideFloorPlaceReadings(molecule, "a"), element).toBeUndefined();
      // Its bond still breaks (the harness's CONH2 and N(CH3)2 rows at 15 degrees): no label moves that the app does not read.
      expect(belowFloor(molecule), element).toHaveLength(1);
    }
  });
});

describe("a charged label's sign is placed against the letters chosen", () => {
  // At 1.5 times the document style's label size: before the floor the terminal ammonium drew "H3N+" with its sign beside the
  // N on its bond, and the NH2+ between bonds at 150 and 240 degrees drew centered with its sign on one.
  const charged = [
    { name: "NH3+ at 0", molecule: star({ element: "N", formalCharge: 1 }, "document", [0], 1.5), before: "H3N+", place: "left" as const },
    { name: "NH2+ at 150 and 240", molecule: star({ element: "N", formalCharge: 1 }, "document", [150, 240], 1.5), before: "NH2+", place: "right" as const }
  ];

  it.each(charged)("$name: the sign stands where these letters put it, and no bond is left below its floor", ({ molecule, before, place }) => {
    const plan = planOf(molecule);
    expect(placeOf(plan)).toBe(place);
    expect(characters(plan.label)).toBe(characters(before));
    // The sign the plan draws is the one laid out against the letters chosen, clear of the atom's bonds.
    const atomById = new Map(molecule.atoms.map((atom) => [atom.id, atom]));
    const bonds = atomLabelBondDirections(plan.atom, molecule.bonds, atomById, plan.drawingStyle);
    const sign = plan.layout.runs.at(-1)!;
    expect(sign.text).toBe("+");
    expect(sign).toEqual(atomLabelLayout(plan.label, plan.drawingStyle, plan.labelAnchor, bonds, undefined, plan.charge).runs.at(-1));
    // Not the sign of the place the floor turned down.
    expect(sign).not.toEqual(atomLabelLayout(before, plan.drawingStyle, undefined, bonds, undefined, plan.charge).runs.at(-1));
    // Every bond keeps its floor with the sign's ink counted, as the page draws it.
    expect(belowFloor(molecule)).toEqual([]);
  });
});

/** Atom "a" (`atom`) bonded to one atom "c0" (`other`) `length` px away at `degrees`, in the default style, `style` over the
 * molecule's own. */
function pair(atom: Partial<MoleculeAtom>, other: Partial<MoleculeAtom>, degrees: number, length = 22, style: Record<string, unknown> = {}): MoleculeObject {
  const molecule = star(atom, "default", [degrees]);
  return {
    ...molecule,
    style: { ...molecule.style, ...style },
    atoms: [molecule.atoms[0]!, { ...molecule.atoms[1]!, ...other,
      x: 260 + length * Math.cos(degrees * Math.PI / 180), y: 260 + length * Math.sin(degrees * Math.PI / 180) }]
  };
}

/** Every bond of the molecule left below its floor on the page, both its labels counted. */
const allBelowFloor = (molecule: MoleculeObject) => [...drawnBonds(molecule)].filter(([, { visible, floor }]) => visible + 1e-7 < floor)
  .map(([id, { visible, floor }]) => `${id} ${(visible * 0.75).toFixed(2)} of ${(floor * 0.75).toFixed(2)} pt`);
const listedAtoms = (molecule: MoleculeObject) => hydrogenSideFloorUnkeptCases(molecule).map(({ atomId }) => atomId);
const planAt = (molecule: MoleculeObject, id: string) => planMoleculeAtomLabels(molecule).find((plan) => plan.atom.id === id)!;

/** The floor's reading of the place the atom is drawn at is what the page draws. */
function expectReadingsDrawn(molecule: MoleculeObject): void {
  const readings = hydrogenSideFloorPlaceReadings(molecule, "a")!;
  const drawn = drawnBonds(molecule);
  for (const { bondId, visiblePx } of readings[placeOf(planOf(molecule))]!) expect(visiblePx, bondId).toBeCloseTo(drawn.get(bondId)!.visible, 3);
}

describe("the bond floor judges a place by what the finished plan draws", () => {
  const isotope = { element: "N", isotope: 15 } as const;
  const bigF = { atomLabelFontSizes: { c0: 24 } };

  it("places two movable labels together: 15NH2-NH2 at 20 degrees", () => {
    // Each placed against the other where it was first drawn, no bond showed and both were listed.
    const molecule = pair(isotope, { element: "N" }, 20);
    expect(allBelowFloor(molecule)).toEqual([]);
    expect(listedAtoms(molecule)).toEqual([]);
    expect(drawnBonds(molecule).get("b0")!.visible * 0.75).toBeGreaterThan(3.3 - 1e-7);
  });

  it("does not list a label whose bond passes once its neighbor has moved: NH2-OH at 30 degrees", () => {
    const molecule = pair({ element: "N" }, { element: "O" }, 30);
    expect(allBelowFloor(molecule)).toEqual([]);
    expect(listedAtoms(molecule)).toEqual([]);
  });

  it("reads each end at its own atom's style: NH2-F at 160 degrees with the F at 24 px", () => {
    const molecule = pair({ element: "N" }, { element: "F" }, 160, 22, bigF);
    expect(planAt(molecule, "c0").fontSizePx).toBe(24);
    expect(allBelowFloor(molecule)).toEqual([]);
    expect(listedAtoms(molecule)).toEqual([]);
    expect(placeOf(planOf(molecule))).toBe("right");
    expectReadingsDrawn(molecule);
    // Without the molecule's styles, a per-atom read keeps the label where the earlier rules drew it.
    const atom = molecule.atoms[0]!;
    const placement = atomDisplayLabelPlacement(atom, molecule.bonds, nativeDrawingStyleFromObjectStyle(molecule.style), molecule.atoms);
    expect([placement?.label, placement?.anchor]).toEqual(["NH2", undefined]);
  });

  it("moves nothing and lists the label where every place fails at those styles: 15NH2-F at 45 degrees with the F at 24 px", () => {
    const molecule = pair(isotope, { element: "F" }, 45, 22, bigF);
    const readings = hydrogenSideFloorPlaceReadings(molecule, "a")!;
    expect(Object.values(readings).filter((bonds) => hydrogenSideFloorKept(bonds))).toEqual([]);
    expect([planOf(molecule).label, planOf(molecule).labelAnchor]).toEqual(["15NH2", undefined]);
    expect(listedAtoms(molecule)).toEqual(["a"]);
    expect(belowFloor(molecule)).toHaveLength(1);
  });

  it("reads the bond at its own stroke: 15NH2-C at 15 degrees with a 3 px bond", () => {
    const molecule = pair(isotope, { element: "C" }, 15, 22, { bondStrokeWidths: { b0: 3 } });
    expectReadingsDrawn(molecule);
    expect(listedAtoms(molecule)).toEqual(belowFloor(molecule).length ? ["a"] : []);
    // A place that keeps the floor is taken where there is one.
    const readings = hydrogenSideFloorPlaceReadings(molecule, "a")!;
    if (Object.values(readings).some((bonds) => hydrogenSideFloorKept(bonds))) expect(belowFloor(molecule)).toEqual([]);
  });

  it("reads the far sign where the plan finally puts it: NH2-O- at 150 degrees, 20 px", () => {
    // The minus moves off the NH2's letters in the finished plan; read before that, the case was listed with 1.11 pt showing.
    const molecule = pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20);
    expect(allBelowFloor(molecule)).toEqual([]);
    expect(listedAtoms(molecule)).toEqual([]);
    expect(placeOf(planOf(molecule))).toBe("right");
    expectReadingsDrawn(molecule);
  });

  it("reads a bond to an explicit H as any bond: NH2-H at 0 degrees", () => {
    const molecule = pair({ element: "N" }, { element: "H" }, 0);
    expect(belowFloor(molecule)).toEqual([]);
    expect(placeOf(planOf(molecule))).toBe("left");
    expect(characters(planOf(molecule).label)).toBe(characters("NH2"));
    expect(listedAtoms(molecule)).toEqual([]);
  });

  it("lists exactly the labels the page draws with a bond below its floor, over pairs of element labels", () => {
    const labels: Partial<MoleculeAtom>[] = [{ element: "N" }, { element: "O" }, { element: "N", isotope: 15 },
      { element: "O", formalCharge: -1 }, { element: "H" }, { element: "F" }];
    const wrong: string[] = [];
    for (const [index, atom] of labels.slice(0, 3).entries()) for (const other of labels) {
      for (let degrees = 0; degrees < 360; degrees += 30) {
        const molecule = pair(atom, other, degrees);
        const below = allBelowFloor(molecule).length > 0;
        const listed = hydrogenSideFloorUnkeptCases(molecule).length > 0;
        if (below !== listed) wrong.push(`${index}/${other.element}${other.formalCharge ?? ""} at ${degrees}: below ${below}, listed ${listed}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe("the record of what the bond floor changed in the label corpus", () => {
  it("states the corpus's coverage as the fixture holds it: how many entries have six layouts and how many four", () => {
    const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
    const { entries } = JSON.parse(read("labelDrawingBaseline.json")) as { entries: { drawn: Record<string, string> }[] };
    const having = (count: number) => entries.filter(({ drawn }) => Object.keys(drawn).length === count).length;
    const drawings = entries.reduce((sum, { drawn }) => sum + Object.keys(drawn).length, 0);
    const notes = read("labelDrawingBaseline.changes.md").replace(/\s+/gu, " ");
    expect(having(6) + having(4)).toBe(entries.length);
    const number = (value: number) => value.toLocaleString("en-US");
    expect(notes).toContain(`0 of ${number(drawings)}`);
    expect(notes).toContain(`${number(entries.length)} label × charge entries: ${having(6)} have six layouts and ${having(4)} have four`);
  });
});

describe("the bond floor's choice does not depend on which labels are planned", () => {
  it("places each label of a subset as the plan of the whole molecule does", () => {
    // Two pairs that each need a move, and a third atom bonded to one of them, planned one at a time.
    const first = pair({ element: "N", isotope: 15 }, { element: "N" }, 20);
    const second = pair({ element: "N" }, { element: "H" }, 0);
    const molecule: MoleculeObject = {
      ...first,
      atoms: [...first.atoms, ...second.atoms.map((atom) => ({ ...atom, id: `z${atom.id}`, x: atom.x + 120 }))],
      bonds: [...first.bonds, ...second.bonds.map((bond) => ({ ...bond, id: `z${bond.id}`, fromAtomId: `z${bond.fromAtomId}`, toAtomId: `z${bond.toAtomId}` }))]
    };
    const whole = planMoleculeAtomLabels(molecule);
    expect(allBelowFloor(molecule)).toEqual([]);
    for (const plan of [...whole].reverse()) {
      expect(planMoleculeAtomLabels(molecule, undefined, new Set([plan.atom.id])), plan.atom.id).toEqual([plan]);
    }
  });
});

describe("the bond floor reads a failing bond with both of its labels as the plan finally draws them", () => {
  // NH2 bonded to an S2+ whose sign, among an F, a Cl and an F at 26 px, the neighbor pass moves onto their shared bond:
  // read with the S2+ sign where it is first placed, the bond keeps its floor; read where the plan finally puts it, the bond
  // shows 0.15 pt. Read with this label's end alone (an earlier fast path seeded its sign pass with "a" only, which has no
  // sign), the NH2 stayed, unlisted, over a bond the page drew below its floor.
  const crowdedSulfonium = (): MoleculeObject => {
    const atom = (id: string, element: string, x: number, y: number, formalCharge = 0): MoleculeAtom => ({ id, element, x, y, formalCharge });
    return {
      ...pair({ element: "N" }, { element: "C" }, 0),
      style: { ...stylePresetToObjectStyle(ChemDraftSyntheticStylePreset), atomLabelFontSizes: { f: 26, g: 26, h: 26 } },
      atoms: [atom("a", "N", 260, 260), atom("n", "S", 250, 277.32, 2), atom("f", "F", 267.32, 287.32), atom("g", "Cl", 232.68, 267.32),
        atom("h", "F", 240, 294.64)],
      bonds: ["n", "f", "g", "h"].map((to, index) => ({ id: `b${index}`, fromAtomId: index === 0 ? "a" : "n", toAtomId: to, order: "single" as const }))
    };
  };

  it("moves the NH2 off the bond its neighbor's moved sign leaves below its floor", () => {
    const molecule = crowdedSulfonium();
    expect(planAt(molecule, "n").label).toBe("S2+");
    expect(placeOf(planOf(molecule))).toBe("right");
    expect(belowFloor(molecule)).toEqual([]);
    expect(listedAtoms(molecule)).toEqual([]);
  });

  it("leaves the NH2 where it was drawn when the sign is not moved, the bond then keeping its floor", () => {
    const restore = setAtomLabelSignRelocationForTesting(false);
    try {
      const molecule = crowdedSulfonium();
      expect(placeOf(planOf(molecule))).toBe("centered");
      expect(belowFloor(molecule)).toEqual([]);
      expect(listedAtoms(molecule)).toEqual([]);
    } finally {
      restore();
    }
  });

  it("does not alternate placements when mixed font sizes leave no placement that keeps the floor", () => {
    const atom = (id: string, element: string, x: number, y: number, formalCharge = 0): MoleculeAtom => ({ id, element, x, y, formalCharge });
    const molecule = crowdedSulfonium();
    molecule.style = { ...molecule.style, atomLabelFontSizes: { a: 6, f: 26, g: 26, h: 26 } };
    molecule.atoms = [atom("a", "N", 259, 264), atom("n", "S", 250, 277, 2), atom("f", "F", 266, 289),
      atom("g", "Cl", 234, 266), atom("h", "F", 239, 294)];
    // The centered and right places measure 0.274 and 1.048 px around both ends. Acceptance must not read either as 4 px
    // by planning only the moved atom's sign area, which made the solver alternate between those places forever.
    expect(placeOf(planOf(molecule))).toBe("centered");
    expect(belowFloor(molecule)).toEqual(["b0 0.21 of 3.00 pt"]);
    expect(listedAtoms(molecule)).toEqual(["a"]);
  }, 5_000);
});

describe("one drawing style object serves molecules whose atoms share ids", () => {
  // Nothing the floor or the sign keeps is keyed by atom id across molecules: the Spin 3D overlay and the page plan many
  // molecules with one style object, and a label read for one must never stand in for another's.
  const variants: [string, MoleculeObject][] = [
    ["NH2-O- at 150 degrees", pair({ element: "N" }, { element: "O", formalCharge: -1 }, 150, 20)],
    ["NH2-O at 150 degrees", pair({ element: "N" }, { element: "O" }, 150, 20)],
    ["NH2-S at 150 degrees", pair({ element: "N" }, { element: "S" }, 150, 20)],
    ["NH3+-O- at 150 degrees", pair({ element: "N", formalCharge: 1 }, { element: "O", formalCharge: -1 }, 150, 20)],
    ["NH2-O- at 150 degrees, the O- at a file's text position", pair({ element: "N" }, { element: "O", formalCharge: -1, labelOffset: { x: 6, y: -4 } }, 150, 20)],
    ["NH-F at 160 degrees, F at 24 px", pair({ element: "N" }, { element: "F" }, 160, 22, { atomLabelFontSizes: { c0: 24 } })],
    ["15NH2-NH2 at 20 degrees", pair({ element: "N", isotope: 15 }, { element: "N" }, 20)],
    ["15NH2-NH3+ at 20 degrees", pair({ element: "N", isotope: 15 }, { element: "N", formalCharge: 1 }, 20)]
  ];
  const drawn = (plans: readonly AtomLabelPlan[]) => plans.map(({ atom, label, labelAnchor, anchor, layout }) => ({ id: atom.id, label, labelAnchor, anchor, layout }));

  it("plans each molecule as it plans it alone, in either order", () => {
    const shared = nativeDrawingStyleFromObjectStyle(variants[0]![1].style);
    const alone = variants.map(([, molecule]) => drawn(planMoleculeAtomLabels(molecule, undefined, undefined, nativeDrawingStyleFromObjectStyle(molecule.style))));
    for (const order of [variants.map((_, index) => index), variants.map((_, index) => variants.length - 1 - index)]) {
      for (const index of order) {
        const [name, molecule] = variants[index]!;
        // The fonts' sizes are per atom in the molecule's style, so a molecule with sizes of its own reads its own style.
        const style = molecule.style.atomLabelFontSizes ? nativeDrawingStyleFromObjectStyle(molecule.style) : shared;
        expect(drawn(planMoleculeAtomLabels(molecule, undefined, undefined, style)), name).toEqual(alone[index]);
      }
    }
  });
});
