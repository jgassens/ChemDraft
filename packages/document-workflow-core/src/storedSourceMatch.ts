// Whether a molecule's stored text (SMILES or molfile) may stand for its drawing. A release before the
// hydrogen bond wrote such a text with the bond as a real one, so beside a hydrogen bond the text is
// read and compared with the drawing: atoms, chemical bonds and any stereo both state. What cannot be
// settled (a syntax not read, a group label, a query bond, too long a search) is "unknown": an export
// then does not use the text, and an opened file keeps it (loneHydrogenCache.ts).

import {
  atomImpliedRadicalCount, atomicNumberForElementSymbol, bridgeBondIndices, chemicalMolecule, isDativeBond, isMetalSymbol,
  storedSourceWithoutHydrogenBonds, type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import { parseMolfileGraph, readOutsideMolText, type ParsedMolfileGraph } from "@chemdraft/clipboard-adapter";
import { atomDrawnHydrogenCount, nativeBondOrderResolution, nativeElementFromAtomLabel } from "@chemdraft/layout-engine";

import { smilesAtomSymbol, smilesGraph } from "./atomMaps";
import { expandNativeMoleculeLabelGroups } from "./atoms";

/** Atoms are numbered by place. `links[a].get(b)` is the kind of the bond as seen from a ("9>": a gives to b). */
interface Graph { atoms: string[]; links: Map<number, string>[] }

/** What a text states about shape: 0 nothing, 1 or -1 one of the two arrangements, undefined cannot be told. */
type Turn = 0 | 1 | -1 | undefined;

/** The stereo of one side of the comparison, in its own atom numbers. */
interface Shape {
  /** Centers with a stereo mark. */
  centers: number[];
  /** Whether `order` (four neighbors, -1 for a hydrogen not drawn) runs counterclockwise (1) seen from its first. */
  turn(center: number, order: readonly number[]): Turn;
  /** Whether `a` and `d` lie on the same side (1) of the double bond b=c. */
  side(a: number, b: number, c: number, d: number): Turn;
  /** What is drawn around a center, for two drawings of the same picture. */
  picture?(center: number, order: readonly number[]): string;
  /** The neighbors of a center in the order the text lists them; coordinates have none. */
  order?: readonly (readonly number[])[];
}

/** Trial placements before giving up; only a drawing with many like atoms comes near. */
const maxPlacements = 20_000;
/** The search nests once per atom. */
const maxAtoms = 2_000;
/** What the molfile reader may remark on without the table meaning anything else. */
const harmlessMolfileWarning = /^clipboard\.(?:v2000_(?:coordination|hydrogen)_bond|chiral_flag_relative|atom_parity_ignored|\w+_superseded)$/;

export type StoredSourceAnswer = "describes" | "differs" | "unknown";
type StoredSource = Pick<MoleculeObject, "atoms" | "bonds" | "structure" | "structureFormat">;

/** Whether the stored text of `drawn` is known to describe exactly its atoms and chemical bonds. */
export const storedSourceDescribesDrawing = (drawn: StoredSource): boolean => compareStoredSource(drawn) === "describes";

/**
 * The stored text of `drawn`, its hydrogen bond records left out, against the drawing. Asked only of a
 * molecule holding a hydrogen bond: any other has no earlier reading to be wrong about, and "describes".
 */
export function compareStoredSource(drawn: StoredSource): StoredSourceAnswer {
  const molecule = chemicalMolecule(drawn) as MoleculeObject;
  if (molecule === drawn) return "describes";
  const stripped = storedSourceWithoutHydrogenBonds(drawn);
  const smiles = drawn.structureFormat === "smiles";
  if (!smiles) {
    // The reader a paste uses knows more spellings of a table than the stripper, and may still find a hydrogen bond. A
    // table lists the drawn atoms in order, a written-out group's others after them, so one that joins them
    // otherwise is wrong whatever its atoms are ("*" for a group label).
    const table = pasteReading(stripped.structure);
    if (table && joinedPairs(table, molecule.atoms.length) !== joinedPairs(molecule, molecule.atoms.length)) return "differs";
  }
  const text = smiles ? readSmiles(stripped.structure) : readMolfile(stripped.structure);
  // A table that could be read until its hydrogen bonds were taken out was broken by that.
  if (!text) return stripped !== drawn && readMolfile(drawn.structure) ? "differs" : "unknown";
  const { expansions, placeholderAtoms } = expandNativeMoleculeLabelGroups(molecule);
  if (expansions.length || placeholderAtoms.size || text.unsure || (smiles && molecule.atoms.length > maxAtoms)) return "unknown";
  if (smiles && hydrogenAtoms(text) !== hydrogenAtoms(molecule)) return "unknown";
  if (text.atoms.length !== molecule.atoms.length || text.bonds.length !== molecule.bonds.length) return "differs";
  const drawing = { atoms: molecule.atoms, bonds: molecule.bonds.map(donorFirst(molecule.atoms)) };
  const drawingShape = placedShape(drawing.atoms, drawing.bonds, -1);
  let settled = true;
  for (const reading of ["written", "alternating", "loose"] as const) {
    const a = graphOf(text, { reading, smiles, isText: true });
    const b = graphOf(reading === "loose" ? { ...drawing, bonds: drawing.bonds.map(({ display: _display, ...bond }) => bond) } : drawing, { reading, smiles, isText: false });
    if (!a || !b) { settled = false; continue; }
    const agrees = (place: readonly number[]) => reading === "loose" ? "unknown" : sameShape(a, text.shape, b, drawingShape, place);
    const inOrder = a.atoms.map((_, index) => index);
    const answer = smiles ? search(a, b, agrees) : inOrder.every(index => fits(a, b, inOrder, index)) ? agrees(inOrder) : undefined;
    if (answer) return answer;
  }
  return settled ? "differs" : "unknown";
}

function pasteReading(table: string): ParsedMolfileGraph | undefined {
  try { return parseMolfileGraph(table); } catch { return undefined; }
}

/** Which of the first `count` atoms are joined, by their places. */
function joinedPairs({ atoms, bonds }: Pick<ParsedMolfileGraph, "atoms" | "bonds"> | MoleculeObject, count: number): string {
  const placeOf = new Map(atoms.map((atom, index) => [atom.id, index]));
  return bonds.map(bond => [placeOf.get(bond.fromAtomId)!, placeOf.get(bond.toAtomId)!].sort((a, b) => a - b))
    .filter(([, last]) => last! < count).map(String).sort().join(" ");
}

/** How many hydrogens are written as atoms; a text that writes more or fewer may still be right. */
const hydrogenAtoms = ({ atoms }: Pick<MoleculeObject, "atoms">) => atoms.filter(atom => atom.element === "H" && !atom.isotope).length;

/** A plain dashed dative bond is written from its non-metal end; an arrow as drawn (chem-core's V3000 writer). */
function donorFirst(atoms: readonly MoleculeAtom[]): (bond: MoleculeBond) => MoleculeBond {
  const metals = new Set(atoms.filter(atom => isMetalSymbol(atom.element)).map(atom => atom.id));
  return bond => isDativeBond(bond) && !bond.display?.dativeArrow && metals.has(bond.fromAtomId) && !metals.has(bond.toAtomId)
    ? { ...bond, fromAtomId: bond.toAtomId, toAtomId: bond.fromAtomId } : bond;
}

/**
 * How both sides are read: as written, then with aromatic rings as alternating bonds, and last without the place
 * of the double bonds (a ring has two) and, in the drawing, with a dative bond plain, as V2000 and the native SMILES
 * write it. Two graphs alike only in the last way cannot be told apart.
 */
type Reading = "written" | "alternating" | "loose";

/** The graph to compare, or undefined where it holds something no comparison settles. */
function graphOf({ atoms, bonds: written }: Pick<Text, "atoms" | "bonds">, options: { reading: Reading; smiles: boolean; isText: boolean }): Graph | undefined {
  const resolution = nativeBondOrderResolution(atoms, written);
  const alternating = options.reading === "alternating";
  if (alternating && (resolution.unresolvedAromaticBondCount || resolution.nonRingAromaticBondCount)) return undefined;
  const bonds = alternating ? resolution.bonds : written;
  const indexOf = new Map(atoms.map((atom, index) => [atom.id, index]));
  const links = atoms.map(() => new Map<number, string>());
  for (const bond of bonds) {
    const from = indexOf.get(bond.fromAtomId), to = indexOf.get(bond.toAtomId);
    if (from === undefined || to === undefined || from === to || links[from]!.has(to) || bond.order === "unknown") return undefined;
    const order = options.reading === "loose" && bond.order !== "triple" ? "" : bond.order;
    links[from]!.set(to, isDativeBond(bond) ? "9>" : order);
    links[to]!.set(from, isDativeBond(bond) ? "9<" : order);
  }
  const labels: string[] = [];
  for (const atom of atoms) {
    const heavy = atom.element === "D" ? 2 : atom.element === "T" ? 3 : undefined;
    const element = heavy ? "H" : nativeElementFromAtomLabel(atom.element);
    if (!element) return undefined;
    const hydrogens = atom.labelLiteral ? 0 : (options.isText ? atom.hydrogenCount : undefined) ?? atomDrawnHydrogenCount(atom, written, atoms, resolution);
    // SMILES has no word for a radical: it is what the hydrogen count leaves open, so that count is compared.
    const radicals = options.smiles ? 0 : (atom.markRadicals ?? 0) + atomImpliedRadicalCount(atom, written);
    labels.push([element, atom.formalCharge, heavy ?? atom.isotope ?? 0, hydrogens, radicals].join(" "));
  }
  return { atoms: labels, links };
}

/** `unsure`: it holds something besides its atoms and bonds that the comparison does not read. */
type Text = { atoms: MoleculeAtom[]; bonds: MoleculeBond[]; shape: Shape; unsure?: boolean };

function readMolfile(source: string): Text | undefined {
  const result = readOutsideMolText(source);
  if (result.kind !== "mol") return undefined;
  const { graph, frame, metadata } = result.record;
  const bonds = graph.bonds.map(({ bondStyle, dativeArrow, ...bond }): MoleculeBond => bondStyle ? { ...bond, display: { bondStyle, dativeArrow } } : bond);
  const atoms = graph.atoms as MoleculeAtom[];
  const unsure = frame.queries || frame.unknownOrder || frame.multicenter || frame.groupTypes.length > 0 || metadata.rGroups.length > 0 ||
    metadata.aliases.length > 0 || graph.warnings.some(warning => !harmlessMolfileWarning.test(warning.code)) ||
    // The reader takes a lone H for one atom whether the table gives it no valence (H) or says nothing (H2 to an engine).
    atoms.some(atom => atomImpliedRadicalCount(atom, bonds) > 0);
  return { atoms, bonds, unsure, shape: placedShape(atoms, bonds, 1) };
}

const bracketAtom = /^\[(\d+)?([A-Z][a-z]?|se|as|te|[bcnops])(@{0,2})(?:(H)(\d*))?(\+\+|--|[+-]\d*)?(?::\d+)?\]$/;
const smilesOrders: Record<string, MoleculeBond["order"]> = { "=": "double", "#": "triple", ":": "aromatic", "~": "unknown", "$": "unknown" };

function readSmiles(source: string): Text | undefined {
  const { atoms: tokens, bonds: links, neighborOrder, wellFormed } = smilesGraph(source);
  if (!wellFormed) return undefined;
  const aromatic = (index: number) => /^\[?\d*[a-z]/.test(tokens[index]!);
  const atoms: MoleculeAtom[] = [];
  const turns = new Map<number, Turn>();
  for (const [index, token] of tokens.entries()) {
    const bracket = bracketAtom.exec(token);
    const element = smilesAtomSymbol(token);
    if (token.startsWith("[") ? !bracket || atomicNumberForElementSymbol(element) === undefined : element === "*") return undefined;
    const [, isotope, , marks = "", hydrogen, count, charge = ""] = bracket ?? [];
    const around = neighborOrder[index]!.length;
    if (marks && around !== 4 && (around !== 3 || element === "C")) return undefined;
    if (marks) turns.set(index, around !== 4 ? undefined : marks === "@" ? 1 : -1);
    // An aromatic letter other than c has no hydrogen of its own unless the text gives it one.
    const hydrogenCount = bracket ? hydrogen ? Number(count || 1) : 0 : aromatic(index) && element !== "C" ? 0 : undefined;
    atoms.push({
      id: String(index), element, x: 0, y: 0,
      formalCharge: /^(\+\+|--)$/.test(charge) ? Number(`${charge[0]}2`) : Number(/^[+-]$/.test(charge) ? `${charge}1` : charge),
      ...(isotope ? { isotope: Number(isotope) } : {}), ...(hydrogenCount === undefined ? {} : { hydrogenCount })
    });
  }
  const direct = links.map(({ a, b, symbol }, index): MoleculeBond => ({
    id: String(index), fromAtomId: String(symbol === "<-" ? b : a), toAtomId: String(symbol === "<-" ? a : b),
    order: smilesOrders[symbol] ?? (symbol === "" && aromatic(a) && aromatic(b) ? "aromatic" : "single"),
    ...(symbol === "->" || symbol === "<-" ? { display: { bondStyle: "dashed" } } : {})
  }));
  // Two aromatic letters side by side in no common ring (biphenyl) are joined by a single bond.
  const bridges = bridgeBondIndices(direct, (index, id) => direct[index]!.fromAtomId === id ? direct[index]!.toAtomId : direct[index]!.fromAtomId, () => true);
  const bonds = direct.map((bond, index) => bridges.has(index) && links[index]!.symbol === "" ? { ...bond, order: "single" as const } : bond);
  // Aromatic letters the text does not put in a ring of aromatic bonds, or bonds an order between them, are not read.
  const ringBonds = atoms.map(() => 0);
  for (const [index, { a, b, symbol }] of links.entries()) {
    const both = aromatic(a) && aromatic(b);
    if (bonds[index]!.order === "aromatic" ? !both : both && symbol !== "" && symbol !== "-") return undefined;
    if (bonds[index]!.order === "aromatic") { ringBonds[a]! += 1; ringBonds[b]! += 1; }
  }
  if (ringBonds.some((count, index) => aromatic(index) && count < 2)) return undefined;
  // Which way the text goes from `end` to `neighbor`: 1 up, -1 down, 0 not said. At a ring closure it is not read.
  const slope = (end: number, neighbor: number): Turn => {
    const link = links.find(({ a, b }) => (a === end && b === neighbor) || (b === end && a === neighbor))!;
    if (link.symbol !== "/" && link.symbol !== "\\") return 0;
    return link.ring ? undefined : (link.symbol === "/") === (link.a === end) ? 1 : -1;
  };
  return {
    atoms, bonds,
    shape: {
      centers: [...turns.keys()], order: neighborOrder,
      turn: center => turns.has(center) ? turns.get(center) : 0,
      side: (a, b, c, d) => {
        const first = slope(b, a), second = slope(c, d);
        return first === undefined || second === undefined ? undefined : (first * second) as Turn;
      }
    }
  };
}

/** Stereo as a drawing states it: by wedges and by place. `up` is 1 where y grows upward, -1 on the page. */
function placedShape(atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[], up: 1 | -1): Shape {
  const indexOf = new Map(atoms.map((atom, index) => [atom.id, index]));
  const heights = new Map<number, Map<number, number>>();
  const open = new Set<string>();
  for (const bond of bonds) {
    const from = indexOf.get(bond.fromAtomId)!, to = indexOf.get(bond.toAtomId)!;
    const style = bond.order === "single" ? bond.display?.bondStyle : undefined;
    const height = style === "wedge" ? 1 : style === "hashed" ? -1 : style === "wavy" ? NaN : undefined;
    if (height !== undefined) heights.set(from, (heights.get(from) ?? new Map<number, number>()).set(to, height));
    if (bond.stereo === "either") open.add(`${from} ${to}`).add(`${to} ${from}`);
  }
  const cross = (a: readonly number[], b: readonly number[]) => a[0]! * b[1]! - a[1]! * b[0]!;
  const sign = (value: number, least = 0.05): Turn => Math.abs(value) > least ? value > 0 ? 1 : -1 : undefined;
  const toward = (from: number, to: number): number[] => {
    const x = atoms[to]!.x - atoms[from]!.x, y = (atoms[to]!.y - atoms[from]!.y) * up, length = Math.hypot(x, y);
    return [x / length, y / length];
  };
  return {
    centers: [...heights.keys()],
    picture: (center, order) => order.map((index, at) => [heights.get(center)?.get(index) ?? 0,
      ...order.slice(at + 1).map(other => sign(cross(toward(center, index), toward(center, other))))].join()).join(";"),
    turn: (center, order) => {
      const marked = heights.get(center);
      if (!marked) return 0;
      const drawn = order.filter(index => index >= 0);
      if (order.length !== 4 || drawn.length < 3) return undefined;
      const flat = new Map(drawn.map(index => [index, toward(center, index)]));
      const around = drawn.map((index, at) => sign(cross(flat.get(index)!, flat.get(drawn[(at + 1) % 3]!)!)));
      // Three bonds drawn within a half circle do not say on which side the hydrogen is.
      if (drawn.length === 3 && (!around[0] || around.some(way => way !== around[0]))) return undefined;
      // Each mark is read alone, the other bonds lying in the page; marks that do not agree say nothing certain.
      const readings = [...marked].map(([index, height]) => {
        const points = drawn.map(other => [...flat.get(other)!, other === index ? height : 0]);
        const hydrogen = [0, 1, 2].map(axis => -points.reduce((total, point) => total + point[axis]!, 0));
        const [p, q, r, s] = order.map(other => other < 0 ? hydrogen : points[drawn.indexOf(other)]!);
        const [u, v, w] = [q!, r!, s!].map(point => point.map((value, axis) => value - p![axis]!));
        return sign(-u![0]! * (v![1]! * w![2]! - v![2]! * w![1]!) + u![1]! * (v![0]! * w![2]! - v![2]! * w![0]!) - u![2]! * cross(v!, w!));
      });
      return readings.every(reading => reading === readings[0]) ? readings[0] : undefined;
    },
    side: (a, b, c, d) => {
      if (open.has(`${b} ${c}`)) return 0;
      const axis = toward(b, c), first = sign(cross(axis, toward(b, a)), 0.001), second = sign(cross(axis, toward(c, d)), 0.001);
      return first && second ? (first * second) as Turn : undefined;
    }
  };
}

/**
 * Whether the text's stereo is the drawing's, its atom i being the drawing's atom place[i]. A mark the
 * drawing does not state is the text's to keep. A SMILES may leave out what the drawing states, as the
 * internal writer does; a molfile has the drawing's own marks.
 */
function sameShape(text: Graph, textShape: Shape, drawing: Graph, drawingShape: Shape, place: readonly number[]): StoredSourceAnswer {
  const smiles = textShape.order !== undefined;
  let answer: StoredSourceAnswer = "describes";
  const textOf = new Map(place.map((drawn, index) => [drawn, index]));
  const centers = new Set([...textShape.centers, ...drawingShape.centers.map(center => textOf.get(center)!)]);
  for (const center of centers) {
    const neighbors = [...text.links[center]!.keys()];
    const order = textShape.order?.[center] ?? (neighbors.length === 3 ? [...neighbors, -1] : neighbors);
    const stated = drawingShape.turn(place[center]!, order.map(index => index < 0 ? -1 : place[index]!));
    if (stated === 0) continue;
    // Marks that say nothing certain are still the drawing's own when a molfile draws the same picture.
    if (textShape.picture && textShape.picture(center, neighbors) === drawingShape.picture!(place[center]!, neighbors.map(index => place[index]!))) continue;
    const written = textShape.turn(center, order);
    if (written === 0 && smiles) continue;
    if (written === undefined || (stated === undefined && written !== 0)) answer = "unknown";
    else if (written !== stated) return "differs";
  }
  const others = (atom: number, except: number) => [...drawing.links[atom]!.keys()].filter(index => index !== except);
  for (const [b, links] of drawing.links.entries()) for (const [c, kind] of links) {
    if (kind !== "double" || c < b) continue;
    for (const a of others(b, c)) for (const d of others(c, b)) {
      const stated = drawingShape.side(a, b, c, d);
      const written = textShape.side(textOf.get(a)!, textOf.get(b)!, textOf.get(c)!, textOf.get(d)!);
      if (written === undefined ? !smiles && stated === undefined : written === stated || stated === undefined || (smiles && written === 0)) continue;
      // A table that leaves the bond open says what this drawing does not: its places alone may not be meant as E or Z.
      if (written) return "differs";
      answer = "unknown";
    }
  }
  return answer;
}

/** Whether text atom `index`, placed, is the same atom with the same bonds to the atoms placed before it. */
function fits(text: Graph, drawing: Graph, place: readonly number[], index: number): boolean {
  const drawn = place[index]!;
  return text.atoms[index] === drawing.atoms[drawn] && text.links[index]!.size === drawing.links[drawn]!.size &&
    [...text.links[index]!].every(([other, kind]) => other > index || drawing.links[drawn]!.get(place[other]!) === kind);
}

/**
 * Tries the text's atoms on the drawing's, in turn, alike atoms only, until `agrees` says "describes" of a full
 * placement: else the best it said of any, or undefined where there is none.
 */
function search(text: Graph, drawing: Graph, agrees: (place: readonly number[]) => StoredSourceAnswer): StoredSourceAnswer | undefined {
  let textKinds = text.atoms, drawingKinds = drawing.atoms;
  // An atom's kind takes in its neighbors' kinds, round by round, until no round tells more atoms apart.
  for (let known = 0, count = new Set(textKinds).size; count > known;) {
    known = count;
    const names = new Map<string, string>();
    const next = (graph: Graph, kinds: readonly string[]) => kinds.map((kind, index) => {
      const key = `${kind}|${[...graph.links[index]!].map(([other, bond]) => `${bond} ${kinds[other]}`).sort().join()}`;
      if (!names.has(key)) names.set(key, String(names.size));
      return names.get(key)!;
    });
    [textKinds, drawingKinds] = [next(text, textKinds), next(drawing, drawingKinds)];
    count = new Set(textKinds).size;
  }
  if ([...textKinds].sort().join() !== [...drawingKinds].sort().join()) return undefined;
  const place: number[] = [];
  const used = new Set<number>();
  let tried = 0;
  let best: StoredSourceAnswer | undefined;
  /** Whether the search is over. */
  const from = (index: number): boolean => {
    if (index === text.atoms.length) {
      const answer = agrees(place);
      if (answer !== "differs" || !best) best = answer;
      return answer === "describes";
    }
    const placed = [...text.links[index]!.keys()].find(other => other < index);
    for (const candidate of placed === undefined ? drawingKinds.keys() : drawing.links[place[placed]!]!.keys()) {
      if (used.has(candidate) || drawingKinds[candidate] !== textKinds[index]) continue;
      if (++tried > maxPlacements) { best = "unknown"; return true; }
      place[index] = candidate;
      if (!fits(text, drawing, place, index)) continue;
      used.add(candidate);
      if (from(index + 1)) return true;
      used.delete(candidate);
    }
    return false;
  };
  from(0);
  return best;
}
