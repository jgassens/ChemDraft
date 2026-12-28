/**
 * Two equal groups at one end of a double bond (`CC(C)=CC`, a cyclohexylidene) have no E/Z, so the 3D model may hold
 * them the other way round from the drawing. A growth that makes the bond E/Z-able could then only be drawn opposite
 * to the model. Exchanging the two in the drawing (each atom takes the x and y of its counterpart, everything else of
 * it stays) leaves the picture as it was, line for line, and the drawing then shows the side the model has. The model
 * and its numbering never change. Pure: no RDKit or engine.
 */
import { bracketPairs, MODEL3D_KEY, resolveRepeatUnitAtomMembership, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { stable } from "./declaredChange";

/** Steps the search may take: a pair of groups with no match is given up past this. */
const SEARCH_STEPS = 20_000;
/** Where imported atoms and bonds came from, and the model: never a way to tell two apart. */
const PROVENANCE = new Set(["cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId", MODEL3D_KEY]);

/** An atom's every value but its id, place and provenance. */
const atomValue = ({ id: _id, cdxmlSourceId: _source, x: _x, y: _y, ...rest }: MoleculeObject["atoms"][number]) => stable(rest);
/** A bond's look, and whether it has a direction: anything drawn but its order (a wedge, an off-center line). */
const bondLook = ({ id: _id, cdxmlSourceId: _source, fromAtomId: _from, toAtomId: _to, ...look }: MoleculeObject["bonds"][number]) =>
  ({ key: stable(look), directed: stable(look) !== stable({ order: look.order }) });

/**
 * Whether another object of `document` refers to one of `atoms` or `bonds` of the molecule `id`: an anchor or reference
 * with the molecule's id (a mark, a curved arrow, a note), or a bracket pair whose members hold some of the atoms but
 * not all (or can't be told). A reaction scheme names the molecule only, and each atom keeps its id.
 */
export function referredIn(document: ChemDraftDocument, id: string): (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean {
  return (atoms, bonds) => document.pages.some(page => {
    const refers = (value: unknown): boolean => {
      if (!value || typeof value !== "object") return false;
      const { objectId, atomId, bondId } = value as Record<string, string>;
      return (objectId === id && (atoms.has(atomId!) || bonds.has(bondId!))) || Object.values(value).some(refers);
    };
    return page.objects.some(object => object.id !== id && object.type !== "bracket" && refers(object)) ||
      [...bracketPairs(page.objects).values()].some(pair => {
        const { members, unresolved, referencedObjectIds } = resolveRepeatUnitAtomMembership(pair, page.objects);
        const held = members.find(member => member.molecule.id === id)?.atomIds.filter(atom => atoms.has(atom)).length ?? 0;
        return (unresolved && referencedObjectIds.has(id)) || (held > 0 && held < atoms.size);
      });
  });
}

/**
 * The drawing with the two groups at the end of `bondId` that hold `atomId` exchanged, through a self-match of its
 * graph that keeps every atom outside them and every value of an atom (but its place) and of a bond (a styled bond in
 * the same direction). Undefined when there is none, when the match keeps the clicked atom in its place, or when the
 * user could tell the two apart: the molecule's own per-atom and per-bond records disagree under the match, something
 * else in it names one of their atoms or bonds, or `referred` (another object of the document) does.
 */
export function equalGroupsExchanged(molecule: MoleculeObject, bondId: string, atomId: string,
  referred: (atoms: ReadonlySet<string>, bonds: ReadonlySet<string>) => boolean = () => false): MoleculeObject | undefined {
  const ids = molecule.atoms.map(atom => atom.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const bond = molecule.bonds.find(each => each.id === bondId && each.order === "double");
  const p = index.get(atomId);
  if (!bond || p === undefined || index.size !== ids.length) return undefined;
  const near = ids.map(() => new Map<number, { id: string; key: string; from: number; directed: boolean }>());
  for (const each of molecule.bonds) {
    const [a, b] = [index.get(each.fromAtomId)!, index.get(each.toAtomId)!];
    const edge = { id: each.id, from: a, ...bondLook(each) };
    near[a]!.set(b, edge);
    near[b]!.set(a, edge);
  }
  const values = molecule.atoms.map(atomValue);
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
    // Each atom and bond of the two groups, by id, to its counterpart's id (an atom and a bond of one id: not told).
    const image = new Map(members.map(i => [ids[i]!, ids[map.get(i)!]!]));
    const bonds = molecule.bonds.filter(each => image.has(each.fromAtomId) || image.has(each.toAtomId));
    for (const { id, fromAtomId, toAtomId } of bonds) image.set(id, near[map.get(index.get(fromAtomId)!)!]!.get(map.get(index.get(toAtomId)!)!)!.id);
    if (image.size !== members.length + bonds.length || !recordsAgree(molecule, image) ||
      referred(new Set(members.map(i => ids[i]!)), new Set(bonds.map(each => each.id)))) return undefined;
    return { ...molecule, atoms: molecule.atoms.map((atom, i) => group.has(i) ? { ...atom, x: molecule.atoms[map.get(i)!]!.x, y: molecule.atoms[map.get(i)!]!.y } : atom) };
  }
  return undefined;
}

/**
 * The molecule's own records leave the two groups alike under `image` (an atom or bond id to its counterpart's): every
 * record keyed by such an id (a label or bond color, a file's record) holds the same for each and its counterpart, and
 * nothing else names one of them (a group, an abbreviation, a label's neighbor). Provenance never counts.
 */
function recordsAgree(molecule: MoleculeObject, image: ReadonlyMap<string, string>): boolean {
  const agree = (value: unknown): boolean => typeof value === "string" ? !image.has(value) : !value || typeof value !== "object" ||
    Object.entries(value).every(([key, each]) =>
      (Array.isArray(value) || !image.has(key) || stable(each) === stable((value as Record<string, unknown>)[image.get(key)!])) && agree(each));
  const unknown = Object.fromEntries(Object.entries(molecule.compatibility?.unknown ?? {}).filter(([key]) => !PROVENANCE.has(key)));
  return agree([molecule.style, molecule.superatoms, molecule.rGroups, molecule.transform, { ...molecule.compatibility, unknown }]) &&
    molecule.atoms.every(({ id: _id, cdxmlSourceId: _source, ...rest }) => agree(rest)) &&
    molecule.bonds.every(({ id: _id, cdxmlSourceId: _source, fromAtomId: _from, toAtomId: _to, ...rest }) => agree(rest));
}

/**
 * Why `after` differs from `before` by more than which atom stands where, or undefined: the same atoms and bonds by id
 * and value apart from an atom's x and y, the same everything else, and the same picture (the same places with the
 * same atom values, and the same lines between places with the same look, a styled one in the same direction).
 */
export function onlyExchanged(before: MoleculeObject, after: MoleculeObject): string | undefined {
  const placeless = (molecule: MoleculeObject) => stable({ ...molecule, atoms: molecule.atoms.map(atom => ({ ...atom, x: 0, y: 0 })) });
  if (placeless(before) !== placeless(after)) return "more than the atoms' places changed";
  const picture = (molecule: MoleculeObject) => {
    const place = new Map(molecule.atoms.map(atom => [atom.id, `${atom.x} ${atom.y}`]));
    return stable([molecule.atoms.map(atom => `${place.get(atom.id)} ${atomValue(atom)}`).sort(), molecule.bonds.map(bond => {
      const { key, directed } = bondLook(bond), ends = [place.get(bond.fromAtomId), place.get(bond.toAtomId)];
      return `${(directed ? ends : ends.sort()).join("|")} ${key}`;
    }).sort()]);
  };
  return picture(before) === picture(after) ? undefined : "the picture changed";
}
