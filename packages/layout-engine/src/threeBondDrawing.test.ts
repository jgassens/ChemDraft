// How the three bonds draw: a dashed single bond exactly as a dashed (dative) bond, a hydrogen bond as short square
// dashes no other bond uses, and a dative bond with `dativeArrow` as a solid line with a filled head at its acceptor.
import { describe, expect, it } from "vitest";
import {
  Acs1996StylePreset,
  ChemDraftSyntheticStylePreset,
  createEmptyDocument,
  type DocumentObject,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  HYDROGEN_BOND_MINIMUM_DASHES,
  atomIdsOnRingsClosedByNewBonds,
  isDefaultCenteredDoubleBond,
  moleculeInkBounds,
  nativeBondDashFit,
  nativeDativeArrowHeadSize,
  nativeMoleculeRingAtPoint,
  nativeMoleculeRings,
  planPageSvgRender,
  type PageSvgElementFragment
} from "./index";
import { elementFragments, hydrogenBondCases, withHydrogenBonds } from "./testing";

type Display = MoleculeBond["display"];

function render(objects: DocumentObject[]): PageSvgElementFragment[] {
  const page = createEmptyDocument().pages[0]!;
  return planPageSvgRender({ ...page, objects }).fragments.flatMap(elementFragments);
}

function molecule(
  atoms: [id: string, element: string, x: number, y: number][],
  bonds: [id: string, from: string, to: string, order?: MoleculeBond["order"], display?: Display][],
  style: MoleculeObject["style"] = {}
): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 300, height: 300, rotation: 0, style,
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [],
    atoms: atoms.map(([id, element, x, y]) => ({ id, element, x, y, formalCharge: 0 })),
    bonds: bonds.map(([id, fromAtomId, toAtomId, order = "single", display]) =>
      ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) }))
  };
}

/** Propane drawn as a zigzag, its middle bond `b` restyled; `labelled` puts an O and an N on its ends. */
function chain(order: MoleculeBond["order"], display?: Display, options: { labelled?: boolean; length?: number; style?: MoleculeObject["style"] } = {}) {
  const length = options.length ?? 60;
  return molecule([
    ["a", "C", 40, 140],
    ["p", options.labelled ? "O" : "C", 80, 100],
    ["q", options.labelled ? "N" : "C", 80 + length, 100],
    ["d", "C", 120 + length, 140]
  ], [["ap", "a", "p"], ["b", "p", "q", order, display], ["qd", "q", "d"]], options.style);
}

const ofBond = (fragments: PageSvgElementFragment[], bondId: string) => fragments.filter(fragment =>
  String(fragment.attrs.class ?? "").includes("native-bond-line") && fragment.attrs["data-bond-id"] === bondId);
const lines = (fragments: PageSvgElementFragment[], bondId: string) => ofBond(fragments, bondId).filter(f => f.tag === "line");
const head = (fragments: PageSvgElementFragment[], bondId: string) => ofBond(fragments, bondId).find(f => f.tag === "polygon");
const pattern = (fragment: PageSvgElementFragment) =>
  ({ cap: fragment.attrs["stroke-linecap"], dasharray: fragment.attrs["stroke-dasharray"] });
const points = (fragment: PageSvgElementFragment) => String(fragment.attrs.points).trim().split(/\s+/)
  .map(pair => pair.split(",").map(Number) as [number, number]);

/** Every fragment with the attributes that only name a stored style left out. */
function withoutStyleNames(fragments: PageSvgElementFragment[]): unknown[] {
  return fragments.map(({ attrs, children: _children, ...fragment }) => {
    const { class: className, "data-bond-style": _style, ...rest } = attrs;
    return { ...fragment, attrs: { ...rest, class: String(className ?? "").replace(/ native-bond-style-\S+/, "") } };
  });
}

const sketch = { visualEffects: [{ kind: "sketch", roughness: 0 }] } as unknown as MoleculeObject["style"];

