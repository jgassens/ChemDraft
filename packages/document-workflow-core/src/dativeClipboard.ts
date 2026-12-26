/** Desktop single-text paste and Copy As SMILES only. No stored-source or export policy lives here. */
import {
  atomicNumberForElementSymbol, bridgeBondIndices, chemicalMolecule, createEmptyDocument, isDativeBond, isMetalSymbol, moleculeRadicalCount,
  moleculeToMolfileV3000, v3000DativeBondEnds, type ChemDraftDocument, type MoleculeObject
} from "@chemdraft/chem-core";
import { atomDrawnHydrogenCount, atomImplicitHydrogenCount, nativeBondOrderResolution } from "@chemdraft/layout-engine";
import type { ExportWarning } from "@chemdraft/export-engine";
import type { RdkitJson } from "@chemdraft/rdkit-adapter";
import { moleculeSourceHasAtomMaps, smilesAtomSymbol, smilesGraph } from "./atomMaps";
import { expandNativeMoleculeLabelGroups, nativeSingleBondGraphMetadata, nativeSingleHeavyElementLabelValence } from "./atoms";
import { moleculeBeforeTilt, writtenBeforeTiltWarnings } from "./flatDrawing";
import { createSmilesMolecule, type PastedStructureDepiction } from "./molecule";
import { liveStereoPerceptionMolfile } from "./liveStereoPerception";
import { moleculeSmiles, smilesHydrogenWarning, type ComputeStructureIdentifiers } from "./moleculeSmiles";
import { nativeSingleBondGraphSmiles } from "./smiles";
import type { PagePoint } from "./shared";

interface Reading {
  canonicalSmiles: string;
  graph: RdkitJson;
  /** Canonical traversal position -> input atom index, including symmetric atoms. */
  atomOrder: number[];
}

interface StereoTags { CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][] }

export interface DativeClipboardEngines {
  stereoTags(text: string): Promise<StereoTags>;
  perceiveStereo(molfile: string): Promise<{
    centers: { descriptor: "R" | "S" | "unspecified" }[];
    doubles: { from: number; to: number; descriptor: "E" | "Z" | "unspecified" }[];
  }>;
  inspect(format: "smiles" | "molfile", value: string): Promise<Reading>;
  depict(smiles: string): Promise<{ depiction: PastedStructureDepiction; warnings?: string[] }>;
}

interface Arrow { donor: number; acceptor: number; shift: boolean }
interface Atom { element: string; formalCharge: number }
const donors = new Set(["N", "O", "P", "S", "F", "Cl", "Br", "I"]);
const shifts = new Set(["B", "Al"]);
const arrowSymbol = /->|<-/;
const maxAtoms = 250;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("The dative SMILES could not be verified.");
}

/** One shift per atom. Metals keep real directed type-9 bonds and may have several donors. */
function arrowsFor(atoms: Atom[], pairs: [number, number][]): Arrow[] {
  check(atoms.length <= maxAtoms && pairs.length > 0);
  const used = new Set<number>();
  return pairs.map(([donor, acceptor]) => {
    const from = atoms[donor], to = atoms[acceptor];
    check(from && to && donors.has(from.element) && from.formalCharge === 0 && !used.has(donor));
    const shift = shifts.has(to.element);
    check(shift ? to.formalCharge === 0 && !used.has(acceptor) : isMetalSymbol(to.element));
    used.add(donor);
    used.add(acceptor);
    return { donor, acceptor, shift };
  });
}

/** Restrict bracket syntax before any engine cleanup can erase maps, unsupported stereo or charges. */
function atomToken(token: string) {
  const element = smilesAtomSymbol(token);
  check(atomicNumberForElementSymbol(element) && element !== "H");
  if (!token.startsWith("[")) return { element, formalCharge: 0, isotope: 0 };
  const match = /^\[(\d{1,3})?([A-Z][a-z]?|[bcnops])(@@?)?(H[0-9]?)?([+-][1-9]?)?\]$/.exec(token);
  check(match);
  const [, isotope, , stereo, h, charge] = match;
  return { element, isotope: Number(isotope ?? 0), stereo,
    hydrogens: h ? Number(h.slice(1) || 1) : 0,
    formalCharge: charge ? Number(charge + (charge.length === 1 ? "1" : "")) : 0 };
}

