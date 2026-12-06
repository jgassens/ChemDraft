// Atom-map numbers (reaction mapping classes) have no native atom field yet. Pasted SMILES lose
// them up front (`stripSmilesAtomMaps`), so the drawing and its identity check agree; a molecule
// whose stored source structure still carries them (a file saved by an older build, a pasted
// MOL/RXN block) is reported on open and on every export that drops them.

import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import {
  detectMolfileFormat, locateV2000CountsLine, locateV3000CountsLine, normalizeClipboardMolfileText, readQuotedV3000AtomType,
  readV2000AtomLine, readV3000Record
} from "@chemdraft/clipboard-adapter";
import type { ExportWarning } from "@chemdraft/export-engine";

/** A bracket atom's class: `[CH3:1]`. Bracket atoms contain no other colon or whitespace. */
const SMILES_ATOM_CLASS = /\[([^[\]:\s]*):(\d+)\]/g;

/** The SMILES token: a CXSMILES extension or name after whitespace is not touched. */
function smilesHead(smiles: string): { leading: string; head: string; rest: string } {
  const match = /^(\s*)(\S*)([\s\S]*)$/.exec(smiles)!;
  return { leading: match[1]!, head: match[2]!, rest: match[3]! };
}

/**
 * The nonzero atom-map numbers of a SMILES, in input order (class 0 means unmapped).
 * `drawn` is the molecule the SMILES belongs to: ChemDraft writes a drawn R2 as `[*:2]`, so a
 * dummy-atom class is that label, not a map, but only when that reading is unambiguous: the SMILES
 * has no unmapped dummy atom, its `[*:n]` is the only dummy numbered n, and the drawing has exactly
 * one atom labelled Rn, with the same neighbours. Anything else is a map (a missed map is lost data;
 * an extra notice is only noise).
 */
export function smilesAtomMapNumbers(smiles: string, drawn?: DrawnAtoms): number[] {
  const { head } = smilesHead(smiles);
  const maps = [...head.matchAll(SMILES_ATOM_CLASS)].flatMap(match => Number(match[2]) > 0 ? [Number(match[2])] : []);
  // Reading with the drawing only ever excuses maps, so text without any needs no graph.
  if (!drawn || maps.length === 0) return maps;
  const drawnLabels: DrawnAtoms = drawn;
  const graph = smilesGraph(head);
  const classes = graph.atoms.map(token => {
    const match = /^\[([^[\]:\s]*):(\d+)\]$/.exec(token);
    return match ? Number(match[2]) : 0;
  });
  const dummies = graph.atoms.flatMap((token, index) => smilesAtomSymbol(token) === "*" ? [classes[index]!] : []);
  const ambiguous = dummies.includes(0);
  return graph.atoms.flatMap((token, index) => {
    const value = classes[index]!;
    if (value <= 0) return [];
    // `[*:n]`, with the charge ChemDraft's writer may add (`[*+:n]`), and nothing else.
    if (!ambiguous && /^\[\*[+-]*\d*:\d+\]$/.test(token) && dummies.filter(number => number === value).length === 1) {
      const labels = drawnLabels.filter(atom => atom.element.trim() === `R${value}`);
      const neighbours = graph.neighbours(index).map(smilesAtomSymbol).filter(symbol => symbol !== "H").sort();
      if (labels.length === 1 && sameList(labels[0]!.neighbours, neighbours)) return [];
    }
    return [value];
  });
}

/**
 * Remove each bracket atom's `:n` class and nothing else: isotopes, chirality, H counts, charges,
 * ring closures and bond symbols stay byte for byte. The bracket itself stays, so `[C:2]` keeps
 * its stated zero hydrogens as `[C]`. Input without classes is returned unchanged (same string).
 * `removed` counts the nonzero maps dropped; a class 0 is unmapped and is not counted, but it is
 * still removed, so compare the returned text with the input to learn whether anything changed
 * (a class 0 can still decide whether a centre is stereogenic).
 */
export function stripSmilesAtomMaps(smiles: string): { smiles: string; removed: number } {
  const { leading, head, rest } = smilesHead(smiles);
  let removed = 0;
  const stripped = head.replace(SMILES_ATOM_CLASS, (_match, atom: string, map: string) => {
    if (Number(map) > 0) removed += 1;
    return `[${atom}]`;
  });
  return stripped === head ? { smiles, removed: 0 } : { smiles: `${leading}${stripped}${rest}`, removed };
}

