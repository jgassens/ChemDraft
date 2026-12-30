/**
 * What a drawing's atoms and bonds say of equal groups, without RDKit: each atom's class (atoms of equal groups share
 * one) and, from them, which double bonds certainly carry a side. The order edit's gate and preview, its declared change
 * and the mirror check all ask the same.
 */
import type { MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import { drawnHydrogenCounts } from "../../atomPull/engineInput";
import { withoutZincDativeBonds } from "../zinc";
import { atomClasses, editGraph, ringThrough, type EditGraph } from "./geometry";
import { doubleBondRuns } from "./ledger";
import { STRAIGHT_RING } from "./setBondOrderShape";

export interface Classed { graph: EditGraph; classes: number[] }

const MARKS = ["wedge", "hashed"];

/**
 * A molecule's graph with every hydrogen as an atom, drawn or not, and each atom's class: equal groups are in one class.
 * With `stereo`, an atom that holds a stated center (the narrow end of a wedge or hashed bond, on an atom with no two equal
 * groups) or a stated double bond is told from every other: such groups may differ in their stereo whatever their atoms are.
 * The dative bonds to zinc are left out, as RDKit reads the drawing (`drawingStereo.ts`).
 */
export function classedGraph(molecule: MoleculeObject, stereo = false): Classed {
  const own = ({ element, formalCharge, isotope, markRadicals }: Partial<MoleculeObject["atoms"][number]>) =>
    JSON.stringify([element, formalCharge ?? 0, isotope, markRadicals]);
  const parents = drawnHydrogenCounts(molecule).flatMap((count, i) => Array<number>(count ?? 0).fill(i));
  const index = new Map(molecule.atoms.map((atom, i) => [atom.id, i]));
  const graph = editGraph([...molecule.atoms.map(atom => atom.element), ...parents.map(() => "H")], [
    ...withoutZincDativeBonds(molecule).bonds.filter(bond => bond.order !== "hydrogen").map(bond => ({ a: index.get(bond.fromAtomId)!, b: index.get(bond.toAtomId)!, order: bond.order })),
    ...parents.map((a, h) => ({ a, b: molecule.atoms.length + h, order: "single" }))
  ]);
  const seeds = [...molecule.atoms.map(own), ...parents.map(() => own({ element: "H" }))];
  const classes = atomClasses(graph, seeds);
  if (!stereo) return { graph, classes };
  const differ = (i: number) => new Set(graph.neighbors[i]!.map(j => classes[j])).size === graph.neighbors[i]!.length;
  const stated = new Set<number>(molecule.bonds.filter(bond => MARKS.includes(bond.display?.bondStyle ?? "")).map(bond => index.get(bond.fromAtomId)!).filter(differ));
  for (const bond of molecule.bonds) {
    const [a, b] = [index.get(bond.fromAtomId)!, index.get(bond.toAtomId)!];
    if (bond.order === "double" && bondSided(molecule, { graph, classes }, a, b) && statesSide(molecule, bond)) stated.add(a).add(b);
  }
  return { graph, classes: stated.size ? atomClasses(graph, seeds.map((seed, i) => stated.has(i) ? `${seed}!${i}` : seed)) : classes };
}

/**
 * A double bond whose side the drawing may state: not crossed, and no wavy bond at either end, in either direction (RDKit
 * reads it as open), but for the marks in `goes`.
 */
export function statesSide(molecule: MoleculeObject, bond: MoleculeBond, goes: readonly string[] = []): boolean {
  return bond.stereo !== "either" && !molecule.bonds.some(each => each.id !== bond.id && !goes.includes(each.id) && each.display?.bondStyle === "wavy" &&
    [each.fromAtomId, each.toAtomId].some(id => id === bond.fromAtomId || id === bond.toAtomId));
}

/** Two different groups at `end`, seen from the double bond to `other`. */
export const twoGroups = ({ graph, classes }: Classed, end: number, other: number) => {
  const groups = graph.neighbors[end]!.filter(i => i !== other);
  return groups.length === 2 && classes[groups[0]!] !== classes[groups[1]!];
};

/** Whether the double bond `a`-`b` certainly can be cis or trans: each end has two different groups (a nitrogen's lone pair is its second one). */
export function bondSided(molecule: MoleculeObject, read: Classed, a: number, b: number): boolean {
  const ring = ringThrough(read.graph, a, b).length;
  if ((ring > 0 && ring < STRAIGHT_RING) || doubleBondRuns(read.graph).some(run => run.length > 2 && run.includes(a) && run.includes(b))) return false;
  return ([[a, b], [b, a]] as const).every(([end, other]) => {
    const { element, formalCharge } = molecule.atoms[end]!;
    return element === "C" ? twoGroups(read, end, other) : element === "N" && !formalCharge && read.graph.neighbors[end]!.length === 2;
  });
}

const HANDED_RUN = "a chain of double bonds whose two ends give it a side can't be edited in 3D";

/** The runs of two or more double bonds whose two ends give them a side. */
export function handedRuns(molecule: MoleculeObject): number[][] {
  // Two groups of the same atoms are different when either holds a stated center or double bond: nothing here reads which.
  const read = classedGraph(molecule, true);
  return doubleBondRuns(read.graph).filter(run => run.length > 2 && twoGroups(read, run[0]!, run[1]!) && twoGroups(read, run.at(-1)!, run.at(-2)!));
}

/**
 * Why a run of two or more double bonds stands in the way, or undefined: nothing here can read which side it has, in the
 * drawing or across a change. One that has a side, before or after, may not hold the changed `atoms` (a bond's two ends, or
 * one atom), nor get or lose it.
 */
export function handedRun(before: MoleculeObject, after: MoleculeObject, atoms: readonly number[]): string | undefined {
  const [was, now] = [handedRuns(before), handedRuns(after)];
  const same = JSON.stringify(was) === JSON.stringify(now);
  return same && !now.some(run => atoms.every(i => run.includes(i))) ? undefined : HANDED_RUN;
}

/**
 * How far the drawing alone lets an atom be a center: 2 with all its groups different, 1 where the only equal ones are
 * ways round its own ring (a ring's paired centers), else 0.
 */
function centerLevel({ graph, classes }: Classed, i: number): 0 | 1 | 2 {
  const near = graph.neighbors[i]!;
  if (near.length !== 4 && (near.length !== 3 || graph.elements[i] === "C")) return 0;
  const equal = near.filter(p => near.some(q => q !== p && classes[p] === classes[q]));
  return !equal.length ? 2 : equal.every(p => ringThrough(graph, i, p).length) ? 1 : 0;
}

/** The atoms that rings and the rings fused to them hold together with `i`. */
function ringSystem(graph: EditGraph, i: number): Set<number> {
  const system = new Set([i]);
  for (const a of system) for (const b of graph.neighbors[a]!) if (!system.has(b) && ringThrough(graph, a, b).length) system.add(b);
  return system;
}

/**
 * Whether the change can have made a center of `atomId`, as far as the two drawings tell without RDKit: its own groups
 * came to differ, or it is one of a ring's paired centers and another atom of its ring system came to have such groups.
 */
export function becameCenter(before: MoleculeObject, after: MoleculeObject, atomId: string): boolean {
  const [was, is] = [classedGraph(before), classedGraph(after)];
  // An atom of another element is another kind of center: an amine's nitrogen, with three different groups, was none.
  const rose = (i: number) => centerLevel(is, i) > (was.graph.elements[i] === is.graph.elements[i] ? centerLevel(was, i) : 0);
  const i = after.atoms.findIndex(atom => atom.id === atomId);
  return rose(i) || (centerLevel(is, i) === 1 && [...ringSystem(is.graph, i)].some(rose));
}

/**
 * Whether the double bond `bondId` has a side the drawing states, as far as it can be told without RDKit: it certainly can
 * be cis or trans (groups told apart by their stereo too), and is neither crossed nor open.
 */
export function hasStatedSide(molecule: MoleculeObject, bondId: string): boolean {
  const bond = molecule.bonds.find(each => each.id === bondId);
  if (bond?.order !== "double" || !statesSide(molecule, bond)) return false;
  const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => molecule.atoms.findIndex(atom => atom.id === id)) as [number, number];
  return bondSided(molecule, classedGraph(molecule, true), a, b);
}