/** Atom tokens in SMILES order. An intervening branch, ring number or bond contains no atom letters. */
function atomOffsets(text: string, tokens: string[]) {
  let next = 0;
  return tokens.map(token => {
    const offset = text.indexOf(token, next);
    check(offset >= next);
    next = offset + token.length;
    return offset;
  });
}

function parseText(text: string) {
  check(text.length <= 5000 && arrowSymbol.test(text) && !/\s|[~*:$]/.test(text));
  const graph = smilesGraph(text);
  // The shared scanner disallows a ring digit after a branch. For the syntax check alone,
  // move a metal closure ahead of simple branches, e.g. [Pt](Cl)(Cl)<-2. Parse the real
  // text in its original order throughout, including in RDKit.
  if (!graph.wellFormed) {
    const reordered = text.replace(/((?:\([^()\d]+\))+)((?:->|<-)(?:%\d\d|\d))/g, "$2$1");
    check(reordered !== text && smilesGraph(reordered).wellFormed);
  }
  const atoms = graph.atoms.map(atomToken);
  // An aromatic [nH] with another substituent is not a neutral pyrrole.
  atoms.forEach((a, i) => {
    if (a.element === "N" && a.hydrogens && /^\[\d*n/.test(graph.atoms[i]!)) check(graph.neighborOrder[i]!.length <= 3);
  });
  const bonds = graph.bonds.filter(b => arrowSymbol.test(b.symbol));
  check(bonds.length === text.match(/->|<-/g)?.length);
  // smilesGraph records each ring in closing order, with the opening atom first.
  // Only an arrow written on the closing digit reverses that traversal.
  const open = new Set<string>();
  const rings = graph.bonds.filter(b => b.ring);
  const reversed = new Set<typeof bonds[number]>();
  let closed = 0;
  for (const [, arrow, label] of text.matchAll(/\[[^\]]+\]|(->|<-)?(%\d\d|\d)/g)) {
    if (!label) continue;
    if (!open.delete(label)) open.add(label);
    else {
      if (arrow) reversed.add(rings[closed]!);
      closed++;
    }
  }
  check(!open.size && closed === rings.length);
  const arrows = arrowsFor(atoms, bonds.map(bond => {
    const { a, b, symbol } = bond;
    const forward = (symbol === "->") !== reversed.has(bond);
    return forward ? [a, b] : [b, a];
  }));
  const ends = new Set(arrows.flatMap(a => [a.donor, a.acceptor]));
  for (const i of ends) check(!atoms[i]!.stereo);
  for (const [i, arrow] of arrows.entries()) if (arrow.shift) check(!bonds[i]!.ring);
  return { graph, atoms, arrows, offsets: atomOffsets(text, graph.atoms) };
}

export function isDativeClipboardSmiles(text: string): boolean {
  try { parseText(text); return true; } catch { return false; }
}

interface Edit { start: number; length: number; value: string }
function edited(text: string, edits: Edit[]) {
  // A bond and its following atom can share a boundary, never any characters.
  let result = "", next = 0;
  for (const { start, length, value } of edits.sort((a, b) => a.start - b.start || a.length - b.length)) {
    check(start >= next);
    result += text.slice(next, start) + value;
    next = start + length;
  }
  return result + text.slice(next);
}

function states(reading: Reading) {
  const { molecules, defaults } = reading.graph;
  check(molecules.length === 1);
  return molecules[0]!.atoms.map(atom => {
    const state = { ...defaults?.atom, ...atom };
    check(state.nRad === 0 && Number.isInteger(state.impHs));
    return state;
  });
}

