// Which end of an in-chain group ("CONH", one bond at each end) meets which bond, as a CDXML or CDX file says it:
// `MoleculeAtom.labelEnds`, by which the drawing turns the label when the chain is flipped. The file names the bonds;
// which letters belong to which end is read by spelling the group's own atoms with the label, never guessed from it.
import type { MoleculeAtom, MoleculeBond } from "@chemdraft/chem-core";
import { chemicalBonds, elementSymbolForAtomicNumber } from "@chemdraft/chem-core";
import { atomDerivedHydrogenCount, nativeLabelSplit, nativeLabelUnits, splitAtomLabelCharge } from "@chemdraft/layout-engine";
import { abbreviationForBondedElementLabel, abbreviationForLabel, type AbbreviationDefinition } from "@chemdraft/template-library";
import { cdxmlAtomChemistry, cdxmlBondKey } from "./abbreviations";
import type { CdxElement } from "./cdxBinary";
import { cdxmlNodeLabelRead, isCdxmlConnectionPoint } from "./cdxmlNodeReading";

/** An atom of a group's own fragment, with its hydrogens and the atoms it is bonded to there. */
interface InnerAtom {
  element: string;
  /** The label of a node drawn as a named group ("Me"), which is spelled as it is written. */
  label?: string;
  hydrogens: number;
  neighbors: InnerAtom[];
}

const elementText = (node: CdxElement): string => node.text + node.kids.map(elementText).join("");
const idList = (value: string | undefined) => value?.trim().split(/\s+/).filter(Boolean) ?? [];

/**
 * Records `labelEnds` on every kept group of `records` that has exactly two bonds, whose file says which meets which end
 * and whose label spells its atoms from one end to the other. `openedBonds` holds the bond behind each source bond id.
 */
export function recordLabelEnds(
  atoms: readonly MoleculeAtom[],
  bonds: readonly MoleculeBond[],
  records: readonly { atomIds: readonly string[]; expanded: boolean; source: CdxElement }[],
  openedBonds: ReadonlyMap<string, string>
): void {
  const groups = records.filter(({ expanded, source }) => !expanded && idList(source.attrs.BondOrdering).length === 2);
  if (groups.length === 0) return;
  const atomById = new Map(atoms.map((atom) => [atom.id, atom]));
  const bondsByAtom = new Map<string, MoleculeBond[]>();
  for (const bond of chemicalBonds(bonds)) for (const id of [bond.fromAtomId, bond.toAtomId]) {
    const at = bondsByAtom.get(id);
    if (at) at.push(bond);
    else bondsByAtom.set(id, [bond]);
  }
  for (const { atomIds, source } of groups) {
    const atom = atomById.get(atomIds[0] ?? "");
    if (!atom?.labelLiteral) continue;
    const own = bondsByAtom.get(atom.id) ?? [];
    // The outer bonds in the order of the group's ends. A "0" is an end without a bond, whatever bond has that id.
    const [first, second] = idList(source.attrs.BondOrdering).map((id) => id === "0" ? undefined : own.find((bond) => cdxmlBondKey(bond) === openedBonds.get(id)));
    if (own.length !== 2 || !first || !second || first === second) continue;
    const group = innerGroup(source, [first, second]);
    const neighbors = [first, second].map((bond) => atomById.get(bond.fromAtomId === atom.id ? bond.toAtomId : bond.fromAtomId)!);
    const { body } = splitAtomLabelCharge(atom.element.trim());
    const read = group && labelEndsRead(body, group);
    if (!read) continue;
    let ordered = read.fromFirst ? neighbors : [...neighbors].reverse();
    if (read.either) {
      // Both ends read alike ("CH2CH2"): each takes the bond on its side of the picture as opened, which so stays as it is.
      const direction = ({ x, y }: MoleculeAtom) => (x - atom.x) / (Math.hypot(x - atom.x, y - atom.y) || 1);
      const across = direction(ordered[0]!) - direction(ordered[1]!);
      if (read.turned ? across < 0 : across > 0) ordered = [...ordered].reverse();
    }
    atom.labelEnds = read.parts.map((text, index) => ({ text, atomId: ordered[index]!.id }));
  }
}

