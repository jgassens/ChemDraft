import { cdxElementFromOrderedTree, readCdx, type CdxElement } from "../cdxBinary";
import { parseCdxml } from "../cdxmlXml";

/** Where a written file puts the hidden atoms of its closed groups. Places only: nothing here reads an R/S or an E/Z. */
export type Vec = readonly [number, number];
type Bytes = { contents: string } | { bytes: Uint8Array };

export const treeOf = (contents: string): CdxElement => cdxElementFromOrderedTree(parseCdxml(contents));
export const rootOf = (saved: Bytes): CdxElement => "bytes" in saved ? readCdx(saved.bytes) : treeOf(saved.contents);
export const all = (node: CdxElement, name: string): CdxElement[] => [...(node.name === name ? [node] : []), ...node.kids.flatMap(kid => all(kid, name))];
export const isPoint = (node: CdxElement) => node.attrs.NodeType === "ExternalConnectionPoint";
export const placeOf = (node: CdxElement): Vec => {
  const [x, y] = node.attrs.p!.trim().split(/\s+/).map(Number);
  return [x!, y!];
};
export const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
export const size = (a: Vec) => Math.hypot(a[0], a[1]);

export interface WrittenGroup {
  node: CdxElement;
  /** The hidden atoms in file order, without the connection points, and their places from the label. */
  atoms: CdxElement[];
  places: Vec[];
  bonds: CdxElement[];
  /** In the order of ConnectionOrder, or in file order where there is none or it is wrong. */
  points: CdxElement[];
  /** Each connection point whose bond BondOrdering names: its hidden atom, and the drawn atom at the other end of that bond. None where the order is wrong. */
  ends: { atom: CdxElement; at: Vec; outside: Vec }[];
}

/** The connection points of one nested fragment as BondOrdering counts them; `isWrong` where its ConnectionOrder doesn't tell. */
function orderedPoints({ attrs, kids }: CdxElement): { points: CdxElement[]; isWrong: boolean } {
  const points = kids.filter(kid => kid.name === "n" && isPoint(kid));
  const ids = (attrs.ConnectionOrder ?? "").split(/\s+/).filter(id => id !== "");
  if (!ids.length) return { points, isWrong: false };
  const isListed = ids.length === points.length && new Set(ids).size === ids.length && points.every(point => ids.includes(point.attrs.id!));
  return isListed ? { points: ids.map(id => points.find(point => point.attrs.id === id)!), isWrong: false } : { points, isWrong: points.length > 1 };
}

export function writtenGroups(root: CdxElement): WrittenGroup[] {
  const nodes = all(root, "n"), bonds = all(root, "b");
  const across = (bond: CdxElement | undefined, id: string | undefined) =>
    bond && nodes.find(node => node.attrs.id === (bond.attrs.B === id ? bond.attrs.E : bond.attrs.B));
  return nodes.filter(node => node.kids.some(kid => kid.name === "fragment")).map(node => {
    const fragments = node.kids.filter(kid => kid.name === "fragment");
    const kids = fragments.flatMap(body => body.kids), ordered = fragments.map(orderedPoints);
    const points = ordered.flatMap(fragment => fragment.points), atoms = kids.filter(kid => kid.name === "n" && !isPoint(kid));
    const fromLabel = (other: CdxElement) => minus(placeOf(other), placeOf(node));
    const order = node.attrs.BondOrdering?.split(" ") ?? [];
    const ends = ordered.some(fragment => fragment.isWrong) ? [] : points.flatMap((point, place) => {
      const atom = across(kids.find(kid => kid.name === "b" && [kid.attrs.B, kid.attrs.E].includes(point.attrs.id)), point.attrs.id);
      const outside = across(bonds.find(bond => bond.attrs.id === order[place]), node.attrs.id);
      return atom && outside ? [{ atom, at: fromLabel(atom), outside: fromLabel(outside) }] : [];
    });
    return { node, atoms, places: atoms.map(fromLabel), bonds: kids.filter(kid => kid.name === "b"), points, ends };
  });
}

/** The turn and even scale (a complex number), after a mirror where `mirrored`, that best takes `was` to `now`, and how far off the worst place is. */
export function fitted(was: readonly Vec[], now: readonly Vec[], mirrored: boolean): { turn: Vec; off: number } {
  const flipped = was.map(([x, y]): Vec => [x, mirrored ? -y : y]);
  const middle = (places: readonly Vec[]): Vec => [0, 1].map(axis => places.reduce((sum, place) => sum + place[axis]!, 0) / places.length) as unknown as Vec;
  const from = flipped.map(place => minus(place, middle(flipped))), to = now.map(place => minus(place, middle(now)));
  const weight = from.reduce((sum, place) => sum + size(place) ** 2, 0) || 1;
  const turn: Vec = [from.reduce((sum, [x, y], index) => sum + x * to[index]![0] + y * to[index]![1], 0) / weight,
    from.reduce((sum, [x, y], index) => sum + x * to[index]![1] - y * to[index]![0], 0) / weight];
  const off = from.map(([x, y], index) => size(minus([turn[0] * x - turn[1] * y, turn[0] * y + turn[1] * x], to[index]!)));
  return { turn, off: Math.max(...off) };
}