function edge(a: number, b: number) { return Math.min(a, b) + ":" + Math.max(a, b); }

function edges(reading: Reading) {
  const graph = reading.graph.molecules[0]!;
  const aromatic = new Set((graph.extensions as { aromaticBonds?: number[] }[] | undefined)
    ?.flatMap(e => e.aromaticBonds ?? []));
  const result = new Map(graph.bonds.map((bond, i) => [edge(...bond.atoms), {
    ...bond, order: bond.bo ?? reading.graph.defaults?.bond?.bo, aromatic: aromatic.has(i)
  }]));
  check(result.size === graph.bonds.length);
  return result;
}

/**
 * Read the original text with just the B/Al arrows marked by zero-valence bonds. The input
 * cannot contain a query bond. This gives the sanitized H count before shifting, even for bare
 * B (three H) and a pyridine n (none). Metal arrows keep their native RDKit direction.
 */
async function sourceReading(text: string, parsed: ReturnType<typeof parseText>, engines: DativeClipboardEngines) {
  const { atoms, offsets, arrows, graph } = parsed;
  const changes = arrows.filter(a => a.shift).map(({ donor, acceptor }) => ({
    start: offsets[Math.max(donor, acceptor)]! - 2, length: 2, value: "~"
  }));
  const sourceText = edited(text, changes);
  const source = await engines.inspect("smiles", sourceText);
  const original = states(source);
  check(atoms.length === original.length);
  atoms.forEach((atom, i) => {
    const actual = original[i]!;
    check(actual.z === atomicNumberForElementSymbol(atom.element) && actual.chg === atom.formalCharge &&
      actual.isotope === atom.isotope && (atom.hydrogens === undefined || atom.hydrogens === actual.impHs));
    check(!!atom.stereo === (actual.stereo === "cw" || actual.stereo === "ccw"));
  });
  const bonds = edges(source);
  check(bonds.size === graph.bonds.length);
  const ends = new Set(arrows.flatMap(a => [a.donor, a.acceptor]));
  const directed = new Set(graph.bonds.filter(b => b.symbol === "/" || b.symbol === "\\").flatMap(b => [b.a, b.b]));
  for (const { a, b, symbol } of graph.bonds) {
    const read = bonds.get(edge(a, b));
    check(read);
    if (read.order === 2 && !read.aromatic) check(!ends.has(a) && !ends.has(b));
    if (symbol === "=" && directed.has(a) && directed.has(b)) check(read.stereo === "cis" || read.stereo === "trans");
    if (arrowSymbol.test(symbol)) {
      const link = arrows.find(l => edge(l.donor, l.acceptor) === edge(a, b))!;
      check(link.shift ? read.order === 0 : read.order === 17 && read.atoms[0] === link.donor);
    } else {
      check(read.order === (symbol === "=" ? 2 : symbol === "#" ? 3 : 1) ||
        (read.aromatic && (symbol === "=" || symbol === "" || symbol === "-")));
    }
    if (symbol === "/" || symbol === "\\") {
      check([...bonds.values()].some(bond => (bond.stereo === "cis" || bond.stereo === "trans") &&
        bond.atoms.some(i => i === a || i === b)));
    }
  }
  // Private layout spelling only. No original charge is removed: both ends were neutral.
  for (const { donor, acceptor, shift } of arrows) {
    if (!shift) continue;
    for (const index of [donor, acceptor]) {
      const token = graph.atoms[index]!;
      const symbol = token.startsWith("[") ? token.slice(1, -1) : token;
      const h = original[index]!.impHs!;
      const implicit = !token.startsWith("[") && h ? "H" + (h === 1 ? "" : h) : "";
      changes.push({ start: offsets[index]!, length: token.length,
        value: "[" + symbol + implicit + (index === donor ? "+]" : "-]") });
    }
  }
  const layout = edited(text, changes.map(e => e.value === "~" ? { ...e, value: "-" } : e));
  return { source, sourceText, layout };
}