/**
 * The group's atom at each of its two connection points, in the order of `BondOrdering`: the k-th bond it names meets the
 * k-th connection point as the file lists them, which is how a CDXML save pairs them. Undefined where a `ConnectionOrder`
 * or the points' own `ExternalConnectionNum` gives another order (nobody knows which is meant), for a group whose
 * ends are not two different atoms of its own, and for one with an atom that no bond joins to them, which the label
 * would leave out.
 */
function innerGroup(source: CdxElement, outer: readonly [MoleculeBond, MoleculeBond]): readonly [InnerAtom, InnerAtom] | undefined {
  const fragments = source.kids.filter((child) => child.name === "fragment");
  if (fragments.length !== 1) return undefined;
  const { attrs, kids } = fragments[0]!;
  const nodes = kids.filter((child) => child.name === "n"), lines = kids.filter((child) => child.name === "b");
  const ids = nodes.map((node) => node.attrs.id);
  if (ids.includes(undefined as never) || new Set(ids).size !== ids.length) return undefined;
  const points = nodes.filter((node) => isCdxmlConnectionPoint(node.attrs));
  if (points.length !== 2) return undefined;
  const order = idList(attrs.ConnectionOrder);
  if (attrs.ConnectionOrder !== undefined && (order.length !== 2 || order.some((id, index) => id !== points[index]!.attrs.id))) return undefined;
  const numbers = points.map((point) => point.attrs.ExternalConnectionNum);
  if (numbers.every((number) => number !== undefined) ? !(Number(numbers[0]) < Number(numbers[1]))
    : numbers.some((number, index) => number !== undefined && Number(number) !== index + 1)) return undefined;

  // The fragment as a molecule, each connection point standing for the atom its outer bond reaches.
  const atoms: MoleculeAtom[] = [];
  const labels: (string | undefined)[] = [];
  for (const node of nodes) {
    const point = points.includes(node);
    const text = node.kids.find((child) => child.name === "t");
    const hasFragment = node.kids.some((child) => child.name === "fragment");
    const label = point ? undefined : cdxmlNodeLabelRead(node.attrs, { text: text && elementText(text), hasFragment });
    const chemistry = point ? { element: "C", formalCharge: 0 } : cdxmlAtomChemistry(node.attrs, label);
    // A mass number is never in a label that is read here, and a group with no name of its own spells nothing.
    if (chemistry.isotope !== undefined || (hasFragment && label === undefined)) return undefined;
    atoms.push({ ...chemistry, id: node.attrs.id!, x: 0, y: 0 });
    labels.push(label);
  }
  const bonds: MoleculeBond[] = [];
  for (const [index, line] of lines.entries()) {
    const ends = [line.attrs.B, line.attrs.E];
    if (ends.some((end) => !ids.includes(end)) || ends[0] === ends[1]) return undefined;
    const point = points.findIndex((candidate) => ends.includes(candidate.attrs.id));
    const inner = ({ "1": "single", "2": "double", "3": "triple", "1.5": "aromatic" } as const)[line.attrs.Order ?? "1"];
    const bondOrder = point >= 0 ? outer[point]!.order : inner;
    if (!bondOrder) return undefined;
    bonds.push({ id: String(index), fromAtomId: ends[0]!, toAtomId: ends[1]!, order: bondOrder });
  }

  const joined = new Set([ids[0]]);
  for (const id of joined) for (const { fromAtomId, toAtomId } of bonds) {
    if (id === fromAtomId || id === toAtomId) joined.add(fromAtomId).add(toAtomId);
  }
  if (joined.size !== ids.length) return undefined;

  const inner = new Map(atoms.map((atom, index) => {
    const stated = nodes[index]!.attrs.NumHydrogens;
    const hydrogens = stated !== undefined && /^\d+$/.test(stated.trim()) ? Number(stated) : atomDerivedHydrogenCount(atom, bonds, atoms) ?? 0;
    return [atom.id, { element: atom.element, ...(labels[index] === undefined ? {} : { label: labels[index] }), hydrogens, neighbors: [] } as InnerAtom];
  }));
  const pointIds = new Set(points.map((point) => point.attrs.id));
  const attached = points.map((): InnerAtom[] => []);
  for (const { fromAtomId, toAtomId } of bonds) {
    const [from, to] = [inner.get(fromAtomId)!, inner.get(toAtomId)!];
    const point = points.findIndex((candidate) => [fromAtomId, toAtomId].includes(candidate.attrs.id!));
    if (point >= 0) {
      if (pointIds.has(fromAtomId) && pointIds.has(toAtomId)) return undefined;
      attached[point]!.push(pointIds.has(fromAtomId) ? to : from);
      continue;
    }
    // A hydrogen drawn as an atom of its own is one of its atom's hydrogens.
    if (to.element === elementSymbolForAtomicNumber(1)) from.hydrogens += 1;
    else if (from.element === elementSymbolForAtomicNumber(1)) to.hydrogens += 1;
    else {
      from.neighbors.push(to);
      to.neighbors.push(from);
    }
  }
  const [[first, ...firstRest], [second, ...secondRest]] = attached as [InnerAtom[], InnerAtom[]];
  return first && second && first !== second && firstRest.length + secondRest.length === 0 ? [first, second] : undefined;
}