/** How far a connecting atom is from the line of its drawn bond, in points; Infinity behind the label or past the outside atom. */
export function offItsBond({ at, outside }: WrittenGroup["ends"][number]): number {
  const along = (at[0] * outside[0] + at[1] * outside[1]) / size(outside);
  return along < -0.001 || along > size(outside) ? Infinity : Math.abs(at[0] * outside[1] - at[1] * outside[0]) / size(outside);
}

/** What a file states about an R/S or E/Z at a hidden atom: its letter, the wedges narrow at it, and its double bonds to another atom with bonds. */
export function statedAt({ atoms, bonds }: WrittenGroup, atom: CdxElement): string[] {
  const { id, AS, Geometry, BondOrdering } = atom.attrs;
  const count = (node: string | undefined) => bonds.filter(({ attrs: { B, E } }) => B === node || E === node).length;
  const isAtom = (node: string | undefined) => atoms.some(other => other.attrs.id === node);
  return [...[AS, Geometry, BondOrdering].filter((value): value is string => value !== undefined),
    ...bonds.flatMap(({ attrs: { B, E, Display = "", Order } }) => [
      ...(Display.includes("Wedge") && (Display.endsWith("End") ? E : B) === id ? [Display] : []),
      ...(Order === "2" && Display !== "Wavy" && (B === id || E === id) && [B, E].every(end => isAtom(end) && count(end) > 1) ? ["double"] : [])])];
}

/**
 * What the closed groups of a written file hide, one line for each element: the group's own place and BondOrdering, then all of its
 * nested fragment, in file order. The label's text and the drawn atoms and bonds outside are left out. No id is shown: a hidden atom
 * or bond is named by its order in the group (n0, b0), and a drawn bond by the Isotope of the atom at its other end, or by its group.
 * A "to" line for each drawn bond gives that atom's element and place; a bond that doesn't touch the group is shown as ?.
 */
export function hiddenText(saved: Bytes): string {
  const root = rootOf(saved), groups = writtenGroups(root).map(({ node }) => node), drawn = all(root, "b"), atoms = all(root, "n");
  const toOutside = (group: CdxElement, id: string): { name: string; far?: CdxElement } => {
    const bond = drawn.find(other => other.attrs.id === id), ends = [bond?.attrs.B, bond?.attrs.E], here = ends.indexOf(group.attrs.id);
    const far = here < 0 ? undefined : atoms.find(node => node.attrs.id === ends[1 - here]);
    return far ? { name: far.attrs.Isotope ?? `group${groups.indexOf(far)}`, far } : { name: `?${id}` };
  };
  const stated = (values: { [key: string]: string | undefined }) =>
    Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`${key}="${value}"`]);
  return groups.map(group => {
    const names = new Map(["n", "b"].flatMap(kind => group.kids.flatMap(kid => all(kid, kind))
      .map((element, index): [string, string] => [element.attrs.id!, `${kind}${index}`])));
    const named = (ids: string) => ids.split(" ").map(id => names.get(id) ?? id).join(" ");
    const lines = (element: CdxElement, indent: string): string[] => {
      const shown = Object.keys(element.attrs).filter(key => key !== "id").sort().map(key => {
        const value = element.attrs[key]!;
        return `${key}="${["B", "E", "BondOrdering", "ConnectionOrder"].includes(key) ? named(value) : value}"`;
      });
      // A blank #text is the fixture's own line break, which only a CDXML file keeps.
      const kids = element.kids.filter(kid => !(kid.name === "#text" && !kid.text?.trim()) && !(kid.name === "t" && element.kids.some(other => other.name === "fragment")));
      return [`${indent}${[names.get(element.attrs.id!) ?? element.name, ...shown, element.text?.trim()].filter(Boolean).join(" ")}`,
        ...kids.flatMap(kid => lines(kid, `${indent}  `))];
    };
    const { p, xyz, NodeType, BondOrdering } = group.attrs;
    const outside = BondOrdering?.split(" ").map(id => toOutside(group, id));
    const own = stated({ p, xyz, NodeType, BondOrdering: outside?.map(({ name }) => name).join(" ") });
    const to = (outside ?? []).map(({ name, far }) => ["  to", name, ...stated({ Element: far?.attrs.Element, p: far?.attrs.p, xyz: far?.attrs.xyz })].join(" "));
    return [`group ${own.join(" ")}`, ...to, ...group.kids.filter(kid => kid.name !== "t").flatMap(kid => lines(kid, "  "))].join("\n");
  }).join("\n");
}

/** The molecule of a saved file, without the settings around it: its text in a CDXML file, its tree in a CDX file. */
export const moleculeText = (saved: Bytes) => "contents" in saved
  ? saved.contents.slice(saved.contents.indexOf("<fragment"), saved.contents.lastIndexOf("</fragment>"))
  : JSON.stringify(all(readCdx(saved.bytes), "fragment")[0]);