/** Inverse of the private shift, at RDKit's actual output positions, including symmetric ends. */
function arrowText(read: Reading, arrows: Arrow[]) {
  const { canonicalSmiles: text, atomOrder } = read;
  const graph = smilesGraph(text);
  check(graph.atoms.length === atomOrder.length);
  const offsets = atomOffsets(text, graph.atoms);
  const changes: Edit[] = [];
  for (const link of arrows) {
    if (!link.shift) continue;
    const donor = atomOrder.indexOf(link.donor), acceptor = atomOrder.indexOf(link.acceptor);
    const a = Math.min(donor, acceptor), b = Math.max(donor, acceptor);
    const bond = graph.bonds.find(candidate => candidate.a === a && candidate.b === b);
    check(bond && !bond.ring && (bond.symbol === "-" || bond.symbol === ""));
    changes.push({ start: offsets[b]! - bond.symbol.length, length: bond.symbol.length, value: a === donor ? "->" : "<-" });
    for (const i of [donor, acceptor]) {
      const token = graph.atoms[i]!;
      check(token.endsWith(i === donor ? "+]" : "-]"));
      changes.push({ start: offsets[i]! + token.length - 2, length: 1, value: "" });
    }
  }
  return edited(text, changes);
}

function drawingGraph(drawn: MoleculeObject) {
  check(drawn.atoms.length <= maxAtoms && !drawn.superatoms.length && !drawn.rGroups.length &&
    !moleculeSourceHasAtomMaps(drawn) && !moleculeRadicalCount(drawn.atoms, drawn.bonds));
  const labels = expandNativeMoleculeLabelGroups(drawn);
  check(!labels.expansions.length && !labels.placeholderAtoms.size);
  // A typed NH3 or BH3 supplies its own H count. Keep that count even if the
  // charge-shifted form would infer something different.
  const mol = { ...drawn, atoms: drawn.atoms.map(atom => {
    check(!atom.labelAsGroup && !atom.schemeAbbreviation);
    if (!atom.labelLiteral && atomicNumberForElementSymbol(atom.element)) return atom;
    const spelled = nativeSingleHeavyElementLabelValence(atom.element);
    check(spelled && atom.hydrogenCount === undefined && /^(?:H\d*)?[A-Z][a-z]?(?:H\d*)?$/.test(atom.element));
    return { ...atom, element: spelled.element, labelLiteral: false, hydrogenCount: spelled.hydrogens };
  }) };
  const resolution = nativeBondOrderResolution(mol.atoms, mol.bonds);
  check(!resolution.unresolvedAromaticBondCount && !resolution.nonRingAromaticBondCount &&
    !resolution.guessedHydrogenAtomIds.size);
  const index = new Map(mol.atoms.map((a, i) => [a.id, i]));
  const hydrogens = mol.atoms.map(atom => {
    check(atom.element !== "H");
    const h = atomDrawnHydrogenCount(atom, mol.bonds, mol.atoms, resolution);
    check(h !== undefined && (atom.hydrogenCount === undefined || atom.hydrogenCount === h));
    return h;
  });
  const dative = mol.bonds.filter(isDativeBond);
  const arrows = arrowsFor(mol.atoms, dative.map(bond => {
    const { donorAtomId, acceptorAtomId } = v3000DativeBondEnds(mol, bond, { kekuleBondOrders: resolution.kekuleOrders });
    return [index.get(donorAtomId)!, index.get(acceptorAtomId)!];
  }));
  const ends = new Set(arrows.flatMap(a => [a.donor, a.acceptor]));
  const shiftsByAtom = new Map<number, number>();
  const replace = new Set<string>();
  arrows.forEach(({ donor, acceptor, shift }, i) => {
    if (!shift) return;
    shiftsByAtom.set(donor, 1);
    shiftsByAtom.set(acceptor, -1);
    replace.add(dative[i]!.id);
  });
  const centers = new Set<number>();
  const alkenes = new Set<string>();
  const bridges = bridgeBondIndices(mol.bonds, (i, id) => {
    const b = mol.bonds[i]!;
    return b.fromAtomId === id ? b.toAtomId : b.fromAtomId;
  }, b => !isDativeBond(b));
  for (const [i, bond] of mol.bonds.entries()) {
    const style = bond.display?.bondStyle;
    check(bond.order !== "unknown" && bond.order !== "hydrogen" && style !== "wavy");
    if (bond.order === "double" && bridges.has(i)) {
      check(!ends.has(index.get(bond.fromAtomId)!) && !ends.has(index.get(bond.toAtomId)!));
      // Both substituents are drawn. A reader that lost this geometry must not certify
      // its own unassigned SMILES just because the second reading is unassigned too.
      if (bond.stereo !== "either" && [bond.fromAtomId, bond.toAtomId].every(id =>
        resolution.bondsByAtom.get(id)?.some(other => other.id !== bond.id && !isDativeBond(other)))) {
        alkenes.add(bond.id);
      }
    }
    if (style === "wedge" || style === "hashed") {
      const center = index.get(bond.fromAtomId)!;
      check(!ends.has(center));
      centers.add(center);
    }
  }
  return { mol, arrows, hydrogens, shiftsByAtom, replace, index, ends, centers, alkenes, resolution };
}

