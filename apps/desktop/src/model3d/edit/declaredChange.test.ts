import { describe, expect, it } from "vitest";
import { flatBond } from "./closeRing";
import { declaredChange, withoutMark, type DeclaredChange } from "./declaredChange";
import { drawn } from "./editTestKit";
import type { MoleculeObject } from "@chemdraft/chem-core";

const declaration = (ids: readonly string[]) => ({ addedCarbons: [], addedBonds: [], movedPiece: { atoms: ids } });

function moved(molecule: ReturnType<typeof drawn>, place: (x: number, y: number) => [number, number]) {
  return { ...molecule, atoms: molecule.atoms.map(atom => {
    const [x, y] = place(atom.x, atom.y);
    return { ...atom, x, y };
  }) };
}

function turned(molecule: ReturnType<typeof drawn>, degrees: number) {
  const angle = degrees * Math.PI / 180;
  return moved(molecule, (x, y) => [200 + x * Math.cos(angle) - y * Math.sin(angle), 100 + x * Math.sin(angle) + y * Math.cos(angle)]);
}

const bent = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 30, 30]], [[1, 2], [2, 3]]);
const branched = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", -20, 20], ["C", 0, -30]], [[1, 2], [1, 3], [1, 4]]);

describe("a moved flat piece", () => {
  it.each([0, 37, 90, 180])("accepts a bent piece turned by %i degrees", degrees => {
    const before = bent(), after = turned(before, degrees);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it.each([0, 37, 90, 180])("accepts a branched piece turned by %i degrees", degrees => {
    const before = branched(), after = turned(before, degrees);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it("refuses a mirrored piece", () => {
    const before = branched(), after = moved(before, (x, y) => [200 - x, 100 + y]);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("mirrored");
  });

  it("refuses a stretched piece", () => {
    const before = branched(), after = moved(before, (x, y) => [1.1 * x, y]);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("did not move rigidly");
  });

  it("refuses one atom out of place", () => {
    const before = branched();
    const after = turned(before, 37);
    after.atoms[2] = { ...after.atoms[2]!, x: after.atoms[2]!.x + 0.1 };
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toContain("did not move rigidly");
  });

  it("accepts a straight piece turned out of its line", () => {
    const before = drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0]], [[1, 2], [2, 3]]);
    const after = turned(before, 37);
    expect(declaredChange(before, after, declaration(before.atoms.map(atom => atom.id)))).toBeUndefined();
  });

  it("accepts one atom and a two-atom piece turned by 90 degrees", () => {
    const one = drawn([["C", 0, 0]], []);
    expect(declaredChange(one, turned(one, 90), declaration(one.atoms.map(atom => atom.id)))).toBeUndefined();
    const two = drawn([["C", 0, 0], ["O", 30, 0]], [[1, 2]]);
    expect(declaredChange(two, turned(two, 90), declaration(two.atoms.map(atom => atom.id)))).toBeUndefined();
  });
});

describe("a stated center left without a mark", () => {
  // A center with a wedge to the bromine; the second drawing has a hashed bond from it as well.
  const center = (second = false) => drawn([["C", 0, 0], ["F", 30, 0], ["Cl", -30, 0], ["Br", 0, 30], ["C", 0, -30]],
    [[1, 2, 1, second ? 6 : 0], [1, 3], [1, 4, 1, 1], [1, 5]]);
  const without = (molecule: MoleculeObject, atomId: string): MoleculeObject => ({ ...molecule,
    atoms: molecule.atoms.filter(atom => atom.id !== atomId),
    bonds: molecule.bonds.filter(bond => bond.fromAtomId !== atomId && bond.toAtomId !== atomId) });
  const erasing = (before: MoleculeObject, unstated?: readonly string[]) => {
    const bromine = before.atoms.find(atom => atom.element === "Br")!;
    const bond = before.bonds.find(each => each.toAtomId === bromine.id)!;
    return { after: without(before, bromine.id), declared: { addedCarbons: [], addedBonds: [], erased: { atoms: [bromine.id], bonds: [bond.id], marksGone: [], ...(unstated ? { unstated } : {}) } } };
  };

  it("accepts the atom named, which was stated and has no mark of its own now", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[0]!.id]);
    expect(declaredChange(before, after, declared)).toBeUndefined();
  });

  it("refuses an atom that was no stated center", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[4]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("refuses an atom that still has a mark of its own", () => {
    const before = center(true);
    const { after, declared } = erasing(before, [before.atoms[0]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("refuses an atom that is gone", () => {
    const before = center();
    const { after, declared } = erasing(before, [before.atoms[3]!.id]);
    expect(declaredChange(before, after, declared)).toContain("unstated");
  });

  it("still accepts the erase without the list: it only tells what the page has to say", () => {
    const before = center();
    const { after, declared } = erasing(before);
    expect(declaredChange(before, after, declared)).toBeUndefined();
  });
});

describe("what a drop's bond declares beside it", () => {
  const ids = (molecule: MoleculeObject, ...indices: number[]) => indices.map(i => molecule.atoms[i]!.id);
  /** The flat drawing's own bond between two atoms of `molecule`, by index. */
  const bonded = (molecule: MoleculeObject, a: number, b: number) => {
    const made = flatBond(molecule, a, b);
    if ("status" in made) throw new Error(made.reason);
    return made;
  };
  const drop = (molecule: MoleculeObject, a: number, b: number, dropped?: DeclaredChange["dropped"]): DeclaredChange =>
    ({ addedCarbons: [], addedBonds: [ids(molecule, a, b) as [string, string]], ...(dropped ? { dropped } : {}) });
  // 2,2-dimethylbutane, drawn: its C2 has no hydrogen, its C4 has two.
  const quaternary = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 30, -30], ["C", 30, 30], ["C", 60, 0], ["C", 90, 0]], [[1, 2], [2, 3], [2, 4], [2, 5], [5, 6]]);
  // A wedge from C2 of butan-2-ol's carbon chain, and a double bond away from it.
  const marked = () => drawn([["C", 0, 0], ["C", 30, 0], ["O", 30, -30], ["C", 60, 0], ["C", 90, 0]], [[1, 2], [2, 3, 1, 1], [2, 4], [4, 5]]);
  const restyled = (molecule: MoleculeObject, index: number, style: string | undefined): MoleculeObject => ({ ...molecule,
    bonds: molecule.bonds.map((bond, k) => k !== index ? bond : style ? { ...bond, display: { ...bond.display, bondStyle: style as never } } : withoutMark(bond)) });

  it("accepts an end that gives no hydrogen, named as full", () => {
    const before = quaternary(), after = bonded(before, 1, 5);
    expect(declaredChange(before, after, drop(before, 1, 5, { full: ids(before, 1) }))).toBeUndefined();
  });

  it("refuses that end unnamed, an end that has hydrogens named as full, and a full atom that is no end", () => {
    const before = quaternary(), after = bonded(before, 1, 5);
    expect(declaredChange(before, after, drop(before, 1, 5))).toContain("the hydrogens on C");
    const ethyl = bonded(before, 0, 5);
    expect(declaredChange(before, ethyl, drop(before, 0, 5, { full: ids(before, 0) }))).toContain("the hydrogens on C");
    expect(declaredChange(before, after, drop(before, 1, 5, { full: ids(before, 1, 2) }))).toContain("no end of a new bond");
  });

  it("accepts a mark gone at an end of the new bond, and refuses more than the mark, or a bond that had none", () => {
    // The center C2 is dropped on C5: the wedge to the oxygen is at an end of the new bond.
    const before = marked(), made = bonded(before, 1, 4);
    const gone = restyled(made, 1, undefined);
    expect(declaredChange(before, gone, drop(before, 1, 4, { marksGone: [before.bonds[1]!.id] }))).toBeUndefined();
    expect(declaredChange(before, gone, drop(before, 1, 4))).toContain(`the bond ${before.bonds[1]!.id} changed`);
    const more = { ...gone, bonds: gone.bonds.map((bond, k) => k === 1 ? { ...bond, order: "double" as const } : bond) };
    expect(declaredChange(before, more, drop(before, 1, 4, { marksGone: [before.bonds[1]!.id] }))).toContain("more than its mark changed");
    expect(declaredChange(before, made, drop(before, 1, 4, { marksGone: [before.bonds[2]!.id] }))).toContain("it had no mark to lose");
  });

  it("accepts a wedge turned over at an end of the new bond, and refuses it turned into another mark, undeclared, or said both to go and to turn", () => {
    const before = marked(), made = bonded(before, 1, 4);
    const id = before.bonds[1]!.id;
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 1, 4, { marksTurned: [id] }))).toBeUndefined();
    expect(declaredChange(before, restyled(made, 1, "wavy"), drop(before, 1, 4, { marksTurned: [id] }))).toContain("more than its mark turned over");
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 1, 4))).toContain(`the bond ${id} changed`);
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 1, 4, { marksTurned: [id], marksGone: [id] }))).toBeDefined();
    expect(declaredChange(before, made, drop(before, 1, 4, { marksTurned: [before.bonds[2]!.id] }))).toContain("no wedge or hashed mark");
  });

  it("refuses a mark gone or turned over where the new bond is neither at its center nor on its ring, or where there is no new bond", () => {
    // A ring of C4, C5 and C6 closes beside the center C2 (a wedge to O3), which is no end and not on that ring: its wedge keeps what it says.
    const before = drawn([["C", 0, 0], ["C", 30, 0], ["O", 30, -30], ["C", 60, 0], ["C", 90, 0], ["C", 120, 0]], [[1, 2], [2, 3, 1, 1], [2, 4], [4, 5], [5, 6]]);
    const made = bonded(before, 3, 5);
    const id = before.bonds[1]!.id;
    const reach = "its mark is not at an end of the new bond or on its ring";
    expect(declaredChange(before, restyled(made, 1, undefined), drop(before, 3, 5, { marksGone: [id] }))).toContain(reach);
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 3, 5, { marksTurned: [id] }))).toContain(reach);
    // With no new bond no mark may change that way.
    const none = { addedCarbons: [], addedBonds: [] };
    expect(declaredChange(before, restyled(before, 1, undefined), { ...none, dropped: { marksGone: [id] } })).toContain(reach);
    expect(declaredChange(before, restyled(before, 1, "hashed"), { ...none, dropped: { marksTurned: [id] } })).toContain(reach);
    // The same drop, its mark left as it was, is no fault.
    expect(declaredChange(before, made, drop(before, 3, 5))).toBeUndefined();
  });

  it("accepts a stated center's mark turned or gone when it is on the ring the new bond closes, though at no end of it", () => {
    // C1 on C5 closes C1-C2-C4-C5: C2 is on that ring (a bridged ring can turn a center there), named as the drop says.
    const before = marked(), made = bonded(before, 0, 4);
    const id = before.bonds[1]!.id;
    expect(declaredChange(before, restyled(made, 1, undefined), drop(before, 0, 4, { marksGone: [id] }))).toBeUndefined();
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 0, 4, { marksTurned: [id] }))).toBeUndefined();
  });

  it("accepts a wedge or hashed mark turned or gone at a center the new bond makes, and no wavy one there", () => {
    // C2 has two methyls, so it is no center; the methane on one of them (C4) makes it one, and the wedge may then state a side it did not.
    const before = drawn([["C", 0, 0], ["C", 30, 0], ["O", 30, -30], ["C", 60, 0], ["C", 200, 200]], [[1, 2], [2, 3, 1, 1], [2, 4]]);
    const made = bonded(before, 3, 4);
    const id = before.bonds[1]!.id;
    expect(declaredChange(before, restyled(made, 1, "hashed"), drop(before, 3, 4, { marksTurned: [id] }))).toBeUndefined();
    expect(declaredChange(before, restyled(made, 1, undefined), drop(before, 3, 4, { marksGone: [id] }))).toBeUndefined();
    // A wavy mark is named only at an end of the new bond.
    const wavy = restyled(before, 1, "wavy"), wavyMade = bonded(wavy, 3, 4);
    expect(declaredChange(wavy, restyled(wavyMade, 1, undefined), drop(wavy, 3, 4, { marksGone: [id] }))).toContain("its mark is not at an end of the new bond or on its ring");
  });

  it("accepts a double bond that has a side only since the bond, opened; refuses one that had a side, or more than its side", () => {
    // 2-methylbut-2-ene and a methane: the methane on one of the two equal methyls gives the double bond a side.
    const before = drawn([["C", 0, 0], ["C", 30, 0], ["C", 45, 26], ["C", 75, 26], ["C", 45, 52], ["C", 200, 200]], [[1, 2], [2, 3, 2], [3, 4], [3, 5]]);
    const double = before.bonds[1]!.id;
    const made = bonded(before, 3, 5);
    const open = { ...made, bonds: made.bonds.map(bond => bond.id === double ? { ...bond, stereo: "either" as const } : bond) };
    expect(declaredChange(before, open, drop(before, 3, 5, { opened: [double] }))).toBeUndefined();
    expect(declaredChange(before, open, drop(before, 3, 5))).toContain(`the bond ${double} changed`);
    const restyledOpen = { ...open, bonds: open.bonds.map(bond => bond.id === double ? { ...bond, display: { bondStyle: "bold" as never } } : bond) };
    expect(declaredChange(before, restyledOpen, drop(before, 3, 5, { opened: [double] }))).toContain("more than its side stated as unknown");
    // The same opened without the methane: its side could not be there.
    const alone = bonded(before, 0, 5);
    const openAlone = { ...alone, bonds: alone.bonds.map(bond => bond.id === double ? { ...bond, stereo: "either" as const } : bond) };
    expect(declaredChange(before, openAlone, drop(before, 0, 5, { opened: [double] }))).toContain("its side was there before the change, or is not there now");
  });

  it("accepts a stated side opened at an end of the new bond, and refuses it one atom further away", () => {
    // (E)-but-2-ene and a methane: the methane's bond at C2 can leave the drawing unable to show the side the model keeps.
    const before = drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0], ["C", 78, 15], ["C", 200, 200]], [[1, 2], [2, 3, 2], [3, 4]]);
    const double = before.bonds[1]!.id;
    const opened = (made: MoleculeObject) => ({ ...made, bonds: made.bonds.map(bond => bond.id === double ? { ...bond, stereo: "either" as const } : bond) });
    expect(declaredChange(before, opened(bonded(before, 1, 4)), drop(before, 1, 4, { opened: [double] }))).toBeUndefined();
    expect(declaredChange(before, opened(bonded(before, 1, 4)), drop(before, 1, 4))).toContain(`the bond ${double} changed`);
    const more = bonded(before, 1, 4);
    const restyledOpen = { ...opened(more), bonds: opened(more).bonds.map(bond => bond.id === double ? { ...bond, stereo: "either" as const, order: "single" as const } : bond) };
    expect(declaredChange(before, restyledOpen, drop(before, 1, 4, { opened: [double] }))).toContain("more than its side stated as unknown");
    // At C1, one atom away from the double bond: its side was there before, and still can be.
    expect(declaredChange(before, opened(bonded(before, 0, 4)), drop(before, 0, 4, { opened: [double] }))).toContain("its side was there before the change, or is not there now");
  });

  it("accepts the stated hydrogen count the flat drawing's join drops at an end, and no other atom's", () => {
    const plain = drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0], ["C", 200, 200]], [[1, 2], [2, 3]]);
    const before = { ...plain, atoms: plain.atoms.map((atom, i) => i === 0 || i === 1 ? { ...atom, hydrogenCount: i === 0 ? 3 : 2 } : atom) };
    const after = bonded(before, 0, 3);
    expect(after.atoms[0]!.hydrogenCount).toBeUndefined();
    expect(declaredChange(before, after, drop(before, 0, 3))).toBeUndefined();
    const other = { ...after, atoms: after.atoms.map((atom, i) => i === 1 ? { ...atom, hydrogenCount: undefined } : atom) };
    expect(declaredChange(before, other, drop(before, 0, 3))).toContain(`C ${before.atoms[1]!.id} changed`);
  });
});

