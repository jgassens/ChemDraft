// The exchange of two equal groups at a double bond, on drawings written by hand: which atoms it maps, when it finds
// none, and that the exchanged model holds every place as before.
import type { MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { engineMolecule } from "./editEngine";
import { coneShape, drawn } from "./editTestKit";
import { equalGroupsExchange, exchanged, keepsEveryPlace } from "./exchange";
import { at } from "./geometry";

const model = (molecule: MoleculeObject) => coneShape(molecule, molecule.atoms.flatMap((atom, i) => [atom.x / 20, -atom.y / 20, (i % 3) * 0.1]));
const doubleBond = (molecule: MoleculeObject) => molecule.bonds.find(bond => bond.order === "double")!.id;
const exchangeAt = async (molecule: MoleculeObject, atom: number, marked?: (atomId: string) => boolean) =>
  equalGroupsExchange(molecule, (await model(molecule)).hydrogenParents, doubleBond(molecule), molecule.atoms[atom]!.id, marked);

/** 2-Methylbut-2-ene, `CC(C)=CC`: two methyls on C2. `methyl` changes the first one. */
const methyls = (bonds: [number, number, number?, number?][] = [[1, 2], [2, 3], [2, 4, 2], [4, 5]]) =>
  drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 0], ["C", 51, 10]], bonds);
/** 3-Ethylpent-2-ene, `CCC(CC)=CC`. */
const ethyls = () => drawn([["C", 0, 20], ["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 34, 20], ["C", 17, -30], ["C", 34, -40]],
  [[1, 2], [2, 3], [3, 4], [4, 5], [3, 6, 2], [6, 7]]);
/** Ethylidenecyclohexane, `C1CCCCC1=CC`. */
const cyclohexylidene = () => drawn(
  [["C", 0, 0], ["C", -17, 10], ["C", -17, 30], ["C", 0, 40], ["C", 17, 30], ["C", 17, 10], ["C", 34, 0], ["C", 51, 10]],
  [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 1], [6, 7, 2], [7, 8]]);

describe("equalGroupsExchange", () => {
  it("exchanges two methyls, and their hydrogens in order", async () => {
    const molecule = methyls();
    const shape = await model(molecule);
    const exchange = equalGroupsExchange(molecule, shape.hydrogenParents, doubleBond(molecule), molecule.atoms[0]!.id)!;
    expect(exchange.atoms).toEqual([2, 1, 0, 3, 4]);
    const own = (i: number) => shape.hydrogenParents.flatMap((parent, h) => parent === i ? [h] : []);
    own(0).forEach((h, k) => expect(exchange.hydrogens[h]).toBe(own(2)[k]));
    own(4).forEach(h => expect(exchange.hydrogens[h]).toBe(h));
    // From the other methyl too, and only for the end that holds the clicked atom.
    expect((await exchangeAt(molecule, 2))?.atoms).toEqual([2, 1, 0, 3, 4]);
    expect(await exchangeAt(molecule, 4)).toBeUndefined();
  });

  it("exchanges two ethyls atom by atom", async () => {
    expect((await exchangeAt(ethyls(), 0))?.atoms).toEqual([4, 3, 2, 1, 0, 5, 6]);
    expect((await exchangeAt(ethyls(), 3))?.atoms).toEqual([4, 3, 2, 1, 0, 5, 6]);
  });

  it("reflects a ring joined at the end, and leaves its far atom, which the exchange keeps in place, alone", async () => {
    expect((await exchangeAt(cyclohexylidene(), 1))?.atoms).toEqual([4, 3, 2, 1, 0, 5, 6, 7]);
    expect(await exchangeAt(cyclohexylidene(), 2)).toBeUndefined();
  });

  it("exchanges groups with a center inside only where both are drawn alike, wedge for wedge in the same direction", async () => {
    // CC(F)C(=CC)C(C)F: a wedge from each group's center to its fluorine.
    const atoms: [string, number, number][] = [["C", 0, 0], ["C", 17, 10], ["F", 0, 20], ["C", 34, 0], ["C", 34, -20], ["C", 51, -30],
      ["C", 51, 10], ["C", 68, 0], ["F", 51, 30]];
    const bonds = (left: [number, number, number?, number?]): [number, number, number?, number?][] =>
      [[1, 2], left, [2, 4], [4, 5, 2], [5, 6], [4, 7], [7, 8], [7, 9, 1, 1]];
    expect((await exchangeAt(drawn(atoms, bonds([2, 3, 1, 1])), 0))?.atoms).toEqual([7, 6, 8, 3, 4, 5, 1, 0, 2]);
    expect(await exchangeAt(drawn(atoms, bonds([2, 3])), 0)).toBeUndefined();
    expect(await exchangeAt(drawn(atoms, bonds([2, 3, 1, 6])), 0)).toBeUndefined();
    // The same wedge drawn from the fluorine: another look.
    expect(await exchangeAt(drawn(atoms, bonds([3, 2, 1, 1])), 0)).toBeUndefined();
  });

  it("finds none for groups of another size or element", async () => {
    // CC(CC)=CC and CC(N)=CC.
    const longer = drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 40], ["C", 34, 0], ["C", 51, 10]],
      [[1, 2], [2, 3], [3, 4], [2, 5, 2], [5, 6]]);
    expect(await exchangeAt(longer, 0)).toBeUndefined();
    const amine = drawn([["C", 0, 0], ["C", 17, 10], ["N", 17, 30], ["C", 34, 0], ["C", 51, 10]], [[1, 2], [2, 3], [2, 4, 2], [4, 5]]);
    expect(await exchangeAt(amine, 0)).toBeUndefined();
  });

  it("finds none where one group can be told apart: a label, a color, an isotope, a charge, a mark, a group naming an atom", async () => {
    const changed = (change: (atom: MoleculeObject["atoms"][number]) => object) => {
      const molecule = methyls();
      return { ...molecule, atoms: molecule.atoms.map((atom, i) => i === 2 ? { ...atom, ...change(atom) } : atom) } as MoleculeObject;
    };
    expect(await exchangeAt(changed(() => ({ labelVisible: true })), 0)).toBeUndefined();
    expect(await exchangeAt(changed(() => ({ color: "#d00" })), 0)).toBeUndefined();
    expect(await exchangeAt(changed(() => ({ isotope: 13 })), 0)).toBeUndefined();
    expect(await exchangeAt(changed(atom => ({ labelBondSide: { side: "left", atomId: atom.id } })), 0)).toBeUndefined();
    const molecule = methyls();
    expect(await exchangeAt(molecule, 0, id => id === molecule.atoms[2]!.id)).toBeUndefined();
    expect(await exchangeAt(molecule, 0, id => id === molecule.atoms[4]!.id)).toBeDefined();
    const grouped = { ...molecule, superatoms: [{ label: "Me", atomIds: [molecule.atoms[0]!.id] }] } as unknown as MoleculeObject;
    expect(await exchangeAt(grouped, 0)).toBeUndefined();
    // A bond of one group drawn bold.
    const bold = methyls();
    expect(await exchangeAt({ ...bold, bonds: bold.bonds.map((bond, i) => i === 0 ? { ...bond, display: { bondStyle: "bold" } } : bond) }, 0))
      .toBeUndefined();
  });
});

