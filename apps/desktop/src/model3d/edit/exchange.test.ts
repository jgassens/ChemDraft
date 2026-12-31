// The exchange of two equal groups at a double bond in the drawing, on drawings written by hand and one the CDXML
// importer read: which atoms trade places, when none do (the user could tell the two apart), and the final check that
// a drawing differs from another in nothing but which atom stands where.
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import type { ChemDraftDocument, DocumentObject, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { createEmptyDocument } from "@chemdraft/chem-core";
import { moleculeFillCycleKey, planPageSvgRender } from "@chemdraft/layout-engine";
import { elementFragments } from "@chemdraft/layout-engine/testing";
import { describe, expect, it } from "vitest";
import { drawn } from "./editTestKit";
import { bracketsHold, equalGroupsExchanged, exchangedAtoms, exchangedFor, onlyExchanged, referredIn } from "./exchange";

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

  it("finds none where an atom or bond of one group has another value, or a superatom or R-group names one of their atoms", () => {
    const molecule = methyls();
    const [a, c] = [molecule.atoms[0]!.id, molecule.atoms[2]!.id];
    const atom = (change: (each: MoleculeObject["atoms"][number]) => object) =>
      ({ ...molecule, atoms: molecule.atoms.map((each, i) => i === 2 ? { ...each, ...change(each) } : each) }) as MoleculeObject;
    expect(exchangeAt(atom(() => ({ labelVisible: true })), 0)).toBeUndefined();
    expect(exchangeAt(atom(() => ({ isotope: 13 })), 0)).toBeUndefined();
    expect(exchangeAt(atom(each => ({ labelBondSide: { side: "left", atomId: each.id } })), 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, bonds: molecule.bonds.map((bond, i) => i === 0 ? { ...bond, display: { bondStyle: "bold" } } : bond) } as MoleculeObject, 0))
      .toBeUndefined();
    // A group or an R-group with one of the atoms, or an attachment point on one of their atoms or bonds.
    const point = (anchor: object) => [{ kind: "atom", objectId: molecule.id, ...anchor }] as MoleculeObject["rGroups"][number]["attachmentPoints"];
    expect(exchangeAt({ ...molecule, superatoms: [{ label: "Me", atomIds: [a], attachmentPoints: [], warnings: [] }] }, 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, superatoms: [{ label: "G", attachmentPoints: point({ atomId: c }), warnings: [] }] }, 0)).toBeUndefined();
    expect(exchangeAt({ ...molecule, rGroups: [{ label: "R1", querySemantics: "unknown", attachmentPoints: point({ atomId: a }), warnings: [] }] }, 0))
      .toBeUndefined();
    expect(exchangeAt({ ...molecule, rGroups: [{ label: "R1", querySemantics: "unknown",
      attachmentPoints: point({ kind: "bond", bondId: molecule.bonds[1]!.id }), warnings: [] }] }, 0)).toBeUndefined();
    // On the other end: no matter.
    expect(exchangeAt({ ...molecule, superatoms: [{ label: "Et", atomIds: [molecule.atoms[4]!.id], attachmentPoints: [], warnings: [] }] }, 0))
      .toBeDefined();
  });

  it("exchanges groups that a color, a ring fill, a file's record or provenance tells apart: each stays under its own id", () => {
    const molecule = methyls();
    const [a, c] = [molecule.atoms[0]!.id, molecule.atoms[2]!.id];
    const [ab] = [molecule.bonds[0]!.id];
    const unknown = (records: Record<string, unknown>) => ({ ...molecule, compatibility: { warnings: [], unknown: records } });
    for (const told of [
      { ...molecule, style: { bondColors: { [ab]: "#d00000" } } },
      { ...molecule, style: { atomLabelColors: { [c]: "#0000d0" } } },
      unknown({ cdxmlAtomStereochemistryByAtomId: { [a]: { assignment: "R", cdxmlAtomId: "7" } } }),
      unknown({ cdxmlStatedHandMarkedAtomIds: [c] }),
      unknown({ cdxmlAbbreviations: [{ atomIds: [a] }] }),
      unknown({ layers: [{ name: "one", atoms: { [a]: 1 } }, { name: "two", atoms: { [c]: 1 } }] }),
      unknown({ cdxmlAtomIdsByAtomId: { [a]: "12", [c]: "14" }, cdxmlBondIdsByBondId: { [ab]: "13" } })
    ] as MoleculeObject[]) {
      const after = exchangeAt(told, 0);
      expect(places(told, after)).toEqual([2, 1, 0, 3, 4]);
      expect(after!.style).toBe(told.style);
      expect(after!.compatibility).toBe(told.compatibility);
      expect(onlyExchanged(told, after!)).toBeUndefined();
    }
  });

  it("exchanges atoms whose ids are an element symbol or a field name like any others", () => {
    const molecule = methyls();
    for (const id of ["C", "order", "element"]) {
      const c = molecule.atoms[2]!.id;
      const renamed = { ...molecule, atoms: molecule.atoms.map(each => each.id === c ? { ...each, id } : each),
        bonds: molecule.bonds.map(bond => ({ ...bond, fromAtomId: bond.fromAtomId === c ? id : bond.fromAtomId, toAtomId: bond.toAtomId === c ? id : bond.toAtomId })) };
      expect(places(renamed, exchangeAt(renamed, 0)), id).toEqual([2, 1, 0, 3, 4]);
    }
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
    // Atoms that move away instead of trading places could leave a pair that holds all of them.
    const one = new Set([molecule.atoms[0]!.id]);
    expect([undefined, true].map(moved => brackets(molecule.atoms)(one, new Set(), moved))).toEqual([false, true]);
    expect(referredIn(page(molecule), "m")(one, new Set(), true)).toBe(false);
  });

  it("asks the bracket question of a page by itself: some of the atoms, or all of them where they move away", () => {
    const molecule = { ...methyls(), id: "m" };
    const d = 8;
    const glyph = (id: string, side: "open" | "close", x: number, top: number, bottom: number) => ({
      id, type: "bracket", bracketKind: "round", side, pairId: "p", x, y: top, width: 1, height: bottom - top, rotation: 0, style: {}, containedObjectIds: []
    }) as unknown as DocumentObject;
    const around = (atoms: MoleculeObject["atoms"]) => page(molecule, [
      glyph("o", "open", Math.min(...atoms.map(each => each.x)) - d, Math.min(...atoms.map(each => each.y)) - d, Math.max(...atoms.map(each => each.y)) + d),
      glyph("k", "close", Math.max(...atoms.map(each => each.x)) + d - 1, Math.min(...atoms.map(each => each.y)) - d, Math.max(...atoms.map(each => each.y)) + d)
    ]).pages[0]!;
    const all = new Set(molecule.atoms.map(atom => atom.id));
    // Around two atoms: some of all five are held; around all five, none is left out, so only a move takes them from it.
    expect(bracketsHold(around(molecule.atoms.slice(0, 2)), "m", all)).toBe(true);
    expect(bracketsHold(around(molecule.atoms), "m", all)).toBe(false);
    expect(bracketsHold(around(molecule.atoms), "m", all, true)).toBe(true);
    expect(bracketsHold(around(molecule.atoms.slice(0, 2)), "other", all, true)).toBe(false);
    expect(bracketsHold(page(molecule).pages[0]!, "m", all, true)).toBe(false);
  });

  it("names the double bond from the reason and exchanges at the atom given, once it could be E or Z only now", () => {
    const molecule = methyls();
    const bond = molecule.bonds.find(each => each.order === "double")!;
    const names = (id: string) => `C${molecule.atoms.findIndex(atom => atom.id === id) + 1}`;
    const why = `the model doesn't match the new drawing: the ${names(bond.fromAtomId)}=${names(bond.toAtomId)} double bond would change its E geometry`;
    const doubles = { could: new Set<string>(), can: new Set([bond.id]) };
    const exchanged = exchangedFor(molecule, molecule.atoms[0]!.id, why, doubles);
    expect(places(molecule, exchanged)).toEqual([2, 1, 0, 3, 4]);
    expect([...exchangedAtoms(molecule, exchanged!)]).toEqual([molecule.atoms[0]!.id, molecule.atoms[2]!.id]);
    // No such double bond, one that could be E/Z before, or an atom of another group: none.
    expect(exchangedFor(molecule, molecule.atoms[0]!.id, "another reason", doubles)).toBeUndefined();
    expect(exchangedFor(molecule, molecule.atoms[0]!.id, why, { ...doubles, could: new Set([bond.id]) })).toBeUndefined();
    expect(exchangedFor(molecule, molecule.atoms[4]!.id, why, doubles)).toBeUndefined();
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

  it("finds a match of equal branches whatever their colors: each color stays with its bond (review 5)", () => {
    // CC(C)C(C(C)C)=CC: a methyl bond red on each isopropyl, the first branch of one and the second of the other.
    const molecule = drawn([["C", 0, 0], ["C", 17, 10], ["C", 17, 30], ["C", 34, 0], ["C", 34, -20], ["C", 17, -30], ["C", 51, -30],
      ["C", 51, 10], ["C", 68, 0]], [[1, 2], [2, 3], [2, 4], [4, 5], [5, 6], [5, 7], [4, 8, 2], [8, 9]]);
    const red = { ...molecule, style: { bondColors: { [molecule.bonds[0]!.id]: "#d00000", [molecule.bonds[5]!.id]: "#d00000" } } };
    const after = exchangeAt(red, 0);
    expect(places(red, after)).toEqual(places(molecule, exchangeAt(molecule, 0)));
    expect(after!.bonds).toBe(red.bonds);
    expect(after!.style).toBe(red.style);
    expect(onlyExchanged(red, after!)).toBeUndefined();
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

// What the page draws, read back from the layout engine: each color, fill and number stays with its own atom or bond, and
// so shows where that atom or bond now stands.
describe("the drawing after an exchange", () => {
  const RED = "#d00000", GREEN = "#00a050";
  const render = (molecule: MoleculeObject) => planPageSvgRender(page(molecule).pages[0]!).fragments.flatMap(elementFragments);
  const at = (molecule: MoleculeObject, id: string) => molecule.atoms.find(atom => atom.id === id)!;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  /** Each colored bond's line lies between its own two atoms, in its color. */
  const linesStay = (molecule: MoleculeObject, fragments: ReturnType<typeof render>) => {
    for (const [id, color] of Object.entries(molecule.style.bondColors as Record<string, string>)) {
      const bond = molecule.bonds.find(each => each.id === id)!;
      const [from, to] = [at(molecule, bond.fromAtomId), at(molecule, bond.toAtomId)];
      const lines = fragments.filter(f => f.attrs["data-bond-id"] === id && String(f.attrs.class).includes("native-bond-line"));
      expect(lines.length, id).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line.attrs.stroke).toBe(color);
        expect(near((Number(line.attrs.x1) + Number(line.attrs.x2)) / 2, (from.x + to.x) / 2)).toBe(true);
        expect(near((Number(line.attrs.y1) + Number(line.attrs.y2)) / 2, (from.y + to.y) / 2)).toBe(true);
      }
    }
  };

  it("keeps a ring fill, bond colors and atom numbers on their own atoms and bonds, cyclopropyl for cyclopropyl (review)", () => {
    // C1CC1C(C2CC2)=CC: two cyclopropyls on C4; the first filled green, a bond of it and C4-C5 red, atom numbers shown.
    const plain = drawn([["C", -40, -30], ["C", -20, -40], ["C", -17, -10], ["C", 0, 0], ["C", 0, 20], ["C", -10, 40], ["C", 12, 40],
      ["C", 17, -10], ["C", 34, 0]], [[1, 2], [2, 3], [3, 1], [3, 4], [4, 5], [5, 6], [6, 7], [7, 5], [4, 8, 2], [8, 9]]);
    const ring = moleculeFillCycleKey(plain.bonds.slice(0, 3).map(bond => bond.id));
    const molecule = { ...plain, style: { ...plain.style, atomIndicatorShowAtomNumbers: true, ringStyles: { [ring]: { fillColor: GREEN, fillOpacity: 0.5 } },
      bondColors: { [plain.bonds[1]!.id]: RED, [plain.bonds[4]!.id]: RED } } } as MoleculeObject;
    const after = exchangeAt(molecule, 2);
    expect(after).toBeDefined();
    expect(onlyExchanged(molecule, after!)).toBeUndefined();
    const [before, drawnAfter] = [render(molecule), render(after!)];
    // The green fill is the first ring's still, around its atoms where they stand now: where the other ring was.
    // To the path's three decimals.
    const corner = (x: number, y: number) => `${x.toFixed(3)} ${y.toFixed(3)}`;
    const corners = (molecule: MoleculeObject, ids: string[]) => ids.map(id => corner(at(molecule, id).x, at(molecule, id).y)).sort();
    const fillCorners = (fragments: typeof before) => {
      const fills = fragments.filter(f => f.attrs["data-molecule-fill-ring"] === "true" && f.attrs.fill === GREEN);
      expect(fills).toHaveLength(1);
      expect(fills[0]!.attrs["data-ring-key"]).toBe(ring);
      return [...String(fills[0]!.attrs.d).matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map(([, x, y]) => corner(Number(x), Number(y))).sort();
    };
    const [first, second] = [plain.atoms.slice(0, 3), plain.atoms.slice(4, 7)].map(atoms => atoms.map(atom => atom.id));
    expect(fillCorners(before)).toEqual(corners(molecule, first!));
    expect(fillCorners(drawnAfter)).toEqual(corners(after!, first!));
    expect(fillCorners(drawnAfter)).toEqual(corners(molecule, second!));
    linesStay(molecule, before);
    linesStay(after!, drawnAfter);
    // Each atom's number, by its place in the atom list, beside it where it stands now.
    const numbers = drawnAfter.filter(f => f.attrs["data-atom-indicator"] === "number");
    expect(numbers).toHaveLength(after!.atoms.length);
    after!.atoms.forEach((atom, i) => {
      const number = numbers.find(f => f.attrs["data-atom-id"] === atom.id)!;
      expect(number.children).toMatchObject([{ text: String(i + 1) }]);
      expect([number.attrs.x, number.attrs.y]).toEqual([atom.x + 8, atom.y - 8]);
    });
    // And so the numbers of the first ring now show where the second ring's did.
    expect(after!.atoms.slice(0, 3).map(atom => corner(atom.x, atom.y)).sort()).toEqual(corners(molecule, second!));
  });

  it("keeps one red methyl of CC(C)=CC red where it now stands", () => {
    const plain = methyls();
    const molecule = { ...plain, style: { ...plain.style, bondColors: { [plain.bonds[0]!.id]: RED } } } as MoleculeObject;
    const after = exchangeAt(molecule, 0)!;
    expect(places(molecule, after)).toEqual([2, 1, 0, 3, 4]);
    expect(onlyExchanged(molecule, after)).toBeUndefined();
    linesStay(molecule, render(molecule));
    linesStay(after, render(after));
    // The red line is drawn where the other methyl's black one was.
    const red = render(after).find(f => f.attrs.stroke === RED && String(f.attrs.class).includes("native-bond-line"))!;
    const [b, c] = [plain.atoms[1]!, plain.atoms[2]!];
    expect(near((Number(red.attrs.x1) + Number(red.attrs.x2)) / 2, (b.x + c.x) / 2)).toBe(true);
    expect(near((Number(red.attrs.y1) + Number(red.attrs.y2)) / 2, (b.y + c.y) / 2)).toBe(true);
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
    expect(onlyExchanged(molecule, swap(0, 4))).toBe("the skeleton changed");
    const amine = drawn([["C", 0, 0], ["C", 17, 10], ["N", 17, 30], ["C", 34, 0], ["C", 51, 10]], [[1, 2], [2, 3], [2, 4, 2], [4, 5]]);
    expect(onlyExchanged(amine, { ...amine, atoms: amine.atoms.map((each, k) => k === 0 || k === 2
      ? { ...each, x: amine.atoms[2 - k]!.x, y: amine.atoms[2 - k]!.y } : each) })).toBe("the skeleton changed");
    expect(onlyExchanged(molecule, { ...molecule, atoms: molecule.atoms.map((each, k) => k === 0 ? { ...each, x: each.x + 1 } : each) }))
      .toBe("the skeleton changed");
    expect(onlyExchanged(molecule, { ...molecule, atoms: molecule.atoms.map((each, k) => k === 0 ? { ...each, isotope: 13 } : each) }))
      .toBe("more than the atoms' places changed");
    expect(onlyExchanged(molecule, { ...molecule, bonds: molecule.bonds.slice(1) })).toBe("more than the atoms' places changed");
    expect(onlyExchanged(molecule, { ...molecule, style: { bondColors: { x: "#f00" } } })).toBe("more than the atoms' places changed");
  });
});