type Drawing = ReturnType<typeof drawingGraph>;

/**
 * Prove a particular bijection atom by atom. The worker keeps input order on paste. On copy
 * we also check the writer's traversal, which is a witness even when ranks tie. A Kekulé ring
 * may change its alternating pattern, but a dative edge must match in kind AND direction.
 */
function checkDrawing(drawing: Drawing, read: Reading, shifted: boolean, order?: number[]) {
  const { mol, hydrogens, shiftsByAtom, arrows, index, ends, centers, resolution } = drawing;
  const atoms = states(read);
  check(atoms.length === mol.atoms.length);
  const position = (i: number) => order ? order.indexOf(i) : i;
  mol.atoms.forEach((atom, i) => {
    const actual = atoms[position(i)]!;
    check(actual.z === atomicNumberForElementSymbol(atom.element) && actual.isotope === (atom.isotope ?? 0) &&
      actual.chg === atom.formalCharge + (shifted ? shiftsByAtom.get(i) ?? 0 : 0) &&
      actual.impHs === hydrogens[i] && centers.has(i) === (actual.stereo === "cw" || actual.stereo === "ccw"));
  });
  const bonds = edges(read);
  check(bonds.size === mol.bonds.length);
  for (const bond of resolution.bonds) {
    const a = index.get(bond.fromAtomId)!, b = index.get(bond.toAtomId)!;
    const actual = bonds.get(edge(position(a), position(b)));
    check(actual);
    if (isDativeBond(bond)) {
      const link = arrows.find(l => edge(l.donor, l.acceptor) === edge(a, b))!;
      check(link.shift ? actual.order === (shifted ? 1 : 0) && !actual.aromatic
        : actual.order === 17 && actual.atoms[0] === position(link.donor));
    } else {
      const expected = bond.order === "double" ? 2 : bond.order === "triple" ? 3 : 1;
      check(actual.order === expected || (actual.aromatic && expected <= 2));
      if (drawing.alkenes.has(bond.id)) check(actual.stereo === "cis" || actual.stereo === "trans");
      if (actual.stereo === "cis" || actual.stereo === "trans") check(!ends.has(a) && !ends.has(b));
      if (expected === 2 && !actual.aromatic && (ends.has(a) || ends.has(b))) check(bond.stereo === "either");
    }
  }
}

function molfile(mol: MoleculeObject) {
  return moleculeToMolfileV3000(mol, { fromDocFrame: true, unknownBondOrders: "refuse",
    kekuleBondOrders: nativeBondOrderResolution(mol.atoms, mol.bonds).kekuleOrders }).contents;
}

