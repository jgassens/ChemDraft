// The exchange of two equal groups at a double bond in the drawing, on drawings written by hand and one the CDXML
// importer read: which atoms trade places, when none do (the user could tell the two apart), and the final check that
// a drawing differs from another in nothing but which atom stands where.
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { ChemDraftDocument, DocumentObject, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { createEmptyDocument } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { drawn } from "./editTestKit";
import { equalGroupsExchanged, onlyExchanged, referredIn } from "./exchange";

const doubleBond = (molecule: MoleculeObject) => molecule.bonds.find(bond => bond.order === "double")!.id;
type Referred = Parameters<typeof equalGroupsExchanged>[3];
const exchangeAt = (molecule: MoleculeObject, atom: number, referred?: Referred) =>
  equalGroupsExchanged(molecule, doubleBond(molecule), molecule.atoms[atom]!.id, referred);
/** For each atom, the atom whose flat place it took. */
const places = (before: MoleculeObject, after: MoleculeObject | undefined) =>
  after?.atoms.map(atom => before.atoms.findIndex(other => other.x === atom.x && other.y === atom.y));
/** `molecule` alone on a page with `others`. */
const page = (molecule: MoleculeObject, others: DocumentObject[] = []): ChemDraftDocument => {
  const document = createEmptyDocument();
  return { ...document, pages: [{ ...document.pages[0]!, objects: [molecule, ...others] }] };
};
const markOn = (atomId: string, objectId = "m"): ElectronMarkObject => ({
  id: "lp", type: "electron-mark", markKind: "lone-pair", anchor: { kind: "atom", objectId, atomId },
  atomAssociation: "explicit", x: 0, y: 0, width: 12, height: 12, rotation: 0, style: {}
});

/** 2-Methylbut-2-ene, `CC(C)=CC`: two methyls on C2. */
const methyls = (bonds: [number, number, number?, number?][] = [[1, 2], [2, 3], [2, 4, 2], [4, 5]]) =>
  drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 0], ["C", 51, 10]], bonds);
/** 3-Ethylpent-2-ene, `CCC(CC)=CC`. */
const ethyls = () => drawn([["C", 0, 20], ["C", 0, 0], ["C", 17, -10], ["C", 34, 0], ["C", 34, 20], ["C", 17, -30], ["C", 34, -40]],
  [[1, 2], [2, 3], [3, 4], [4, 5], [3, 6, 2], [6, 7]]);
/** Ethylidenecyclohexane, `C1CCCCC1=CC`. */
const cyclohexylidene = () => drawn(
  [["C", 0, 0], ["C", -17, 10], ["C", -17, 30], ["C", 0, 40], ["C", 17, 30], ["C", 17, 10], ["C", 34, 0], ["C", 51, 10]],
  [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 1], [6, 7, 2], [7, 8]]);