describe("a dashed single bond", () => {
  it("draws exactly as a dashed (dative) bond: dashes, label trimming, joins and sketch ink", () => {
    for (const options of [{}, { style: sketch }]) {
      const dashed = render([chain("single", { bondStyle: "dashed" }, options)]);
      const dashedSingle = render([chain("single", { bondStyle: "dashed-single" }, options)]);
      expect(withoutStyleNames(dashedSingle)).toEqual(withoutStyleNames(dashed));
      // In sketch style the dashes are sketch ink only.
      if (!("style" in options)) expect(lines(dashedSingle, "b")[0]?.attrs["data-bond-style"]).toBe("dashed-single");
    }
    // Between labels the two differ in chemistry (a dative bond costs the O no hydrogen), so the labels state
    // their counts and only the bond itself is compared.
    for (const length of [60, 14]) {
      const stated = (display: Display) => {
        const drawn = chain("single", display, { labelled: true, length });
        return { ...drawn, atoms: drawn.atoms.map(atom => atom.element === "C" ? atom : { ...atom, hydrogenCount: 0 }) };
      };
      expect(withoutStyleNames(ofBond(render([stated({ bondStyle: "dashed-single" })]), "b")))
        .toEqual(withoutStyleNames(ofBond(render([stated({ bondStyle: "dashed" })]), "b")));
    }
  });
});

describe("a hydrogen bond", () => {
  it("is drawn in short square dashes with butt caps, fitted so both ends show a whole dash", () => {
    for (const length of [60, 30, 12]) {
      for (const labelled of [false, true]) {
        const [line] = lines(render([chain("hydrogen", undefined, { length, labelled })]), "b");
        expect(line).toBeDefined();
        const { cap, dasharray } = pattern(line!);
        expect(cap).toBe("butt");
        const [dash, gap] = String(dasharray).split(" ").map(Number) as [number, number];
        const drawn = Math.hypot(Number(line!.attrs.x2) - Number(line!.attrs.x1), Number(line!.attrs.y2) - Number(line!.attrs.y1));
        const count = Math.round((drawn + gap) / (dash + gap));
        expect(count).toBeGreaterThanOrEqual(HYDROGEN_BOND_MINIMUM_DASHES);
        expect(count * dash + (count - 1) * gap).toBeLessThanOrEqual(drawn + 1e-9);
        expect(count * dash + (count - 1) * gap).toBeGreaterThan(drawn - 0.01 * count);
      }
    }
  });

  it("joins nothing at an atom: a carbon with one bond and one hydrogen bond draws no junction", () => {
    const withHydrogen = render([molecule([["a", "C", 40, 100], ["c", "C", 80, 120], ["o", "O", 120, 100]],
      [["ac", "a", "c"], ["co", "c", "o", "hydrogen"]])]);
    const withSingle = render([molecule([["a", "C", 40, 100], ["c", "C", 80, 120], ["o", "O", 120, 100]],
      [["ac", "a", "c"], ["co", "c", "o"]])]);
    const junctions = (fragments: PageSvgElementFragment[]) =>
      fragments.filter(f => String(f.attrs.class ?? "") === "native-carbon-junction");
    expect(junctions(withSingle).length).toBe(1);
    expect(junctions(withHydrogen)).toEqual([]);
  });

  it("keeps every other bond, label and fill exactly as drawn without it (rings, double-bond sides, terminal labels)", () => {
    // A hydrogen bond drawn across another bond cuts a crossing gap in it, as any drawn line does.
    const crossesAnother = (bonded: MoleculeObject) => {
      const at = new Map(bonded.atoms.map(atom => [atom.id, atom]));
      const side = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) =>
        Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
      return bonded.bonds.some(h => h.order === "hydrogen" && bonded.bonds.some(other => {
        if (other === h || [h.fromAtomId, h.toAtomId].some(id => id === other.fromAtomId || id === other.toAtomId)) return false;
        const [p, q, r, t] = [h.fromAtomId, h.toAtomId, other.fromAtomId, other.toAtomId].map(id => at.get(id)!);
        return side(p!, q!, r!) !== side(p!, q!, t!) && side(r!, t!, p!) !== side(r!, t!, q!);
      }));
    };
    const compared = hydrogenBondCases.filter(testCase => !crossesAnother(withHydrogenBonds(testCase)));
    expect(compared.length).toBeGreaterThanOrEqual(20);
    for (const testCase of compared) {
      const plain = render([testCase.molecule]);
      const bonded = withHydrogenBonds(testCase);
      const hydrogenIds = new Set(bonded.bonds.filter(bond => bond.order === "hydrogen").map(bond => bond.id));
      const others = render([bonded]).filter(fragment => !hydrogenIds.has(String(fragment.attrs["data-bond-id"] ?? "")));
      const drawn = (fragments: PageSvgElementFragment[]) => fragments
        .filter(fragment => fragment.tag !== "g")
        .map(({ attrs: { "data-bond-count": _count, ...attrs }, key, tag }) => ({ key, tag, attrs }));
      expect(drawn(others), testCase.name).toEqual(drawn(plain));
    }
  });

  it("closes no ring: salicylaldehyde's C=O stays centered with its internal hydrogen bond", () => {
    const testCase = hydrogenBondCases.find(entry => entry.name.startsWith("salicylaldehyde"))!;
    const bond = testCase.molecule.bonds.find(entry => entry.id === "bco")!;
    expect(isDefaultCenteredDoubleBond(testCase.molecule, bond)).toBe(true);
    expect(isDefaultCenteredDoubleBond(withHydrogenBonds(testCase), bond)).toBe(true);
    // Ring fills and ring picking see only the benzene ring.
    expect(nativeMoleculeRings(withHydrogenBonds(testCase))).toEqual(nativeMoleculeRings(testCase.molecule));
    expect(nativeMoleculeRings(testCase.molecule)).toHaveLength(1);
    const insidePseudoRing = { x: 17, y: -32 };
    expect(nativeMoleculeRingAtPoint(withHydrogenBonds(testCase), insidePseudoRing)).toBeUndefined();
    expect(atomIdsOnRingsClosedByNewBonds(testCase.molecule, withHydrogenBonds(testCase))).toEqual([]);
  });
});