async function inspectDrawing(drawing: Drawing, engines: DativeClipboardEngines) {
  const { mol, shiftsByAtom, replace } = drawing;
  const value = molfile({ ...mol,
    atoms: mol.atoms.map((a, i) => shiftsByAtom.has(i) ? { ...a, formalCharge: shiftsByAtom.get(i)! } : a),
    bonds: mol.bonds.map(b => replace.has(b.id) ? { ...b, display: undefined } : b)
  });
  const read = await engines.inspect("molfile", value);
  checkDrawing(drawing, read, true);
  return read;
}

/** The very same placement and verification is required before releasing a copy. */
export async function readDativeClipboardSmiles(
  document: ChemDraftDocument, point: PagePoint, text: string, engines: DativeClipboardEngines
) {
  const parsed = parseText(text);
  const { source, sourceText, layout } = await sourceReading(text, parsed, engines);
  const shifted = layout === text ? source : await engines.inspect("smiles", layout);
  const { depiction, warnings } = await engines.depict(layout);
  const built = createSmilesMolecule(document, point, depiction, text, undefined, { openUnspecifiedDoubleBonds: true });
  const atoms = [...built.atoms];
  const bonds = [...built.bonds];
  for (const { donor, acceptor, shift } of parsed.arrows) {
    if (shift) {
      check(atoms[donor]!.formalCharge === 1 && atoms[acceptor]!.formalCharge === -1);
      atoms[donor] = { ...atoms[donor]!, formalCharge: 0 };
      atoms[acceptor] = { ...atoms[acceptor]!, formalCharge: 0 };
    }
    const fromAtomId = atoms[donor]!.id, toAtomId = atoms[acceptor]!.id;
    const index = bonds.findIndex(b => b.fromAtomId === fromAtomId && b.toAtomId === toAtomId ||
      b.fromAtomId === toAtomId && b.toAtomId === fromAtomId);
    const bond = bonds[index];
    check(bond && bond.order === "single" && !bond.display?.bondStyle && !bond.stereo);
    bonds[index] = { ...bond, fromAtomId, toAtomId, display: { bondStyle: "dashed", dativeArrow: true } };
  }
  const molecule: MoleculeObject = { ...built, atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds),
    structure: molfile({ ...built, atoms, bonds }), structureFormat: "molfile-v3000" };
  const drawing = drawingGraph(molecule);
  checkDrawing(drawing, source, false);
  checkDrawing(drawing, shifted, true);
  const placed = await inspectDrawing(drawing, engines);
  check(placed.canonicalSmiles === shifted.canonicalSmiles);
  // Canonicalize again with the B/Al arrows uniquely marked as zero-valence bonds.
  // Their elements determine the direction. This distinguishes an ordinary ion pair from
  // an arrow even when two sites in the shifted isomeric graph have the same rank.
  if (drawing.replace.size) {
    const restored = arrowText(placed, drawing.arrows);
    const marked = await sourceReading(restored, parseText(restored), engines);
    check(marked.source.canonicalSmiles === source.canonicalSmiles);
  }
  return { molecule, warnings, source, sourceText, shifted };
}