describe("equalGroupsExchanged", () => {
  it("trades the flat places of two methyls, and of nothing else", () => {
    const molecule = methyls();
    const after = exchangeAt(molecule, 0)!;
    expect(places(molecule, after)).toEqual([2, 1, 0, 3, 4]);
    // Everything of each atom but its place stays its own.
    after.atoms.forEach((atom, i) => expect({ ...atom, x: 0, y: 0 }).toEqual({ ...molecule.atoms[i], x: 0, y: 0 }));
    expect(after.bonds).toBe(molecule.bonds);
    // From the other methyl too, and only for the end that holds the clicked atom.
    expect(places(molecule, exchangeAt(molecule, 2))).toEqual([2, 1, 0, 3, 4]);
    expect(exchangeAt(molecule, 4)).toBeUndefined();
  });

  it("trades two ethyls atom by atom", () => {
    expect(places(ethyls(), exchangeAt(ethyls(), 0))).toEqual([4, 3, 2, 1, 0, 5, 6]);
    expect(places(ethyls(), exchangeAt(ethyls(), 3))).toEqual([4, 3, 2, 1, 0, 5, 6]);
  });

  it("reflects a ring joined at the end, and leaves its far atom, which the exchange keeps in place, alone", () => {
    expect(places(cyclohexylidene(), exchangeAt(cyclohexylidene(), 1))).toEqual([4, 3, 2, 1, 0, 5, 6, 7]);
    expect(exchangeAt(cyclohexylidene(), 2)).toBeUndefined();
  });

  it("trades groups with a center inside only where both are drawn alike, wedge for wedge in the same direction", () => {
    // CC(F)C(=CC)C(C)F: a wedge from each group's center to its fluorine.
    const atoms: [string, number, number][] = [["C", 0, 0], ["C", 17, 10], ["F", 0, 20], ["C", 34, 0], ["C", 34, -20], ["C", 51, -30],
      ["C", 51, 10], ["C", 68, 0], ["F", 51, 30]];
    const bonds = (left: [number, number, number?, number?]): [number, number, number?, number?][] =>
      [[1, 2], left, [2, 4], [4, 5, 2], [5, 6], [4, 7], [7, 8], [7, 9, 1, 1]];
    const alike = drawn(atoms, bonds([2, 3, 1, 1]));
    expect(places(alike, exchangeAt(alike, 0))).toEqual([7, 6, 8, 3, 4, 5, 1, 0, 2]);
    expect(exchangeAt(drawn(atoms, bonds([2, 3])), 0)).toBeUndefined();
    expect(exchangeAt(drawn(atoms, bonds([2, 3, 1, 6])), 0)).toBeUndefined();
    // The same wedge drawn from the fluorine: another look.
    expect(exchangeAt(drawn(atoms, bonds([3, 2, 1, 1])), 0)).toBeUndefined();
  });

  it("finds none for groups of another size or element", () => {
    // CC(CC)=CC and CC(N)=CC.
    const longer = drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 40], ["C", 34, 0], ["C", 51, 10]],
      [[1, 2], [2, 3], [3, 4], [2, 5, 2], [5, 6]]);
    expect(exchangeAt(longer, 0)).toBeUndefined();
    const amine = drawn([["C", 0, 0], ["C", 17, 10], ["N", 17, 30], ["C", 34, 0], ["C", 51, 10]], [[1, 2], [2, 3], [2, 4, 2], [4, 5]]);
    expect(exchangeAt(amine, 0)).toBeUndefined();
  });

  it("finds none where the molecule tells one group apart: a value of an atom or bond, a color, a group or label naming it", () => {
    const molecule = methyls();
    const [a, c] = [molecule.atoms[0]!.id, molecule.atoms[2]!.id];
    const [ab, cb] = [molecule.bonds[0]!.id, molecule.bonds[1]!.id];
    const atom = (change: (each: MoleculeObject["atoms"][number]) => object) =>
      ({ ...molecule, atoms: molecule.atoms.map((each, i) => i === 2 ? { ...each, ...change(each) } : each) }) as MoleculeObject;
    expect(exchangeAt(atom(() => ({ labelVisible: true })), 0)).toBeUndefined();
    expect(exchangeAt(atom(() => ({ isotope: 13 })), 0)).toBeUndefined();
    expect(exchangeAt(atom(each => ({ labelBondSide: { side: "left", atomId: each.id } })), 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, bonds: molecule.bonds.map((bond, i) => i === 0 ? { ...bond, display: { bondStyle: "bold" } } : bond) } as MoleculeObject, 0))
      .toBeUndefined();
    // One bond of a group colored, one atom label colored: told apart. Both alike: not.
    expect(exchangeAt({ ...molecule, style: { bondColors: { [ab]: "#d00000" } } }, 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, style: { atomLabelColors: { [c]: "#0000d0" } } }, 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, style: { bondColors: { [ab]: "#d00000", [cb]: "#d00000" }, atomLabelColors: { [a]: "#00f", [c]: "#00f" } } }, 0))
      .toBeDefined();
    // A file's record of one atom, a group, an abbreviation's atoms, an atom a file marked.
    const unknown = (records: Record<string, unknown>) => ({ ...molecule, compatibility: { warnings: [], unknown: records } });
    expect(exchangeAt(unknown({ cdxmlAtomStereochemistryByAtomId: { [a]: { assignment: "R", cdxmlAtomId: "7" } } }), 0)).toBeUndefined();
    expect(exchangeAt(unknown({ cdxmlStatedHandMarkedAtomIds: [c] }), 0)).toBeUndefined();
    expect(exchangeAt(unknown({ cdxmlAbbreviations: [{ atomIds: [a] }] }), 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, superatoms: [{ label: "Me", atomIds: [a], attachmentPoints: [], warnings: [] }] }, 0)).toBeUndefined();
    // Where the atoms came from never tells them apart.
    const provenance = unknown({ cdxmlAtomIdsByAtomId: { [a]: "12", [c]: "14" }, cdxmlBondIdsByBondId: { [ab]: "13", [cb]: "15" } });
    expect(exchangeAt({ ...provenance, atoms: provenance.atoms.map((each, i) => ({ ...each, cdxmlSourceId: String(20 + i) })) }, 0)).toBeDefined();
  });

  it("finds none where another object refers to one of the two: a mark, by any id, or a bracket around one", () => {
    const molecule = { ...methyls(), id: "m" };
    const [a, c] = [molecule.atoms[0]!.id, molecule.atoms[2]!.id];
    expect(exchangeAt(molecule, 0, referredIn(page(molecule, [markOn(c)]), "m"))).toBeUndefined();
    // A mark on the other end, or on another molecule's atom of the same id: no matter.
    expect(exchangeAt(molecule, 0, referredIn(page(molecule, [markOn(molecule.atoms[4]!.id)]), "m"))).toBeDefined();
    expect(exchangeAt(molecule, 0, referredIn(page(molecule, [markOn(a, "n")]), "m"))).toBeDefined();
    // Ids may hold any character: a double quote in the atom's and the molecule's.
    const quoted = { ...molecule, id: 'm"1', atoms: molecule.atoms.map((each, i) => i === 2 ? { ...each, id: 'c"3' } : each),
      bonds: molecule.bonds.map(bond => bond.toAtomId === c ? { ...bond, toAtomId: 'c"3' } : bond.fromAtomId === c ? { ...bond, fromAtomId: 'c"3' } : bond) };
    expect(exchangeAt(quoted, 0)).toBeDefined();
    expect(exchangeAt(quoted, 0, referredIn(page(quoted, [markOn('c"3', 'm"1')]), 'm"1'))).toBeUndefined();
    // A bracket pair around one methyl and not the other: told apart. Around the whole molecule: not.
    const d = Math.hypot(molecule.atoms[0]!.x - molecule.atoms[1]!.x, molecule.atoms[0]!.y - molecule.atoms[1]!.y) / 3;
    const brackets = (atoms: MoleculeObject["atoms"]) => {
      const [left, right] = [Math.min(...atoms.map(each => each.x)) - d, Math.max(...atoms.map(each => each.x)) + d];
      const [top, bottom] = [Math.min(...atoms.map(each => each.y)) - d, Math.max(...atoms.map(each => each.y)) + d];
      const glyph = (id: string, side: "open" | "close", x: number) => ({
        id, type: "bracket", bracketKind: "round", side, pairId: "p", x, y: top, width: 1, height: bottom - top, rotation: 0, style: {}, containedObjectIds: []
      }) as unknown as DocumentObject;
      return referredIn(page(molecule, [glyph("o", "open", left), glyph("k", "close", right - 1)]), "m");
    };
    expect(exchangeAt(molecule, 0, brackets([molecule.atoms[0]!]))).toBeUndefined();
    expect(exchangeAt(molecule, 0, brackets(molecule.atoms))).toBeDefined();
  });

  it("finds none where a bond of one of the two is brought in front at a crossing (review 4)", () => {
    const molecule = { ...methyls(), id: "m" };
    const other = { ...methyls(), id: "n" };
    const crossing = (bondId: string) => {
      const document = page(molecule, [other]);
      const [own, theirs] = [{ objectId: "m", bondId }, { objectId: "n", bondId: other.bonds[0]!.id }];
      return referredIn({ ...document, pages: [{ ...document.pages[0]!, crossings: [{ bonds: [own, theirs], front: own }] }] }, "m");
    };
    // The first methyl's bond, then the other end's.
    expect(exchangeAt(molecule, 0, crossing(molecule.bonds[0]!.id))).toBeUndefined();
    expect(exchangeAt(molecule, 0, crossing(molecule.bonds[3]!.id))).toBeDefined();
  });

  it("finds the match that pairs a colored bond with a colored bond, whatever the order of equal branches (review 5)", () => {
    // CC(C)C(C(C)C)=CC: a methyl bond red on each isopropyl, the first branch of one and the second of the other.
    const molecule = drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 0], ["C", 34, -20], ["C", 17, -30], ["C", 51, -30],
      ["C", 51, 10], ["C", 68, 0]], [[1, 2], [2, 3], [2, 4], [4, 5], [5, 6], [5, 7], [4, 8, 2], [8, 9]]);
    const red = { ...molecule, style: { bondColors: { [molecule.bonds[0]!.id]: "#d00000", [molecule.bonds[5]!.id]: "#d00000" } } };
    const after = exchangeAt(red, 0);
    expect(places(red, after)).toEqual([6, 4, 5, 3, 1, 2, 0, 7, 8]);
    expect(onlyExchanged(red, after!)).toBeUndefined();
    // Uncolored, the first match found pairs the first branches; colored so, it is the one.
    expect(places(molecule, exchangeAt(molecule, 0))).toEqual([5, 4, 6, 3, 1, 0, 2, 7, 8]);
    // That match on the red drawing moves a red line where a black one was: not the same picture.
    expect(onlyExchanged(red, { ...red, atoms: red.atoms.map((atom, i) => ({ ...atom, x: red.atoms[[5, 4, 6, 3, 1, 0, 2, 7, 8][i]!]!.x,
      y: red.atoms[[5, 4, 6, 3, 1, 0, 2, 7, 8][i]!]!.y })) })).toBe("the picture changed");
  });

  it("exchanges a molecule the CDXML importer read beside a reaction scheme", () => {
    const fragment = (id: string, x: number) => `<fragment id="${id}"><n id="${id}1" p="${x} 60"/><n id="${id}2" p="${x + 15} 60" Element="8"/>
      <b id="${id}3" B="${id}1" E="${id}2"/></fragment>`;
    const opened = openChemDraftPayload(`<CDXML><page id="1">
      <scheme id="900"><step id="901" ReactionStepReactants="10" ReactionStepProducts="30" ReactionStepArrows="50"/></scheme>
      ${fragment("10", 10)}${fragment("30", 190)}
      <graphic id="50" GraphicType="Line" ArrowType="FullHead" BoundingBox="160 60 100 60"/>
      <fragment id="80"><n id="81" p="100 192.5"/><n id="82" p="113 200"/><n id="83" p="100 207.5"/><n id="84" p="128 200"/><n id="85" p="141 192.5"/>
        <b id="86" B="81" E="82"/><b id="87" B="83" E="82"/><b id="88" B="82" E="84" Order="2"/><b id="89" B="84" E="85"/></fragment>
    </page></CDXML>`);
    const document = opened.document!;
    const objects = document.pages[0]!.objects;
    expect(objects.some(object => object.type === "reaction")).toBe(true);
    const molecule = objects.find(object => object.type === "molecule" && object.compatibility?.originalId === "80") as MoleculeObject;
    expect(molecule.atoms).toHaveLength(5);
    expect(molecule.compatibility?.unknown.cdxmlAtomIdsByAtomId).toBeDefined();
    const ends = (bond: MoleculeObject["bonds"][number]) => [bond.fromAtomId, bond.toAtomId];
    const end = molecule.atoms.find(atom => molecule.bonds.filter(bond => ends(bond).includes(atom.id)).length === 3)!;
    const methyl = molecule.atoms.find(atom => molecule.bonds.some(bond => bond.order === "single" && ends(bond).includes(end.id) && ends(bond).includes(atom.id)))!;
    const after = equalGroupsExchanged(molecule, doubleBond(molecule), methyl.id, referredIn(document, molecule.id));
    expect(after).toBeDefined();
    expect(onlyExchanged(molecule, after!)).toBeUndefined();
  });
});