const blankLine = (line: string) => line.trim() === "";

/** Blank lines before the header. The V2000 reading allows them; RDKit reads them as the header. */
function leadingBlankLines(lines: readonly string[]): number {
  let count = 0;
  while (count < lines.length && blankLine(lines[count]!)) count += 1;
  return count;
}

/**
 * Whether the counts line at `countsIndex` follows ChemDraft's own writer's header (`chem-core`
 * molfile.ts): exactly a blank title, the "  ChemDraft" program line and a blank comment, at the
 * top of the text. Any other header (a title, a line before it) is not ChemDraft's output.
 */
const chemDraftHeader = (lines: readonly string[], countsIndex: number) => countsIndex === 3 &&
  blankLine(lines[0]!) && /^ {2}ChemDraft\s*$/.test(lines[1]!) && blankLine(lines[2]!);

/** V2000 `M  RGP` entries: atom number → R-group number. */
function v2000RGroupNumbers(lines: readonly string[]): Map<number, number> {
  const rgroups = new Map<number, number>();
  for (const line of lines) {
    if (!line.startsWith("M  RGP")) continue;
    const fields = line.slice(9).trim().split(/\s+/).map(Number);
    for (let index = 0; index + 1 < fields.length; index += 2) rgroups.set(fields[index]!, fields[index + 1]!);
  }
  return rgroups;
}

/**
 * Whether atom `atomNumber` (1-based) is ChemDraft's own spelling of a drawn R-group, so its map
 * column holds that R number, not a map. Only in a molfile with ChemDraft's own header, and
 * only tied to that very atom: an `R#` whose own `M  RGP` / `RGROUPS=` number is the map, or a `*`
 * with no R-group entry whose drawn atom at the same position (`drawn`, the molecule's atoms in the
 * order ChemDraft writes them) is labelled R<map>. A `*` with nothing tying it to a drawn Rn is a map.
 */
function ownRGroupAtom(
  ownWriter: boolean, symbol: string, map: number, rgroup: number | undefined, atomNumber: number, drawn: DrawnAtoms | undefined
): boolean {
  if (!ownWriter) return false;
  if (symbol === "R#") return rgroup === map;
  return symbol === "*" && rgroup === undefined && drawn?.[atomNumber - 1]?.element.trim() === `R${map}`;
}

/**
 * The nonzero atom-atom-mapping numbers of a molfile's atoms (V2000 `mmm` column, V3000 positional
 * aamap or `AAMAP=`). The clipboard structure reader decides the format.
 * A V3000 atom keeps the positional map when it is nonzero (as RDKit reads
 * it) and the `AAMAP=` keyword (spaces allowed around "=") otherwise, so neither can hide the other.
 * The one exception is ChemDraft's own R-group encoding (`ownRGroupAtom`), and only in the
 * positional field. `drawn` is the molecule the molfile belongs to, when there is one.
 */
export function molfileAtomMapNumbers(molfile: string, drawn?: DrawnAtoms): number[] {
  const text = normalizeClipboardMolfileText(molfile);
  const lines = text.split("\n");
  if (detectMolfileFormat(text) === "molfile-v3000") return v3000AtomMapNumbers(lines, drawn);
  const counts = locateV2000CountsLine(lines);
  if (!counts || counts.error !== undefined) return [];
  const ownWriter = chemDraftHeader(lines, counts.index);
  const atomLines = lines.slice(counts.index + 1, counts.index + 1 + counts.atomCount);
  const rgroups = ownWriter ? v2000RGroupNumbers(lines.slice(counts.index + 1 + counts.atomCount)) : new Map<number, number>();
  return atomLines.flatMap((line, index) => {
    const atom = readV2000AtomLine(line);
    if (!atom?.mapField || !/^\d+$/.test(atom.mapField)) return [];
    const map = Number(atom.mapField);
    if (map <= 0 || ownRGroupAtom(ownWriter, atom.element, map, rgroups.get(index + 1), index + 1, drawn)) return [];
    return [map];
  });
}

/** A V3000 integer field as RDKit reads it: an optional sign, then digits. Anything else is 0. */
const v3000Integer = (text: string | undefined) => /^[+-]?\d+$/.test(text ?? "") ? Number(text) : 0;