// Use the canvas CIP perceiver on the live drawing, independent of the shifted V3000 writer.
async function drawnStereo(mol: MoleculeObject, engines: DativeClipboardEngines) {
  const { molfile } = liveStereoPerceptionMolfile(mol);
  const { centers, doubles } = await engines.perceiveStereo(molfile);
  const atoms = new Map<number, string>();
  const bonds = new Map<string, string>();
  centers.forEach(({ descriptor }, i) => {
    if (descriptor !== "unspecified") atoms.set(i, descriptor);
  });
  const index = new Map(mol.atoms.map((atom, i) => [atom.id, i]));
  const specified = new Set(mol.bonds.filter(b => b.order === "double" && b.stereo !== "either")
    .map(b => edge(index.get(b.fromAtomId)!, index.get(b.toAtomId)!)));
  function recordDoubles(entries: typeof doubles) {
    for (const { from, to, descriptor } of entries) {
      const key = edge(from, to);
      if (descriptor !== "unspecified" && specified.has(key) && !bonds.has(key)) bonds.set(key, descriptor);
    }
  }
  recordDoubles(doubles);
  // The V2000 perceiver sees an ordinary single bond at the arrow. Recover E/Z
  // hidden by a resulting small ring using just the covalent bonds in the drawing.
  if (bonds.size < specified.size) {
    const covalent = { ...mol, bonds: mol.bonds.filter(b => !isDativeBond(b)) };
    recordDoubles((await engines.perceiveStereo(liveStereoPerceptionMolfile(covalent).molfile)).doubles);
  }
  return { atoms, bonds };
}

// RDKit tags refer to the text's token order. Match sites, not counts or sorted descriptors.
function stereoDifferences(drawn: Awaited<ReturnType<typeof drawnStereo>>, tags: StereoTags, order: number[]) {
  const atoms = new Map((tags.CIP_atoms ?? []).filter(([, tag]) => tag !== "(?)")
    .map(([i, tag]) => [order[i]!, tag]));
  const bonds = new Map((tags.CIP_bonds ?? []).filter(([, , tag]) => tag !== "(?)")
    .map(([a, b, tag]) => [edge(order[a]!, order[b]!), tag]));
  const differences: string[] = [];
  for (const [i, descriptor] of drawn.atoms) {
    if (atoms.get(i) !== `(${descriptor})`) differences.push(`R/S at atom ${i + 1} (${descriptor})`);
  }
  for (const [key, descriptor] of drawn.bonds) {
    if (bonds.get(key) !== `(${descriptor})`) {
      const [a, b] = key.split(":").map(Number);
      differences.push(`E/Z at bond ${a! + 1}–${b! + 1} (${descriptor})`);
    }
  }
  if (atoms.size > drawn.atoms.size || bonds.size > drawn.bonds.size) differences.push("additional stereo assignments");
  return differences;
}

export async function writeDativeClipboardSmiles(mol: MoleculeObject, engines: DativeClipboardEngines) {
  mol = moleculeBeforeTilt(mol);
  const drawing = drawingGraph(mol);
  const read = await inspectDrawing(drawing, engines);
  const text = arrowText(read, drawing.arrows);
  const paste = await readDativeClipboardSmiles(createEmptyDocument(), { x: 200, y: 200 }, text, engines);
  checkDrawing(drawing, paste.source, false, read.atomOrder);
  check(paste.shifted.canonicalSmiles === read.canonicalSmiles);
  if (drawing.centers.size || mol.bonds.some(b => b.order === "double" && b.stereo !== "either")) {
    const stereo = await drawnStereo(mol, engines);
    for (const i of drawing.centers) check(stereo.atoms.has(i));
    for (const bond of mol.bonds) {
      if (drawing.alkenes.has(bond.id)) {
        check(stereo.bonds.has(edge(drawing.index.get(bond.fromAtomId)!, drawing.index.get(bond.toAtomId)!)));
      }
    }
    check(!stereoDifferences(stereo, await engines.stereoTags(paste.sourceText), read.atomOrder).length);
  }
  return { text, warn: drawing.replace.size > 0 };
}