describe("onlyExchanged", () => {
  it("passes the exchanged drawing: every place and every line of the picture as before", () => {
    for (const [molecule, atom] of [[methyls(), 0], [ethyls(), 0], [cyclohexylidene(), 1]] as const) {
      const after = exchangeAt(molecule, atom)!;
      expect(onlyExchanged(molecule, after)).toBeUndefined();
      const picture = (drawing: MoleculeObject) => {
        const at = (id: string) => drawing.atoms.find(each => each.id === id)!;
        return [drawing.atoms.map(each => `${each.element} ${each.x} ${each.y}`).sort(),
          drawing.bonds.map(bond => `${[at(bond.fromAtomId), at(bond.toAtomId)].map(each => `${each.x} ${each.y}`).sort().join("-")} ${bond.order}`).sort()];
      };
      expect(picture(after)).toEqual(picture(molecule));
      expect(after.atoms.some((each, i) => each.x !== molecule.atoms[i]!.x || each.y !== molecule.atoms[i]!.y)).toBe(true);
    }
  });

  it("refuses two unequal atoms exchanged, an atom moved, or anything else changed", () => {
    const molecule = methyls();
    const swap = (i: number, j: number) => ({ ...molecule, atoms: molecule.atoms.map((each, k) => k === i || k === j
      ? { ...each, x: molecule.atoms[i + j - k]!.x, y: molecule.atoms[i + j - k]!.y } : each) });
    // C1 and C5 are both carbons, but bonded to other places.
    expect(onlyExchanged(molecule, swap(0, 4))).toBe("the picture changed");
    const amine = drawn([["C", 0, 0], ["C", 17, 10], ["N", 17, 30], ["C", 34, 0], ["C", 51, 10]], [[1, 2], [2, 3], [2, 4, 2], [4, 5]]);
    expect(onlyExchanged(amine, { ...amine, atoms: amine.atoms.map((each, k) => k === 0 || k === 2
      ? { ...each, x: amine.atoms[2 - k]!.x, y: amine.atoms[2 - k]!.y } : each) })).toBe("the picture changed");
    expect(onlyExchanged(molecule, { ...molecule, atoms: molecule.atoms.map((each, k) => k === 0 ? { ...each, x: each.x + 1 } : each) }))
      .toBe("the picture changed");
    expect(onlyExchanged(molecule, { ...molecule, atoms: molecule.atoms.map((each, k) => k === 0 ? { ...each, isotope: 13 } : each) }))
      .toBe("more than the atoms' places changed");
    expect(onlyExchanged(molecule, { ...molecule, bonds: molecule.bonds.slice(1) })).toBe("more than the atoms' places changed");
    expect(onlyExchanged(molecule, { ...molecule, style: { bondColors: { x: "#f00" } } })).toBe("more than the atoms' places changed");
  });
});