describe("what the eraser may change besides what it takes", () => {
  // Propane beside (E)-but-2-ene: the erase takes propane's end carbon.
  const molecule = () => drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0], ["C", 0, 100], ["C", 30, 100], ["C", 45, 126], ["C", 75, 126]],
    [[1, 2], [2, 3], [4, 5], [5, 6, 2], [6, 7]]);
  /** The erase of atom `end` (propane's end carbon by default) by its bond `bond`; `change` says what else became of the drawing. */
  const erasing = (before: MoleculeObject, change: (after: MoleculeObject) => MoleculeObject, more: Partial<NonNullable<DeclaredChange["erased"]>> = {}, end = 2, bond = 1) => {
    const [gone, bondId] = [before.atoms[end]!.id, before.bonds[bond]!.id];
    const after = change({ ...before, atoms: before.atoms.filter(atom => atom.id !== gone), bonds: before.bonds.filter(each => each.id !== bondId) });
    return declaredChange(before, after, { addedCarbons: [], addedBonds: [], erased: { atoms: [gone], bonds: [bondId], marksGone: [], ...more } });
  };
  const bondOf = (molecule: MoleculeObject, k: number, fields: Partial<MoleculeObject["bonds"][number]>) =>
    ({ ...molecule, bonds: molecule.bonds.map((bond, i) => i === k ? { ...bond, ...fields } : bond) });

  it("opens a double bond that stays, its side not stated until now, anywhere, and nothing else of it", () => {
    // Without its groups told apart the double bond states no side: a methyl each end, each end with two hydrogens.
    const plain = drawn([["C", 0, 0], ["C", 30, 0], ["C", 60, 0], ["C", 0, 100], ["C", 30, 100]], [[1, 2], [2, 3], [4, 5, 2]]);
    const id = plain.bonds[2]!.id;
    expect(erasing(plain, after => bondOf(after, 1, { stereo: "either" }), { opened: [id] })).toBeUndefined();
    expect(erasing(plain, after => bondOf(after, 1, { stereo: "either" }))).toContain(`the bond ${id} changed`);
    expect(erasing(plain, after => bondOf(after, 1, { stereo: "either", display: { bondStyle: "bold" as never } }), { opened: [id] }))
      .toContain("more than its side stated as unknown");
    expect(erasing(plain, after => bondOf(after, 0, { stereo: "either" as never }), { opened: [plain.bonds[0]!.id] })).toContain("more than its side stated as unknown");
  });

  it("opens a double bond whose side was stated only where one of its ends lost a neighbor", () => {
    const before = molecule();
    const id = before.bonds[3]!.id;
    // Far away from the erased carbon: the side the drawing states stays stated, and opening it is refused.
    expect(erasing(before, after => bondOf(after, 2, { stereo: "either" }), { opened: [id] })).toContain("its stated side was opened where no end lost a neighbor");
    // The erase of the methyl on the double bond's own end: that end lost a neighbor, and the side may be opened there.
    expect(erasing(before, after => bondOf(after, 3, { stereo: "either" }), { opened: [id] }, 6, 4)).toBeUndefined();
    expect(erasing(before, after => bondOf(after, 3, { stereo: "either" }), {}, 6, 4)).toContain(`the bond ${id} changed`);
    // (E)-pent-2-ene: taking C5 leaves the double bond's own ends as they were, taking C1 does not.
    const pentene = drawn([["C", 0, 15], ["C", 26, 0], ["C", 52, 15], ["C", 78, 0], ["C", 104, 15]], [[1, 2], [2, 3, 2], [3, 4], [4, 5]]);
    const double = pentene.bonds[1]!.id;
    expect(erasing(pentene, after => bondOf(after, 1, { stereo: "either" }), { opened: [double] }, 4, 3)).toContain("its stated side was opened where no end lost a neighbor");
    expect(erasing(pentene, after => bondOf(after, 0, { stereo: "either" }), { opened: [double] }, 0, 0)).toBeUndefined();
  });

  it("accepts ring styles pruned, and refuses one changed, one added, the rest of the style changed, or a pruning without an erase", () => {
    const styled = (molecule: MoleculeObject, ringStyles?: Record<string, unknown>, more: Record<string, unknown> = {}): MoleculeObject =>
      ({ ...molecule, style: { ...molecule.style, ...more, ...(ringStyles ? { ringStyles } : {}) } });
    const before = styled(molecule(), { one: { fillColor: "#1f5fbf" }, two: { fillColor: "#d02626" } });
    const plainStyle = molecule().style;
    expect(erasing(before, after => ({ ...after, style: { ...plainStyle, ringStyles: { two: { fillColor: "#d02626" } } } }))).toBeUndefined();
    expect(erasing(before, after => ({ ...after, style: plainStyle }))).toBeUndefined();
    expect(erasing(before, after => ({ ...after, style: { ...plainStyle, ringStyles: { two: { fillColor: "#000000" } } } }))).toContain("style changed");
    expect(erasing(before, after => ({ ...after, style: { ...plainStyle, ringStyles: { two: { fillColor: "#d02626" }, three: {} } } }))).toContain("style changed");
    expect(erasing(before, after => ({ ...after, style: { ...plainStyle, ringStyles: { two: { fillColor: "#d02626" } }, bondColors: { x: "#000" } } }))).toContain("style changed");
    const after = { ...before, style: { ...plainStyle, ringStyles: { two: { fillColor: "#d02626" } } } };
    expect(declaredChange(before, after, { addedCarbons: [], addedBonds: [] })).toContain("style changed");
  });

  it("accepts the stated hydrogen count cleared on an atom that lost a bond, and on no other", () => {
    const before = { ...molecule(), atoms: molecule().atoms.map((atom, i) => i === 1 || i === 0 ? { ...atom, hydrogenCount: i === 1 ? 2 : 3 } : atom) };
    const clear = (index: number) => (after: MoleculeObject) => ({ ...after, atoms: after.atoms.map((atom, i) => i === index ? { ...atom, hydrogenCount: undefined } : atom) });
    expect(erasing(before, clear(1))).toBeUndefined();
    expect(erasing(before, clear(0))).toContain(`C ${before.atoms[0]!.id} changed`);
  });
});