// Without a reparse, predict only the bare atoms whose implicit H can change when
// the arrow is flattened. Bracket atoms already spell their H count explicitly.
function nativeHydrogenWarnings(mol: MoleculeObject, text: string, warnings: ExportWarning[]) {
  const order: string[] = [];
  if (nativeSingleBondGraphSmiles(mol.atoms, mol.bonds, undefined, order) !== text) return;
  const tokens = smilesGraph(text).atoms;
  if (tokens.length !== order.length) return;
  const bare = new Set(order.filter((_, i) => !tokens[i]!.startsWith("[")));
  const expanded = expandNativeMoleculeLabelGroups(chemicalMolecule(mol)).molecule;
  const { atoms, bonds } = expanded;
  const ends = new Set(bonds.filter(isDativeBond).flatMap(b => [b.fromAtomId, b.toAtomId]));
  const resolution = nativeBondOrderResolution(atoms, bonds);
  const flattened = bonds.map(b => isDativeBond(b) ? { ...b, display: undefined } : b);
  const flatResolution = nativeBondOrderResolution(atoms, flattened);
  for (const atom of atoms) {
    if (!ends.has(atom.id) || !bare.has(atom.id)) continue;
    const before = atomDrawnHydrogenCount(atom, bonds, atoms, resolution);
    const after = atomImplicitHydrogenCount(atom, flattened, atoms, flatResolution);
    if (before === undefined || after === undefined) continue;
    const warning = smilesHydrogenWarning(mol, atom, resolution, before, { predictedImplicit: after });
    if (warning) warnings.push(warning);
  }
}

/** Preserve the ordinary export route and diagnostics. Its V2000 reader can itself promote
 * an ordinary metal bond to an arrow. Neither that nor an old stored arrow is a verified copy. */
export async function plainDativeClipboardFallback(
  mol: MoleculeObject, index: number, warnings: ExportWarning[], compute?: ComputeStructureIdentifiers,
  engines?: DativeClipboardEngines
) {
  warnings.push(...writtenBeforeTiltWarnings(mol, index + 1));
  mol = moleculeBeforeTilt(mol);
  let written: Awaited<ReturnType<ComputeStructureIdentifiers>>;
  let reparsed = false;
  const plain: ComputeStructureIdentifiers | undefined = compute && (async (value, options) => {
    const ids = await compute(value, options);
    if (ids?.smiles && arrowSymbol.test(ids.smiles)) return undefined;
    if (ids?.smiles && value.includes("V2000")) written = ids;
    if (ids?.smilesAtomOrder && ids.smilesAtomStates) reparsed = true;
    return ids;
  });
  const unstored = mol.structureFormat === "smiles" && arrowSymbol.test(mol.structure) ? { ...mol, structure: "" } : mol;
  const start = warnings.length;
  const text = await moleculeSmiles(unstored, index, warnings, plain);
  if (!mol.bonds.some(isDativeBond)) return text;
  // moleculeSmiles already compared every atom if the engine returned states,
  // including a successful reparse of the native writer's radical spelling.
  if (!written && !reparsed) nativeHydrogenWarnings(mol, text, warnings);
  const dropped = warnings.slice(start).find(w => w.code === "export.smiles_stereo_dropped");
  if (dropped) {
    if (compute) dropped.message = dropped.message.replace("the structure engine was unavailable",
      "the structure engine could not write this molecule");
    return text;
  }
  if (!mol.bonds.some(b => b.display?.bondStyle === "wedge" || b.display?.bondStyle === "hashed" ||
      (b.order === "double" && b.stereo !== "either"))) return text;
  try {
    check(engines);
    const stereo = await drawnStereo(mol, engines);
    if (!stereo.atoms.size && !stereo.bonds.size) return text;
    check(written?.smilesAtomOrder);
    const differences = stereoDifferences(stereo, await engines.stereoTags(text), written.smilesAtomOrder);
    if (differences.length) warnings.push({
      code: "export.smiles_stereo_dropped", severity: "warning", objectId: mol.id,
      message: `Plain-bond SMILES differs from the stereochemistry of molecule ${index + 1} at ${differences.join(", ")}.`
    });
  } catch {
    warnings.push({ code: "export.smiles_stereo_unverified", severity: "warning", objectId: mol.id,
      message: `R/S and E/Z stereochemistry could not be verified in plain-bond SMILES for molecule ${index + 1}.` });
  }
  return text;
}