describe("the exchanged model", () => {
  it.each([["two methyls", methyls, 0], ["two ethyls", ethyls, 0], ["a ring", cyclohexylidene, 1]] as const)(
    "holds every place with the same element and bonds as before (%s)", async (_name, make, atom) => {
      const molecule = make();
      const shape = await model(molecule);
      const exchange = (await exchangeAt(molecule, atom))!;
      const graph = engineMolecule(molecule, shape.hydrogenParents).graph;
      expect(keepsEveryPlace(graph, exchange)).toBe(true);
      const after = exchanged(shape, exchange);
      const places = (s: typeof shape) => [...Array.from({ length: s.drawn.length / 3 }, (_, i) => at(s.drawn, i).join()),
        ...s.hydrogenParents.map((_, h) => at(s.hydrogens, h).join())].sort();
      expect(places(after)).toEqual(places(shape));
      exchange.atoms.forEach((from, i) => expect(at(after.drawn, i)).toEqual(at(shape.drawn, from)));
      expect(after.hydrogenParents).toBe(shape.hydrogenParents);
      // A map that is no self-match is caught.
      expect(keepsEveryPlace(graph, { ...exchange, atoms: exchange.atoms.map((i, k) => k === 3 ? exchange.atoms[4]! : k === 4 ? exchange.atoms[3]! : i) })).toBe(false);
    });
});
