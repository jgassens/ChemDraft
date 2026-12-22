import type { MoleculeBond, MoleculeObject } from "./schemas";

/**
 * A dashed single bond depicts a dative/coordination interaction (zero covalent valence on either
 * atom). V3000 spells it as bond type 9, the CTfile coordination type, so the file round-trips;
 * V2000 has no coordination type, so there it degrades to a plain single bond and the writer warns.
 * Requiring single order prevents display styling on a multiple bond from deleting its bond order.
 */
export function isDativeBond(bond: MoleculeBond): boolean {
  return bond.order === "single" && bond.display?.bondStyle === "dashed";
}

/**
 * A rewrite of a molecule's bonds (a plugin write) that resubmits a dative arrow as a dative bond
 * without `dativeArrow` (a plugin that does not know the field) keeps the arrow: the same bond (by
 * id and its two atoms, or else by the same two atoms) still dative. An arrow points from its bond's
 * first atom to its second, so a rewrite that turns the ends round sets the direction itself.
 * Returns `after` itself when nothing is kept.
 */
export function keepDativeArrows<T extends MoleculeBond>(before: readonly MoleculeBond[], after: readonly T[]): readonly T[] {
  const arrows = before.filter(bond => isDativeBond(bond) && bond.display?.dativeArrow === true);
  if (!arrows.length) return after;
  const joins = (bond: MoleculeBond, other: MoleculeBond) =>
    (bond.fromAtomId === other.fromAtomId && bond.toAtomId === other.toAtomId) ||
    (bond.fromAtomId === other.toAtomId && bond.toAtomId === other.fromAtomId);
  const kept = new Set<T>();
  for (const old of arrows) {
    const same = after.find(bond => bond.id === old.id && joins(bond, old)) ?? after.find(bond => joins(bond, old));
    if (same && isDativeBond(same) && same.display?.dativeArrow !== true) kept.add(same);
  }
  if (!kept.size) return after;
  return after.map(bond => kept.has(bond) ? { ...bond, display: { ...bond.display, dativeArrow: true } } : bond);
}

/**
 * A hydrogen bond (order "hydrogen") is drawn and kept, but is no chemical bond at all: every
 * chemical answer is the answer for the same atoms with the bond erased.
 */
export function isHydrogenBond(bond: Pick<MoleculeBond, "order">): boolean {
  return bond.order === "hydrogen";
}

/** A bond chemistry reads: any order but "hydrogen". */
export type ChemicalBond<T extends Pick<MoleculeBond, "order"> = MoleculeBond> = T & { order: Exclude<T["order"], "hydrogen"> };

/**
 * The bonds chemistry reads: all but hydrogen bonds. The same array comes back when there is no
 * hydrogen bond, so a caller can test identity and pays one scan, no allocation.
 */
export function chemicalBonds<T extends Pick<MoleculeBond, "order">>(bonds: T[]): ChemicalBond<T>[];
export function chemicalBonds<T extends Pick<MoleculeBond, "order">>(bonds: readonly T[]): readonly ChemicalBond<T>[];
export function chemicalBonds<T extends Pick<MoleculeBond, "order">>(bonds: readonly T[]): readonly T[] {
  for (let index = 0; index < bonds.length; index += 1) {
    if (bonds[index]!.order === "hydrogen") return bonds.filter(bond => bond.order !== "hydrogen");
  }
  return bonds;
}

/** The molecule chemistry reads: the same object when it holds no hydrogen bond, else a copy without them. */
export function chemicalMolecule<T extends Pick<MoleculeObject, "bonds">>(molecule: T): T {
  const bonds = chemicalBonds(molecule.bonds);
  return bonds === molecule.bonds ? molecule : { ...molecule, bonds };
}

/**
 * Bonds (by index) whose removal disconnects the graph of included bonds — the bonds in no ring.
 * Tarjan's low-link walk, iterative so a long chain cannot overflow the stack.
 */
export function bridgeBondIndices(
  bonds: readonly MoleculeBond[],
  otherEnd: (index: number, atomId: string) => string,
  include: (bond: MoleculeBond) => boolean
): Set<number> {
  const adjacency = new Map<string, number[]>();
  bonds.forEach((bond, index) => {
    if (bond.fromAtomId === bond.toAtomId || !include(bond)) return;
    for (const atomId of [bond.fromAtomId, bond.toAtomId]) {
      adjacency.set(atomId, [...(adjacency.get(atomId) ?? []), index]);
    }
  });
  const discovered = new Map<string, number>();
  const low = new Map<string, number>();
  const bridges = new Set<number>();
  let clock = 0;
  for (const start of adjacency.keys()) {
    if (discovered.has(start)) continue;
    discovered.set(start, clock);
    low.set(start, clock);
    clock += 1;
    const stack: { atomId: string; viaBond: number; next: number }[] = [{ atomId: start, viaBond: -1, next: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const incident = adjacency.get(frame.atomId)!;
      if (frame.next < incident.length) {
        const index = incident[frame.next]!;
        frame.next += 1;
        if (index === frame.viaBond) continue;
        const next = otherEnd(index, frame.atomId);
        const seen = discovered.get(next);
        if (seen !== undefined) {
          low.set(frame.atomId, Math.min(low.get(frame.atomId)!, seen));
          continue;
        }
        discovered.set(next, clock);
        low.set(next, clock);
        clock += 1;
        stack.push({ atomId: next, viaBond: index, next: 0 });
        continue;
      }
      stack.pop();
      const parent = stack[stack.length - 1];
      if (!parent) continue;
      low.set(parent.atomId, Math.min(low.get(parent.atomId)!, low.get(frame.atomId)!));
      if (low.get(frame.atomId)! > discovered.get(parent.atomId)!) bridges.add(frame.viaBond);
    }
  }
  return bridges;
}
