// Shared workflow paths that read the bond graph themselves: a hydrogen bond is no edge (RULE H), a dashed single
// bond is a plain single bond (RULE D).
import { describe, expect, it, vi } from "vitest";
import { isHydrogenBond, moleculeToMolfileV2000, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  isForestGraph,
  layoutReactionScheme,
  layoutReactionSchemeAsync,
  nativeAdjacency,
  nativeBondByAtomPair,
  nativeComponents,
  nativeSingleBondGraphSmiles
} from "../src/index";

const atom = (id: string, element: string, x: number, y: number) => ({ id, element, x, y, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });

function molecule(id: string, atoms: MoleculeObject["atoms"], bonds: MoleculeBond[]): MoleculeObject {
  return { id, type: "molecule", x: 0, y: 0, width: 100, height: 40, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", superatoms: [], rGroups: [], atoms, bonds };
}

const scheme = { products: [], arrowKind: "forward" as const, anchor: { x: 24, y: 120 }, gutter: 24, bondLength: 22, pagePadding: 24 };
const firstMolecule = (layout: ReturnType<typeof layoutReactionScheme>) =>
  layout.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

describe("a Grignard reagent drawn with a dashed single bond (RULE D)", () => {
  const grignard = (cmg?: MoleculeBond["display"], mgbr?: MoleculeBond["display"]) => molecule("g",
    [atom("c", "C", 0, 0), atom("mg", "Mg", 22, 0), atom("br", "Br", 44, 0)],
    [bond("cmg", "c", "mg", "single", cmg), bond("mgbr", "mg", "br", "single", mgbr)]);

  it("condenses to MgBr in a scheme exactly as the plain bonds do", () => {
    const plain = firstMolecule(layoutReactionScheme({ ...scheme, reactants: [{ molecule: grignard() }] }));
    expect(plain.atoms.map(entry => entry.element)).toEqual(["C", "MgBr"]);
    const dashed = { bondStyle: "dashed-single" as const };
    for (const [cmg, mgbr] of [[dashed, undefined], [undefined, dashed], [dashed, dashed]]) {
      const condensed = firstMolecule(layoutReactionScheme({ ...scheme, reactants: [{ molecule: grignard(cmg, mgbr) }] }));
      expect(condensed.atoms.map(entry => entry.element)).toEqual(["C", "MgBr"]);
      expect(condensed.bonds).toHaveLength(1);
    }
    // A dative bond is not a plain single bond: no condensation.
    const dative = firstMolecule(layoutReactionScheme({ ...scheme, reactants: [{ molecule: grignard(undefined, { bondStyle: "dashed" }) }] }));
    expect(dative.atoms.map(entry => entry.element)).toEqual(["C", "Mg", "Br"]);
  });

  it("file records of deleted atoms are dropped with the bromine that MgBr takes in", () => {
    const reactant: MoleculeObject = { ...grignard(), style: { atomLabelColors: { mg: "#cc0000", br: "#0000cc" }, bondColors: { cmg: "#cc0000", mgbr: "#0000cc" } },
      compatibility: { warnings: [], unknown: { cdxmlAtomIdsByAtomId: { c: "1", mg: "2", br: "3" } } } };
    const layout = layoutReactionScheme({ ...scheme, reactants: [{ molecule: reactant }] });
    for (const { style, compatibility } of [layout.molecules[0]!, firstMolecule(layout)]) {
      expect([style.atomLabelColors, style.bondColors, compatibility!.unknown]).toEqual([{ mg: "#cc0000" }, { cmg: "#cc0000" }, { cdxmlAtomIdsByAtomId: { c: "1", mg: "2" } }]);
    }
  });
});

describe("a Grignard reagent whose bromine holds a hydrogen bond", () => {
  const grignard = (hydrogenBondOn?: string) => molecule("g",
    [atom("c", "C", 0, 0), atom("mg", "Mg", 22, 0), atom("br", "Br", 44, 0), atom("o", "O", 70, 0)],
    [bond("cmg", "c", "mg"), bond("mgbr", "mg", "br"), ...(hydrogenBondOn ? [bond("h", hydrogenBondOn, "o", "hydrogen")] : [])]);
  const condensed = (hydrogenBondOn?: string) => firstMolecule(layoutReactionScheme({ ...scheme, reactants: [{ molecule: grignard(hydrogenBondOn) }] }));
  const endsExist = (result: MoleculeObject) => result.bonds.every(entry =>
    result.atoms.some(a => a.id === entry.fromAtomId) && result.atoms.some(a => a.id === entry.toAtomId));

  it("keeps the bromine drawn, so the hydrogen bond keeps both its atoms", () => {
    const result = condensed("br");
    expect(result.atoms.map(entry => entry.element)).toEqual(["C", "Mg", "Br", "O"]);
    expect(endsExist(result)).toBe(true);
    expect(result.bonds.find(isHydrogenBond)).toMatchObject({ fromAtomId: "br", toAtomId: "o" });
  });

  it("condenses as before when no hydrogen bond is on the bromine", () => {
    for (const hydrogenBondOn of [undefined, "c", "mg"]) {
      const result = condensed(hydrogenBondOn);
      expect(result.atoms.map(entry => entry.element)).toEqual(["C", "MgBr", "O"]);
      expect(endsExist(result)).toBe(true);
      expect(result.bonds.filter(isHydrogenBond)).toHaveLength(hydrogenBondOn ? 1 : 0);
    }
  });
});

describe("shared-core orientation of a component with a dashed single bond (RULE D)", () => {
  async function orient(display?: MoleculeBond["display"]) {
    const reactant = molecule("r", [atom("r1", "N", 0, 0), atom("r2", "B", 22, 0)], [bond("rb", "r1", "r2", "single", display)]);
    const product = molecule("p", [atom("p1", "N", 0, 0), atom("p2", "B", 22, 0), atom("p3", "C", 44, 0)],
      [bond("pb", "p1", "p2", "single", display), bond("pc", "p2", "p3")]);
    const alignProduct = vi.fn(async (_references: string[], written: string) => ({ molfile: written, matchedAtomCount: 2 }));
    const result = await layoutReactionSchemeAsync({ reactants: [{ molecule: reactant }], products: [{ molecule: product }],
      arrowKind: "forward", anchor: { x: 24, y: 120 }, gutter: 24, bondLength: 22, pagePadding: 24, alignProduct });
    return { calls: alignProduct.mock.calls.length, warnings: result.alignmentWarnings, product: result.molecules[1]! };
  }

  it("is oriented exactly as the plain single bond; a dative bond is still left as drawn", async () => {
    const plainBond = await orient();
    const dashed = await orient({ bondStyle: "dashed-single" });
    expect(plainBond.calls).toBe(1);
    expect(dashed.calls).toBe(1);
    expect(dashed.warnings).toEqual(plainBond.warnings);
    expect(dashed.product.bonds.find(entry => entry.id === "pb")?.display?.bondStyle).toBe("dashed-single");
    // V2000 has no coordination bond type, so the engine cannot be given a dative bond.
    const dative = await orient({ bondStyle: "dashed" });
    expect(dative.calls).toBe(0);
    expect(dative.warnings[0]?.message).toContain("V2000 has no coordination bond type");
  });
});

describe("a hydrogen bond in the shared graph walks (RULE H)", () => {
  // Methanol and water, the two O joined by a hydrogen bond, and a second hydrogen bond drawn over the C-O bond.
  const atoms = [atom("c", "C", 0, 0), atom("o", "O", 22, 0), atom("w", "O", 50, 0)];
  const bonds = [bond("co", "c", "o"), bond("h", "o", "w", "hydrogen"), bond("over", "c", "o", "hydrogen")];

  it("is no edge: two pieces, a forest, and the covalent bond kept for its atom pair", () => {
    const adjacency = nativeAdjacency(atoms, bonds);
    expect(nativeComponents(atoms, adjacency)).toEqual([["c", "o"], ["w"]]);
    expect(isForestGraph(atoms, bonds, nativeComponents(atoms, adjacency))).toBe(true);
    expect(nativeBondByAtomPair(bonds).get("c::o")?.id).toBe("co");
  });

  it("is written to SMILES as separate pieces", () => {
    expect(nativeSingleBondGraphSmiles(atoms, bonds)).toBe(nativeSingleBondGraphSmiles(atoms, [bonds[0]!]));
    expect(nativeSingleBondGraphSmiles(atoms, bonds)).toContain(".");
  });
});

describe("a reaction product with a hydrogen bond, aligned by the engine", () => {
  it("is aligned (the engine never sees the bond) and keeps its hydrogen bond", async () => {
    const reactant = molecule("r", [atom("r1", "C", 0, 0), atom("r2", "O", 22, 0)], [bond("rb", "r1", "r2")]);
    const product = molecule("p", [atom("p1", "C", 0, 0), atom("p2", "O", 22, 0), atom("p3", "O", 50, 0)],
      [bond("pb", "p1", "p2"), bond("ph", "p2", "p3", "hydrogen")]);
    const result = await layoutReactionSchemeAsync({
      reactants: [{ molecule: reactant }], products: [{ molecule: product }],
      arrowKind: "forward", anchor: { x: 24, y: 120 }, gutter: 24, bondLength: 22, pagePadding: 24,
      alignProduct: (_references, written) => {
        expect(written).not.toMatch(/^ {2}\d {2}\d {2}10/m);
        const shifted = { ...product, atoms: product.atoms.map(entry => ({ ...entry, x: entry.x + 40 })) };
        const { contents: molfile } = moleculeToMolfileV2000(shifted, { fromDocFrame: true, kekuleBondOrders: new Map() });
        return { molfile, matchedAtomCount: shifted.atoms.length };
      }
    });
    expect(result.alignmentWarnings).toEqual([]);
    const aligned = result.molecules[1]!;
    expect(aligned.bonds.find(entry => entry.order === "hydrogen")).toMatchObject({ fromAtomId: "p2", toAtomId: "p3" });
    expect(aligned.bonds).toHaveLength(2);
  });
});