describe("the four line patterns", () => {
  it("dashed, hydrogen, unknown and solid each differ, in thin and thick styles", () => {
    for (const style of [{}, { stylePresetId: Acs1996StylePreset.id }, { bondStrokeWidthPx: 4 }]) {
      const looks = [
        pattern(lines(render([chain("single", { bondStyle: "dashed" }, { style })]), "b")[0]!),
        pattern(lines(render([chain("hydrogen", undefined, { style })]), "b")[0]!),
        pattern(lines(render([chain("unknown", undefined, { style })]), "b")[0]!),
        pattern(lines(render([chain("single", undefined, { style })]), "b")[0]!)
      ].map(look => JSON.stringify(look));
      expect(new Set(looks).size).toBe(4);
    }
  });

  it("a hydrogen bond's dashes are shorter and closer than a dashed bond's, and denser than the dots", () => {
    for (const width of [ChemDraftSyntheticStylePreset.drawing.bondStrokeWidthPx, Acs1996StylePreset.drawing.bondStrokeWidthPx, 4]) {
      const style = { ...ChemDraftSyntheticStylePreset.drawing, bondStrokeWidthPx: width };
      const hydrogen = nativeBondDashFit({ order: "hydrogen" }, 200, style);
      const dashed = nativeBondDashFit({ order: "single" }, 200, style);
      expect(hydrogen.dash + hydrogen.gap).toBeLessThan((dashed.dash + dashed.gap) * 0.6);
      expect(hydrogen.dash).toBeGreaterThanOrEqual(width);
      // Unknown order: zero-length round dashes every max(3, 2.5 w), ink = w per period.
      const dotInk = width / Math.max(3, width * 2.5);
      expect(hydrogen.dash / (hydrogen.dash + hydrogen.gap)).toBeGreaterThan(dotInk + 0.15);
    }
  });
});