/**
 * How `label` spells the group from one end to the other: its two parts, the first written forward from one end's atom and
 * the second from the other's; whether the first part is the first end's; whether the label is written backward ("HNOC");
 * and whether it reads the same from `either` end. The label is tried forward before backward. Undefined where it spells
 * the group neither way.
 */
function labelEndsRead(label: string, [first, second]: readonly [InnerAtom, InnerAtom]):
  { parts: [string, string]; fromFirst: boolean; turned: boolean; either: boolean } | undefined {
  const units = nativeLabelUnits(label);
  const path = units && pathBetween(first, second);
  if (!path) return undefined;
  for (const turned of [false, true]) {
    const spelled = turned ? [...units].reverse() : units;
    const [forward, backward] = [path, [...path].reverse()].map((atoms) => lastPartStart(spelled, atoms));
    const start = forward ?? backward;
    const parts = start === undefined ? undefined : nativeLabelSplit(label, start, turned);
    if (parts) return { parts, fromFirst: forward !== undefined, turned, either: forward !== undefined && backward !== undefined };
  }
  return undefined;
}

/** The atoms from one end of the group to the other. Undefined where there is more than one way (a ring) or none. */
function pathBetween(first: InnerAtom, second: InnerAtom): InnerAtom[] | undefined {
  const from = new Map<InnerAtom, InnerAtom | undefined>([[first, undefined]]);
  const queue = [first];
  for (const atom of queue) for (const next of atom.neighbors) if (!from.has(next)) {
    from.set(next, atom);
    queue.push(next);
  }
  if (!from.has(second)) return undefined;
  const path: InnerAtom[] = [];
  for (let atom: InnerAtom | undefined = second; atom; atom = from.get(atom)) path.unshift(atom);
  // A named group in the way has no atoms to meet the bonds with, and each branch may hang on one atom only.
  if (path.some((atom) => atom.label !== undefined)) return undefined;
  const reached = new Set(path);
  for (const [index, atom] of path.entries()) {
    for (const branch of atom.neighbors) {
      if (branch === path[index - 1] || branch === path[index + 1]) continue;
      if (reached.has(branch)) return undefined;
      reached.add(branch);
      const pending = [branch];
      for (const member of pending) for (const next of member.neighbors) {
        if (member === branch && next === atom) continue;
        if (path.includes(next)) return undefined;
        if (!reached.has(next)) {
          reached.add(next);
          pending.push(next);
        }
      }
    }
  }
  return path;
}

/** The most steps one label is tried for, so that no file can make the search long. */
const maxSpellingSteps = 5000;