function v3000AtomMapNumbers(lines: readonly string[], drawn: DrawnAtoms | undefined): number[] {
  const { begin, countsIndex } = locateV3000CountsLine(lines);
  // For a block missing its counts line, retain the tolerant scan past the three header lines.
  const start = begin >= 0 ? begin : leadingBlankLines(lines) + 3;
  const ownWriter = chemDraftHeader(lines, countsIndex);
  const atoms: { id: string; symbol: string; value: number; native: boolean; keyword: boolean; rgroup: number | undefined }[] = [];
  let inAtoms = false;
  let pending = "";
  for (const raw of lines.slice(start)) {
    // The text after "M  V30 ", as RDKit reads it; the clipboard reader's own record definition, so
    // an indented record is read here exactly as the paste reads it. A line ending in "-" continues
    // on the next M  V30 line: the "-" is dropped and the next line's text appended whole, so a
    // leading space there still separates two fields ("0-" then " +1" is "0 +1").
    const record = readV3000Record(raw);
    if (record === null) continue;
    const joined = pending + record;
    if (joined.trimEnd().endsWith("-")) { pending = joined.trimEnd().slice(0, -1); continue; }
    const line = joined.trim();
    pending = "";
    if (/^BEGIN\s+ATOM\b/.test(line)) { inAtoms = true; continue; }
    if (/^END\s+ATOM\b/.test(line)) { inAtoms = false; continue; }
    if (!inAtoms) continue;
    // index type x y z aamap [key=value ...]
    const fields = line.split(/\s+/);
    const quoted = fields[1]?.startsWith('"') ? readQuotedV3000AtomType(line) : undefined;
    const tail = quoted ? quoted.rest.trim().split(/\s+/) : fields.slice(2);
    const positional = v3000Integer(tail[3]);
    const properties = quoted?.rest ?? line;
    const keywordText = /(?:^|\s)AAMAP\s*=\s*([+-]?\d+)(?=\s|$)/i.exec(properties)?.[1];
    const rgroupText = /\bRGROUPS\s*=\s*\(\s*1\s+(\d+)\s*\)/i.exec(properties)?.[1];
    atoms.push({
      id: fields[0] ?? "", symbol: quoted?.type ?? fields[1] ?? "", value: positional > 0 ? positional : v3000Integer(keywordText),
      // ChemDraft writes the R-group number bare: no sign, no leading zeros ("+1" and "01" are not its).
      native: positional > 0 && tail[3] === String(positional),
      keyword: keywordText !== undefined, rgroup: rgroupText !== undefined ? Number(rgroupText) : undefined
    });
  }
  // ChemDraft writes atom IDs 1..n in drawn order. Any other numbering (reordered records, a second
  // CTAB) leaves the drawn atom of a record ambiguous, so no map is excused as an R-group label.
  const ordered = atoms.every((atom, index) => atom.id === String(index + 1));
  return atoms.flatMap((atom, index) => {
    if (atom.value <= 0) return [];
    const own = ordered && atom.native && !atom.keyword && ownRGroupAtom(ownWriter, atom.symbol, atom.value, atom.rgroup, index + 1, drawn);
    return own ? [] : [atom.value];
  });
}

/** A drawn atom of the molecule a stored source belongs to: its label and its neighbours' symbols. */
export interface DrawnAtom { element: string; neighbours: string[] }
export type DrawnAtoms = readonly DrawnAtom[];