describe("a dative bond drawn as an arrow", () => {
  const arrow = { bondStyle: "dashed" as const, dativeArrow: true as const };

  it("is a solid line ending inside a filled head whose tip is at the acceptor vertex", () => {
    const fragments = render([chain("single", arrow)]);
    const [shaft, ...more] = lines(fragments, "b");
    expect(more).toEqual([]);
    expect(shaft!.attrs["stroke-dasharray"]).toBeUndefined();
    const tip = points(head(fragments, "b")!)[0]!;
    expect(tip[0]).toBeCloseTo(140, 6);
    expect(tip[1]).toBeCloseTo(100, 6);
    const [, b, c] = points(head(fragments, "b")!);
    const baseX = (b![0] + c![0]) / 2;
    expect(Number(shaft!.attrs.x2)).toBeGreaterThan(baseX);
    expect(Number(shaft!.attrs.x2)).toBeLessThan(tip[0]);
    expect(Number(shaft!.attrs.x1)).toBeCloseTo(80, 6);
    expect(head(fragments, "b")!.attrs.fill).toBe(shaft!.attrs.stroke);
  });

  it("stops its tip clear of the acceptor's label", () => {
    const fragments = render([chain("single", arrow, { labelled: true })]);
    const plainEnd = Number(lines(render([chain("single", undefined, { labelled: true })]), "b")[0]!.attrs.x2);
    const tip = points(head(fragments, "b")!)[0]!;
    expect(tip[0]).toBeLessThan(140 - 3);
    expect(tip[0]).toBeLessThanOrEqual(plainEnd + 1e-6);
  });

  it("stays readable on a short bond between labels and grows with the stroke width", () => {
    const short = render([chain("single", arrow, { labelled: true, length: 16 })]);
    const [shaft] = lines(short, "b");
    const shaftLength = Math.hypot(Number(shaft!.attrs.x2) - Number(shaft!.attrs.x1), Number(shaft!.attrs.y2) - Number(shaft!.attrs.y1));
    expect(shaftLength).toBeGreaterThan(0);
    expect(head(short, "b")).toBeDefined();
    expect(nativeDativeArrowHeadSize(4).length).toBeGreaterThan(nativeDativeArrowHeadSize(1).length);
    expect(nativeDativeArrowHeadSize(4).halfWidth).toBeGreaterThan(nativeDativeArrowHeadSize(1).halfWidth);
    const thick = head(render([chain("single", arrow, { style: { bondStrokeWidthPx: 4 } })]), "b")!;
    const thin = head(render([chain("single", arrow)]), "b")!;
    const width = (fragment: PageSvgElementFragment) => { const [, b, c] = points(fragment); return Math.hypot(b![0] - c![0], b![1] - c![1]); };
    expect(width(thick)).toBeGreaterThan(width(thin));
  });

  it("takes the bond's color and depth cue, keeps its hit target and hover line, and counts its head in the ink bounds", () => {
    const colored = chain("single", arrow, { style: { bondColors: { b: "#cc0000" } } as MoleculeObject["style"] });
    colored.bonds[1] = { ...colored.bonds[1]!, display: { ...arrow, depthWeight: 1 } };
    const fragments = render([colored]);
    const plainFragments = render([{ ...colored, bonds: colored.bonds.map(bond => bond.id === "b" ? { ...bond, display: { depthWeight: 1 } } : bond) }]);
    expect(head(fragments, "b")!.attrs.fill).toBe(lines(plainFragments, "b")[0]!.attrs.stroke);
    expect(lines(fragments, "b")[0]!.attrs["stroke-width"]).toBe(lines(plainFragments, "b")[0]!.attrs["stroke-width"]);
    expect(fragments.some(f => f.attrs.class === "native-bond-hit-target" && f.attrs["data-bond-id"] === "b")).toBe(true);
    expect(fragments.some(f => f.attrs.class === "native-bond-hover-decorator" && f.attrs["data-bond-id"] === "b")).toBe(true);
    // A level arrow on a level molecule: only the head reaches above and below the line.
    const level = molecule([["p", "C", 80, 100], ["q", "C", 140, 100]], [["b", "p", "q", "single", arrow]]);
    const flat = molecule([["p", "C", 80, 100], ["q", "C", 140, 100]], [["b", "p", "q", "single", { bondStyle: "dashed" }]]);
    expect(moleculeInkBounds(level).height).toBeGreaterThan(moleculeInkBounds(flat).height + 2);
  });

  it("leaves a crossing gap in its line", () => {
    const crossing = molecule([["p", "C", 80, 100], ["q", "C", 160, 100], ["u", "C", 100, 60], ["v", "C", 100, 140]],
      [["b", "p", "q", "single", arrow], ["uv", "u", "v"]], { crossingOverrides: [] } as unknown as MoleculeObject["style"]);
    const plain = { ...crossing, bonds: crossing.bonds.map(bond => bond.id === "b" ? { ...bond, display: undefined } : bond) };
    expect(lines(render([plain]), "b").length).toBe(2);
    expect(lines(render([crossing]), "b").length).toBe(2);
  });

  it("draws in sketch style as a line and a head", () => {
    const fragments = render([chain("single", arrow, { style: sketch })]);
    expect(fragments.some(f => f.tag === "path" && String(f.attrs.class ?? "").includes("sketch"))).toBe(true);
    expect(head(fragments, "b")).toBeDefined();
  });

  it("without dativeArrow, a dative bond draws exactly as before", () => {
    const dashed = render([chain("single", { bondStyle: "dashed" })]);
    expect(lines(dashed, "b").every(line => line.attrs["stroke-dasharray"] !== undefined)).toBe(true);
    expect(head(dashed, "b")).toBeUndefined();
  });
});
