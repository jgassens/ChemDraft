/**
 * Two equal groups at one end of a double bond (`CC(C)=CC`, a cyclohexylidene) have no E/Z, so the 3D model may hold
 * them the other way round from the drawing. A growth that makes the bond E/Z-able could then only be drawn opposite
 * to the model. Which of the two is which is only numbering: exchanging them in the model's numbering (each atom takes
 * its counterpart's place, its hydrogens those of the counterpart's) moves nothing on the screen, and the drawing's
 * other, equal atom grows, on the side the model shows. Pure: no RDKit, engine or page here.
 */
import { MODEL3D_KEY, type MoleculeObject } from "@chemdraft/chem-core";
import type { EditShape } from "./editEngine";
import { at, type EditGraph } from "./geometry";

/** `atoms[i]`: the drawn atom whose place atom `i` takes; `hydrogens[h]`: the same for the added hydrogens. */
export interface Exchange { atoms: readonly number[]; hydrogens: readonly number[] }

/** Steps the search may take: a pair of groups with no match is given up past this. */
const SEARCH_STEPS = 20_000;

/** A value as text with its keys in order, so that two atoms written in another key order still compare. */
function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join()}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined).map(key => `${JSON.stringify(key)}:${canon((value as Record<string, unknown>)[key])}`).join()}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The self-match of the drawing's graph that exchanges the two groups at the end of `bondId` whose groups hold
 * `atomId`, and keeps every other atom: elements, charges, isotopes, labels, maps, colors and looks (every value of
 * an atom but its id and place, every value of a bond but its id and ends, a styled bond in the same direction) and
 * hydrogen counts. Undefined when there is none, or when the user could tell the two apart: something refers to one
 * of their atoms (`marked`, or the molecule's own groups and labels).
 */
export function equalGroupsExchange(molecule: MoleculeObject, hydrogenParents: readonly number[], bondId: string, atomId: string,
  marked: (atomId: string) => boolean = () => false): Exchange | undefined {
  const ids = molecule.atoms.map(atom => atom.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const bond = molecule.bonds.find(each => each.id === bondId && each.order === "double");
  const p = index.get(atomId);
  if (!bond || p === undefined) return undefined;
  // A bond's look, and whether it has a direction: anything drawn but its order (a wedge, an off-center line).
  const near = ids.map(() => new Map<number, { key: string; from: number; directed: boolean }>());
  for (const { id: _id, cdxmlSourceId: _source, fromAtomId, toAtomId, ...look } of molecule.bonds) {
    const [a, b] = [index.get(fromAtomId)!, index.get(toAtomId)!];
    const key = canon(look);
    const edge = { key, from: a, directed: key !== canon({ order: look.order }) };
    near[a]!.set(b, edge);
    near[b]!.set(a, edge);
  }
  const own = ids.map((_, i) => hydrogenParents.flatMap((parent, h) => parent === i ? [h] : []));
  const quoted = ids.map(id => `"${id}"`);
  const mentions = (text: string) => quoted.some(id => text.includes(id));
  // An atom's every value but its id, place and import provenance, and its hydrogens.
  const atomKey = molecule.atoms.map(({ id: _id, cdxmlSourceId: _source, x: _x, y: _y, z: _z, ...rest }, i) => `${canon(rest)}|${own[i]!.length}`);
  // What a mark, bracket or group names an atom by.
  const names = molecule.atoms.map(atom => [atom.id, ...atom.cdxmlSourceId ? [atom.cdxmlSourceId] : []]);
  const unknown = { ...molecule.compatibility?.unknown };
  delete unknown[MODEL3D_KEY];
  // The molecule's groups, brackets and labels name atoms: such an atom can be told apart.
  const outside = canon({ ...molecule, atoms: [], bonds: [], compatibility: { ...molecule.compatibility, unknown } });
  for (const [end, other] of [[bond.fromAtomId, bond.toAtomId], [bond.toAtomId, bond.fromAtomId]].map(pair => pair.map(id => index.get(id)!))) {
    const roots = [...near[end!]!.keys()].filter(i => i !== other);
    if (roots.length !== 2) continue;
    // The two groups: all that is reached from the two roots without passing the end.
    const group = new Set(roots);
    for (const i of group) for (const j of near[i]!.keys()) if (j !== end) group.add(j);
    if (!group.has(p) || group.has(other!)) continue;
    const members = [...group];
    if (members.some(i => mentions(atomKey[i]!) || names[i]!.some(name => marked(name) || outside.includes(`"${name}"`)))) return undefined;
    const map = new Map<number, number>(ids.map((_, i) => [i, i]).filter(([i]) => !group.has(i!)) as [number, number][]);
    const used = new Set(map.values());
    // Outward from the roots: each atom after one of its neighbors.
    const order = [...roots];
    for (const i of order) for (const j of near[i]!.keys()) if (group.has(j) && !order.includes(j)) order.push(j);
    let steps = 0;
    const fits = (i: number, j: number) => atomKey[i] === atomKey[j] && [...near[i]!].every(([k, edge]) => {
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
    const atoms = ids.map((_, i) => map.get(i)!);
    const hydrogens = hydrogenParents.map((parent, h) => own[atoms[parent]!]![own[parent]!.indexOf(h)]!);
    return { atoms, hydrogens };
  }
  return undefined;
}

/** The model in the exchanged numbering: every place as it was, each held by the atom `exchange` names. */
export function exchanged(shape: EditShape, exchange: Exchange): EditShape {
  return {
    drawn: Float64Array.from(exchange.atoms.flatMap(i => at(shape.drawn, i))),
    hydrogens: Float64Array.from(exchange.hydrogens.flatMap(h => at(shape.hydrogens, h))), hydrogenParents: shape.hydrogenParents
  };
}

/**
 * The exchange is a self-match of every engine atom, hydrogens included, elements and bond orders kept: read place
 * by place, the exchanged model's sides are then the model's own. (The ledger names a side by atom numbers and its
 * lowest-numbered neighbors, so it can't be compared through the map directly; this is what that comparison proves.)
 */
export function keepsEveryPlace(graph: EditGraph, exchange: Exchange): boolean {
  const n = exchange.atoms.length;
  const image = (i: number) => i < n ? exchange.atoms[i]! : n + exchange.hydrogens[i - n]!;
  const bonds = new Map(graph.bonds.map(({ a, b, order }) => [`${Math.min(a, b)} ${Math.max(a, b)}`, order]));
  return new Set(graph.elements.map((_, i) => image(i))).size === graph.elements.length &&
    graph.elements.every((element, i) => graph.elements[image(i)] === element) &&
    graph.bonds.every(({ a, b, order }) => bonds.get(`${Math.min(image(a), image(b))} ${Math.max(image(a), image(b))}`) === order);
}