/** One symbol per drawn label for comparison with SMILES atoms: "*" for R labels, else its leading element. */
function drawnAtomSymbol(label: string): string {
  const trimmed = label.trim();
  if (/^(?:R\d*|R#|\*)$/.test(trimmed)) return "*";
  return /^[A-Z][a-z]?/.exec(trimmed)?.[0] ?? trimmed;
}

/** The molecule's drawn atoms, in order, each with its drawn neighbours' symbols (hydrogens left out). */
export function drawnAtoms(molecule: Partial<Pick<MoleculeObject, "atoms" | "bonds">>): DrawnAtom[] {
  const atoms = molecule.atoms ?? [];
  const symbols = new Map(atoms.map(atom => [atom.id, drawnAtomSymbol(atom.element)]));
  // One pass over the bonds (O(atoms + bonds)), not one per atom.
  const neighbours = new Map<string, string[]>();
  const add = (atomId: string, otherId: string) => {
    const symbol = symbols.get(otherId);
    if (symbol === undefined || symbol === "H") return;
    const list = neighbours.get(atomId);
    if (list) list.push(symbol); else neighbours.set(atomId, [symbol]);
  };
  for (const bond of molecule.bonds ?? []) {
    add(bond.fromAtomId, bond.toAtomId);
    add(bond.toAtomId, bond.fromAtomId);
  }
  return atoms.map(atom => ({ element: atom.element, neighbours: [...(neighbours.get(atom.id) ?? [])].sort() }));
}

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

type AtomMapSource = Pick<MoleculeObject, "structureFormat" | "structure"> &
  Partial<Pick<MoleculeObject, "atoms" | "bonds" | "compatibility">>;

/**
 * Whether a molecule's stored source carries atom-map numbers ChemDraft does not keep: its source
 * structure, or the SMILES it was made from (`compatibility.unknown.smiles`). ChemDraft's own
 * spelling of a drawn Rn label is that label, not a map, only on the very atom that is the label.
 * Each text is first read without the drawing, which can only find more maps, so a source with
 * none (the common case) returns before the drawing is looked at.
 */
export function moleculeSourceHasAtomMaps(molecule: AtomMapSource): boolean {
  let drawn: DrawnAtoms | undefined;
  const drawing = () => drawn ??= molecule.atoms ? drawnAtoms(molecule) : undefined;
  const mapped = (read: (text: string, drawn?: DrawnAtoms) => number[], text: unknown) =>
    typeof text === "string" && text.length > 0 && read(text).length > 0 && read(text, drawing()).length > 0;
  const { structure, structureFormat } = molecule;
  if (structureFormat === "smiles" && mapped(smilesAtomMapNumbers, structure)) return true;
  if ((structureFormat === "molfile-v2000" || structureFormat === "molfile-v3000") && mapped(molfileAtomMapNumbers, structure)) return true;
  return mapped(smilesAtomMapNumbers, molecule.compatibility?.unknown?.smiles);
}

export const ATOM_MAPS_DROPPED_EXPORT_CODE = "export.atom_maps_dropped";
export const ATOM_MAPS_NOT_KEPT_OPEN_CODE = "document.atom_maps_not_kept";

/** Add one `export.atom_maps_dropped` warning for `molecule` unless it has one already. */
export function pushAtomMapsDroppedWarning(
  warnings: ExportWarning[], molecule: MoleculeObject, format: string
): void {
  if (!moleculeSourceHasAtomMaps(molecule)) return;
  if (warnings.some(warning => warning.code === ATOM_MAPS_DROPPED_EXPORT_CODE && warning.objectId === molecule.id)) return;
  warnings.push({
    code: ATOM_MAPS_DROPPED_EXPORT_CODE,
    message: atomMapsDroppedMessage(format),
    severity: "warning",
    objectId: molecule.id
  });
}

export function atomMapsDroppedMessage(format: string): string {
  return `Atom-map numbers stored with this structure were dropped from the ${format} export; ChemDraft does not keep them yet.`;
}

/** One open warning when any molecule of `document` stores a mapped source structure. */
export function atomMapsNotKeptOpenWarnings(
  document: ChemDraftDocument, source = "ChemDraft document"
): { code: string; message: string }[] {
  const mapped = document.pages.flatMap(page => page.objects)
    .filter((object): object is MoleculeObject => object.type === "molecule" && moleculeSourceHasAtomMaps(object));
  if (!mapped.length) return [];
  return [{
    code: ATOM_MAPS_NOT_KEPT_OPEN_CODE,
    message: `${source}: ${mapped.length === 1 ? "1 structure stores" : `${mapped.length} structures store`} atom-map numbers. ` +
      "ChemDraft does not keep atom maps yet; they will be dropped on export or when the structure is edited."
  }];
}

/** A SMILES token's atoms (their tokens, in order) and bonds (with the bond symbol, "" if none). */
function smilesGraph(head: string) {
  const bonds: { a: number; b: number; symbol: string }[] = [];
  const atoms: string[] = [];
  const branches: (number | undefined)[] = [];
  const rings = new Map<string, { atom: number; symbol: string }>();
  let current: number | undefined, symbol = "";
  const tokens = head.matchAll(/\[[^\]]+\]|Cl|Br|se|as|[BCNOPSFIbcnops*]|%\(\d+\)|%\d{2}|\d|[()./\\=#:~$-]/g);
  for (const [token] of tokens) {
    if (token === "(") branches.push(current);
    else if (token === ")") current = branches.pop();
    else if (token === ".") { current = undefined; symbol = ""; }
    else if (/^[/\\=#:~$-]$/.test(token)) symbol = token;
    else if (/^(?:\d|%)/.test(token)) {
      if (current === undefined) continue;
      const ring = rings.get(token);
      if (ring) {
        bonds.push({ a: ring.atom, b: current, symbol: symbol || ring.symbol });
        rings.delete(token);
      } else rings.set(token, { atom: current, symbol });
      symbol = "";
    } else {
      const atom = atoms.push(token) - 1;
      if (current !== undefined) bonds.push({ a: current, b: atom, symbol });
      current = atom;
      symbol = "";
    }
  }
  let adjacency: string[][] | undefined;
  const neighbours = (atom: number) => {
    if (!adjacency) {
      // Built once, on first use: O(atoms + bonds).
      adjacency = atoms.map(() => []);
      for (const bond of bonds) { adjacency[bond.a]!.push(atoms[bond.b]!); adjacency[bond.b]!.push(atoms[bond.a]!); }
    }
    return adjacency[atom]!;
  };
  return { atoms, bonds, neighbours };
}

/** A SMILES atom token's element symbol, capitalised ("c" → "C", "[nH]" → "N", "[13CH3:1]" → "C"), or "*". */
function smilesAtomSymbol(token: string): string {
  const symbol = token.startsWith("[") ? /^\[\d*(\*|[A-Za-z][a-z]?)/.exec(token)?.[1] ?? token : token;
  return symbol === "*" ? symbol : symbol[0]!.toUpperCase() + symbol.slice(1);
}

/**
 * Specified stereo elements of a SMILES: tetrahedral tags, and double bonds with a directional
 * bond on each end. Read on engine-canonical output, which writes only stereo the engine perceives.
 */
export function smilesStereoElementCounts(smiles: string): { tetrahedral: number; doubleBonds: number } {
  const { atoms, bonds } = smilesGraph(smilesHead(smiles).head);
  const tetrahedral = atoms.filter(token => token.startsWith("[") && token.includes("@")).length;
  const directed = (atom: number, except: (typeof bonds)[number]) => bonds.some(bond => bond !== except &&
    (bond.a === atom || bond.b === atom) && (bond.symbol === "/" || bond.symbol === "\\"));
  const doubleBonds = bonds.filter(bond => bond.symbol === "=" && directed(bond.a, bond) && directed(bond.b, bond)).length;
  return { tetrahedral, doubleBonds };
}

/**
 * What removing the maps did to the stereo the input specified, given engine-canonical SMILES of
 * the mapped input and of the stripped one. A map can make otherwise equivalent substituents
 * distinct (`[CH3:1][C@:2]([CH3:3])(F)Cl`); without it the centre is not stereogenic, so the
 * drawing (which follows the stripped SMILES) has no stereo there. Undefined when nothing changed.
 */
export function atomMapStereoLossMessage(mappedCanonical: string, strippedCanonical: string): string | undefined {
  const before = smilesStereoElementCounts(mappedCanonical), after = smilesStereoElementCounts(strippedCanonical);
  const centres = Math.max(0, before.tetrahedral - after.tetrahedral);
  const alkenes = Math.max(0, before.doubleBonds - after.doubleBonds);
  if (!centres && !alkenes) return undefined;
  const parts = [
    centres ? `${centres} stereocenter${centres === 1 ? "" : "s"}` : undefined,
    alkenes ? `${alkenes} double-bond E/Z assignment${alkenes === 1 ? "" : "s"}` : undefined
  ].filter(Boolean).join(" and ");
  return `Without atom-map numbers, ${parts} in the pasted SMILES ${centres + alkenes === 1 ? "is" : "are"} no longer stereogenic and ${centres + alkenes === 1 ? "was" : "were"} drawn without stereo`;
}

export const ATOM_MAPS_REMOVED_STATUS = "Atom-map numbers removed; ChemDraft does not keep them yet.";

/**
 * Said once when a write puts a structure with a mapped stored source into a document (a MOL/RXN
 * paste, a paste of copied ChemDraft objects, a plugin insert): the source keeps its maps, but no
 * native atom does.
 */
export const ATOM_MAPS_NOT_KEPT_NOTICE =
  "atom-map numbers are not kept yet; they will be dropped on export or when the structure is edited";

/**
 * Why a verified write (plugin insert or edit, assistant request) is refused when the structure it
 * would store carries atom-map numbers: verification compares the stored source with the drawn
 * atoms, which have no map field, so the two can never agree. Said instead of a generic mismatch.
 */
export const ATOM_MAPS_WRITE_REFUSAL_REASON = "the structure carries atom-map numbers, which ChemDraft does not keep yet";