/**
 * Where in `units` the last atom of `path` begins, when the units spell the path's atoms one after another, each as its
 * element, its hydrogens and its branches, in any order after the element, and nothing is left over.
 */
function lastPartStart(units: readonly string[], path: readonly InnerAtom[]): number | undefined {
  let steps = 0;
  /** What follows an atom's element: `hydrogens` H and each of `branches`, bonded to `atom`; then `next` with where they end. */
  const owned = (at: number, hydrogens: number, branches: readonly InnerAtom[], atom: InnerAtom, next: (at: number) => boolean): boolean => {
    if (++steps > maxSpellingSteps) return false;
    if (hydrogens === 0 && branches.length === 0) return next(at);
    if (hydrogens > 0 && units[at] === "H" && owned(at + 1, hydrogens - 1, branches, atom, next)) return true;
    return branches.some((branch, index) => {
      const rest = [...branches.slice(0, index), ...branches.slice(index + 1)];
      return spelledBranch(at, branch, atom, (end) => owned(end, hydrogens, rest, atom, next));
    });
  };
  /** A branch: a named group's own label, a name of the table that stands for it, or its element with what that owns. */
  const spelledBranch = (at: number, branch: InnerAtom, parent: InnerAtom, next: (at: number) => boolean): boolean => {
    const unit = units[at];
    if (unit === undefined) return false;
    if (branch.label !== undefined) {
      const written = branch.neighbors.length === 1 ? nativeLabelUnits(branch.label) : undefined;
      return !!written && written.every((part, index) => units[at + index] === part) && next(at + written.length);
    }
    const definition = abbreviationForLabel(unit) ?? abbreviationForBondedElementLabel(unit);
    if (definition && standsFor(definition, branch, parent) && next(at + 1)) return true;
    return unit === branch.element && owned(at + 1, branch.hydrogens, branch.neighbors.filter((atom) => atom !== parent), branch, next);
  };
  let last: number | undefined;
  const from = (at: number, index: number): boolean => {
    if (index === path.length) return at === units.length;
    const atom = path[index]!;
    if (index === path.length - 1) last = at;
    return units[at] === atom.element &&
      owned(at + 1, atom.hydrogens, atom.neighbors.filter((other) => other !== path[index - 1] && other !== path[index + 1]), atom, (end) => from(end, index + 1));
  };
  return from(0, 0) ? last : undefined;
}

/** Whether a table group is the branch at `root`, off `parent`: the same atoms with the same hydrogens, joined the same way. */
function standsFor(definition: AbbreviationDefinition, root: InnerAtom, parent: InnerAtom): boolean {
  const joined = definition.atoms.map((_, atom) => definition.bonds.flatMap(([from, to]) => from === atom ? [to] : to === atom ? [from] : []));
  const members = new Set([root]);
  for (const member of members) {
    if (members.size > definition.atoms.length) return false;
    for (const next of member.neighbors) if (next !== parent) members.add(next);
  }
  if (members.size !== definition.atoms.length || definition.attachmentCount !== 1) return false;
  const placed = new Map<number, InnerAtom>();
  let steps = 0;
  const place = (index: number): boolean => {
    if (index === definition.atoms.length) return true;
    const { element, hydrogens } = definition.atoms[index]!;
    // The table lists each atom after one it is bonded to, so its place is beside that one.
    const beside = joined[index]!.find((other) => placed.has(other));
    if (index > 0 && beside === undefined) return false;
    for (const candidate of index === 0 ? [root] : placed.get(beside!)!.neighbors) {
      if (++steps > maxSpellingSteps) return false;
      if (candidate === parent || [...placed.values()].includes(candidate) || candidate.element !== element || candidate.hydrogens !== hydrogens ||
        candidate.label !== undefined || candidate.neighbors.length !== joined[index]!.length + (index === 0 ? 1 : 0) ||
        joined[index]!.some((other) => placed.has(other) && !placed.get(other)!.neighbors.includes(candidate))) continue;
      placed.set(index, candidate);
      if (place(index + 1)) return true;
      placed.delete(index);
    }
    return false;
  };
  return place(0);
}
