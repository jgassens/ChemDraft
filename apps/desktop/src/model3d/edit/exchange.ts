/**
 * Two equal groups at one end of a double bond (`CC(C)=CC`, a cyclohexylidene) have no E/Z, so the 3D model may hold
 * them the other way round from the drawing. A growth that makes the bond E/Z-able could then only be drawn opposite
 * to the model. Exchanged, each atom of one group takes the x and y of its counterpart and changes in nothing else:
 * it keeps its id, and so all that is kept under it (a color, a ring fill, a number, a file's record) goes with it to
 * the side the model shows it on. The chemistry drawn stays the same; the model and its numbering never change. Pure.
 */
import { bracketPairs, resolveRepeatUnitAtomMembership, type ChemDraftDocument, type DocumentPage, type MoleculeObject } from "@chemdraft/chem-core";
import { stable } from "./declaredChange";

/** Steps the search may take: a pair of groups with no match is given up past this. */
const SEARCH_STEPS = 20_000;

/**
 * Each atom by its own values but its id, provenance and place; each bond by its look, which has a direction when
 * anything but its order is drawn (a wedge, an off-center line).
 */
function partsOf(molecule: MoleculeObject) {
  return {
    atoms: molecule.atoms.map(({ id: _id, cdxmlSourceId: _source, x: _x, y: _y, ...rest }) => stable(rest)),
    bonds: molecule.bonds.map(({ id: _id, cdxmlSourceId: _source, fromAtomId: _from, toAtomId: _to, ...look }) =>
      ({ key: stable(look), directed: stable(look) !== stable({ order: look.order }) }))
  };
}

/** Whether a superatom or R-group of the molecule names one of these atoms or bonds. */
export function groupsName(molecule: MoleculeObject, atoms: ReadonlySet<string>, bonds: ReadonlySet<string>): boolean {
  const names = (group: { atomIds?: string[]; attachmentPoints: { atomId?: string; bondId?: string }[] }) =>
    (group.atomIds ?? []).some(id => atoms.has(id)) || group.attachmentPoints.some(point => atoms.has(point.atomId!) || bonds.has(point.bondId!));
  return [...molecule.superatoms, ...molecule.rGroups].some(names);
}

/**
 * Whether a bracket pair on `page` holds some of the `atoms` of the molecule `id` but not all of them (or can't be told),
 * and with `moved` (atoms that go somewhere else, not into each other's places) also when it holds all of them: they could
 * leave it.
 */
export function bracketsHold(page: DocumentPage, id: string, atoms: ReadonlySet<string>, moved = false): boolean {
  return [...bracketPairs(page.objects).values()].some(pair => {
    const { members, unresolved, referencedObjectIds } = resolveRepeatUnitAtomMembership(pair, page.objects);
    const held = members.find(member => member.molecule.id === id)?.atomIds.filter(atom => atoms.has(atom)).length ?? 0;
    return (unresolved && referencedObjectIds.has(id)) || (held > 0 && (moved || held < atoms.size));
  });
}

/**
 * Whether another object of `document` refers to one of `atoms` or `bonds` of the molecule `id`: an anchor or reference
 * with the molecule's id (a mark, a curved arrow, a note, a bond brought in front at a crossing), or a bracket pair
 * (`bracketsHold`). A reaction scheme names the molecule only, and each atom keeps its id.
 */
export function referredIn(document: ChemDraftDocument, id: string): (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>, moved?: boolean) => boolean {
  return (atoms, bonds, moved = false) => document.pages.some(page => {
    const refers = (value: unknown): boolean => {
      if (!value || typeof value !== "object") return false;
      const { objectId, atomId, bondId } = value as Record<string, string>;
      return (objectId === id && (atoms.has(atomId!) || bonds.has(bondId!))) || Object.values(value).some(refers);
    };
    return refers(page.crossings) || page.objects.some(object => object.id !== id && object.type !== "bracket" && refers(object)) ||
      bracketsHold(page, id, atoms, moved);
  });
}

/**
 * The drawing with the two groups at the end of `bondId` that hold `atomId` exchanged, through a self-match of its
 * graph that keeps every atom outside them and every value of an atom (but its place) and of a bond (a styled bond in
 * the same direction). Undefined when there is none, when the match keeps the clicked atom in its place, or when
 * something with a place of its own names one of their atoms or bonds and would be left behind: a superatom or R-group
 * (its atoms or attachment points), or `referred` (another object of the document).
 */
export function equalGroupsExchanged(molecule: MoleculeObject, bondId: string, atomId: string,
  referred: (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean = () => false): MoleculeObject | undefined {
  const ids = molecule.atoms.map(atom => atom.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const bond = molecule.bonds.find(each => each.id === bondId && each.order === "double");
  const p = index.get(atomId);
  if (!bond || p === undefined || index.size !== ids.length) return undefined;
  const { atoms: values, bonds: looks } = partsOf(molecule);
  const near = ids.map(() => new Map<number, { key: string; from: number; directed: boolean }>());
  molecule.bonds.forEach((each, k) => {
    const [a, b] = [index.get(each.fromAtomId)!, index.get(each.toAtomId)!];
    const edge = { from: a, ...looks[k]! };
    near[a]!.set(b, edge);
    near[b]!.set(a, edge);
  });
  for (const [end, other] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]].map(pair => pair.map(id => index.get(id)!))) {
    const roots = [...near[end!]!.keys()].filter(i => i !== other);
    if (roots.length !== 2) continue;
    // The two groups: all that is reached from the two roots without passing the end.
    const group = new Set(roots);
    for (const i of group) for (const j of near[i]!.keys()) if (j !== end) group.add(j);
    if (!group.has(p) || group.has(other!)) continue;
    const members = [...group];
    const map = new Map<number, number>(ids.map((_, i) => [i, i]).filter(([i]) => !group.has(i!)) as [number, number][]);
    const used = new Set(map.values());
    // Outward from the roots: each atom after one of its neighbors.
    const order = [...roots];
    for (const i of order) for (const j of near[i]!.keys()) if (group.has(j) && !order.includes(j)) order.push(j);
    let steps = 0;
    const fits = (i: number, j: number) => values[i] === values[j] && [...near[i]!].every(([k, edge]) => {
      const image = map.get(k);
      const there = image === undefined ? undefined : near[j]!.get(image);
      return image === undefined || (there !== undefined && there.key === edge.key && (!edge.directed || (edge.from === i) === (there.from === j)));
    });
    const search = (k: number): boolean => {
      if (k === order.length) return true;
      if (++steps > SEARCH_STEPS) return false;
      const i = order[k]!;
      const candidates = k < 2 ? [roots[1 - k]!] : members.filter(j => !used.has(j) && [...near[i]!.keys()].some(n => map.has(n) && near[j]!.has(map.get(n)!)));
      for (const j of candidates) {
        if (used.has(j) || !fits(i, j)) continue;
        map.set(i, j);
        used.add(j);
        if (search(k + 1)) return true;
        map.delete(i);
        used.delete(j);
      }
      return false;
    };
    // A clicked atom the exchange keeps in its place would grow as before.
    if (!search(0) || map.get(p) === p) return undefined;
    const atoms = new Set(members.map(i => ids[i]!));
    const bonds = new Set(molecule.bonds.filter(each => atoms.has(each.fromAtomId) || atoms.has(each.toAtomId)).map(each => each.id));
    if (groupsName(molecule, atoms, bonds) || referred(atoms, bonds)) return undefined;
    return { ...molecule, atoms: molecule.atoms.map((atom, i) => group.has(i) ? { ...atom, x: molecule.atoms[map.get(i)!]!.x, y: molecule.atoms[map.get(i)!]!.y } : atom) };
  }
  return undefined;
}

/** Whether anything else of the document refers to these atoms or bonds (`referredIn`): two equal groups are not exchanged there. */
export type Referred = (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean;

/**
 * The drawing that serves an edit refused for `why`, the model's side at a double bond that can be E/Z only through the
 * edit: the bond it names, with two equal groups at the end that holds `atomId` exchanged. `doubles`: the double bonds that
 * could be E or Z before and that can after.
 */
export function exchangedFor(molecule: MoleculeObject, atomId: string, why: string, doubles: { could: ReadonlySet<string>; can: ReadonlySet<string> },
  referred?: Referred): MoleculeObject | undefined {
  const named = /the (\S+)=(\S+) double bond would change/.exec(why);
  const name = (id: string) => { const i = molecule.atoms.findIndex(atom => atom.id === id); return `${molecule.atoms[i]!.element}${i + 1}`; };
  const bond = named && molecule.bonds.find(each => each.order === "double" && doubles.can.has(each.id) && !doubles.could.has(each.id) &&
    [name(each.fromAtomId), name(each.toAtomId)].sort().join() === [named[1], named[2]].sort().join());
  return bond ? equalGroupsExchanged(molecule, bond.id, atomId, referred) : undefined;
}

/** The atoms an exchange moved: those of `after` that stand somewhere else than in `before`. */
export function exchangedAtoms(before: MoleculeObject, after: MoleculeObject): ReadonlySet<string> {
  const was = new Map(before.atoms.map(atom => [atom.id, atom]));
  return new Set(after.atoms.filter(atom => { const old = was.get(atom.id); return old && (old.x !== atom.x || old.y !== atom.y); }).map(atom => atom.id));
}

/**
 * Why `after` differs from `before` by more than which atom stands where, or undefined: the same molecule but for its
 * atoms' x and y, and the same skeleton at the same places (the same atom values at each place, and the same bonds
 * between places, a styled one in the same direction).
 */
export function onlyExchanged(before: MoleculeObject, after: MoleculeObject): string | undefined {
  const placeless = (molecule: MoleculeObject) => stable({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: 0, y: 0 })) });
  if (placeless(before) !== placeless(after)) return "more than the atoms' places changed";
  const skeleton = (molecule: MoleculeObject) => {
    const place = new Map(molecule.atoms.map(atom => [atom.id, `${atom.x} ${atom.y}`]));
    const parts = partsOf(molecule);
    return stable([molecule.atoms.map((atom, i) => `${place.get(atom.id)} ${parts.atoms[i]}`).sort(), molecule.bonds.map((bond, i) => {
      const { key, directed } = parts.bonds[i]!, ends = [place.get(bond.fromAtomId), place.get(bond.toAtomId)];
      return `${(directed ? ends : ends.sort()).join("|")} ${key}`;
    }).sort()]);
  };
  return skeleton(before) === skeleton(after) ? undefined : "the skeleton changed";
}
