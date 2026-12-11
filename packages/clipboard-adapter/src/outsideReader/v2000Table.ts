// The V2000 connection table of the strict reader: the counts line, then atom and bond rows up to
// the terminator. Every column is read, warned by name or refused; property lines go to the
// caller's readProperties hook. Pure functions over the record's lines: no module state.
import { atomicNumberForElementSymbol, normalizeAtomIsotope } from "@chemdraft/chem-core";
import {
  applyRadicalCode,
  atomId,
  bondId,
  bondOrderFromMolfile,
  bondStyleFromV2000Stereo,
  chargeFromV2000AtomCode,
  invalidValenceWarning,
  mdlDefaultMass,
  readStatedHydrogens,
  type ClipboardTransferWarning,
  type ParsedClipboardAtom,
  type ParsedClipboardBond,
  type ParsedMolfileGraph,
  type StatedValence
} from "../index";
import { countNoun, outsideReaderIncomplete, readerIssue } from "./issues";
import { isV3000RecordLine, quoteLine, terminatorKind } from "./lines";
import { buildOutsideMolRecord, notMolfileIssue } from "./read";
import { checkAfterTerminator, scanCtab, terminatorRefusal } from "./record";
import { emptyFrameFacts, type FrameFacts, type OutsideCtab, type OutsideReadResult, type ReaderIssue } from "./result";

// ---------------------------------------------------------------------------------------------
// Shapes
//
// Owner ruling for 1.2.5: the counts line, atom rows and bond rows are read by the fixed V2000
// columns only. Shapes here decide which kind of record a line is; values are always read by
// columns. Whitespace-token layouts are refused, naming the line; reading them waits for 1.3.

const NUMBER_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const INTEGER_TEXT = /^[-+]?\d+$/;
/** A finite coordinate as written: a decimal number, optionally with an exponent. */
const COORDINATE_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const V2000_TAGGED = /\bV2000\s*$/i;
const V3000_TAGGED = /\bV3000\s*$/i;
const SHORT_COUNTS = /^\s*\d+(?:\s+\d+)*(?:\s+V2000)?\s*$/i;
/** Two whitespace-separated counts first: the token counts layout, recognized only to refuse it. */
const TOKEN_COUNTS = /^\s*(\d{1,3})\s+(\d{1,3})(?=\s|$)/;

function tokensOf(raw: string): string[] {
  const trimmed = raw.trim();
  return trimmed === "" ? [] : trimmed.split(/\s+/);
}

const isIntegerText = (text: string | undefined): text is string => text !== undefined && INTEGER_TEXT.test(text);
const isBlank = (raw: string | undefined): boolean => raw === undefined || raw.trim() === "";
const isTerminatorLike = (raw: string | undefined): boolean => raw !== undefined && terminatorKind(raw) !== undefined;

/** A tab anywhere but column 31 of an atom row moves every later column. */
function hasStrayTab(raw: string, allowed: number | undefined): boolean {
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === "\t" && index !== allowed) return true;
  }
  return false;
}

/**
 * A fixed-column atom row: no tab except at column 31, at least 34 characters (through the symbol
 * column), and numbers in columns 1-10 and 11-20. A line ending in V2000 never is one.
 */
export function isFixedAtomRow(raw: string | undefined): boolean {
  if (raw === undefined || V2000_TAGGED.test(raw) || hasStrayTab(raw, 30) || raw.length < 34) return false;
  return NUMBER_TEXT.test(raw.slice(0, 10).trim()) && NUMBER_TEXT.test(raw.slice(10, 20).trim());
}

function isPositiveIntegerColumn(text: string): boolean {
  const trimmed = text.trim();
  return INTEGER_TEXT.test(trimmed) && Number(trimmed) > 0;
}

/**
 * A fixed-column bond row: no tab, at least 9 characters (through the type column), and positive
 * integers in columns 1-3 and 4-6. A line ending in V2000 can have it; the undeclared-bond check
 * names such a line unless it starts a second table.
 */
function isFixedBondRow(raw: string | undefined): boolean {
  return raw !== undefined && !raw.includes("\t") && raw.length >= 9 &&
    isPositiveIntegerColumn(raw.slice(0, 3)) && isPositiveIntegerColumn(raw.slice(3, 6));
}

/** A V2000-tagged line followed by a fixed atom row: the counts line of a second table. */
function startsSecondTable(lines: readonly string[], index: number): boolean {
  return V2000_TAGGED.test(lines[index] ?? "") && isFixedAtomRow(lines[index + 1]);
}

/**
 * A bond row a table reads or fits outside its declared bond span: a fixed bond row, not a fixed
 * atom row, and not the counts line of a second table.
 */
function isBondRowAt(lines: readonly string[], index: number): boolean {
  const raw = lines[index];
  return isFixedBondRow(raw) && !isFixedAtomRow(raw) && !startsSecondTable(lines, index);
}

/** The kind of undeclared record a line after the declared rows is, if any. */
function undeclaredKind(lines: readonly string[], index: number, atoms: number): "atom" | "bond" | undefined {
  const raw = lines[index];
  if (isFixedAtomRow(raw)) return atoms > 0 ? "atom" : undefined;
  if (startsSecondTable(lines, index)) return undefined;
  return isFixedBondRow(raw) ? "bond" : undefined;
}

/**
 * A line in the declared atom span that is an atom slot, read by the fixed columns whatever its
 * shape: anything but a blank, terminator-like, `M  `, V2000- or V3000-tagged line, or a fixed bond
 * row (the declared atoms ran out).
 */
function isAtomSlot(raw: string | undefined): boolean {
  if (raw === undefined || isBlank(raw) || isTerminatorLike(raw) || raw.startsWith("M  ")) return false;
  if (isV2000PropertyLine(raw) || V2000_TAGGED.test(raw) || V3000_TAGGED.test(raw)) return false;
  return isFixedAtomRow(raw) || !isFixedBondRow(raw);
}

/** `M  ` (not `M  V30`, not a terminator), `A  `, `V  `, `G  ` or `S  SKP`. */
export function isV2000PropertyLine(raw: string | undefined): boolean {
  if (raw === undefined || isTerminatorLike(raw)) return false;
  if (raw.startsWith("M  ")) return !raw.startsWith("M  V30");
  return /^(?:A {2}|V {2}|G {2}|S {2}SKP)/.test(raw);
}

/** The refusal of a record line outside the fixed-column layout, naming its line. */
function notFixedColumnsIssue(index: number, row: { atom?: number; bond?: number } = {}): ReaderIssue {
  const n = index + 1;
  return readerIssue({
    code: "clipboard.v2000_not_fixed_columns",
    prefix: "",
    detail: `V2000 line ${n} is not in the fixed-column layout; ChemDraft 1.2.5 reads only that layout.`,
    line: n,
    ...row
  });
}

// ---------------------------------------------------------------------------------------------
// Counts locator
//
// Owner ruling for 1.2.5: the counts line stands at a fixed place, never searched for. Its table's
// declared rows follow it directly; a malformed row is refused naming its line, never skipped.

type CountsReading = { atoms: number; bonds: number };

/** The counts by the fixed columns aaa (1-3) and bbb (4-6); none for a line with a tab. */
function countsReading(raw: string): CountsReading | undefined {
  if (raw.includes("\t")) return undefined;
  const atoms = raw.slice(0, 3).trim();
  const bonds = raw.slice(3, 6).trim();
  return /^\d+$/.test(atoms) && /^\d+$/.test(bonds) ? { atoms: Number(atoms), bonds: Number(bonds) } : undefined;
}

function isFullShapedCounts(raw: string): boolean {
  return V2000_TAGGED.test(raw) || tokensOf(raw).length >= 6 || /^(?:\s+\d+){4,}\s*$/.test(raw.slice(6));
}

/** A standard counts line: counts in columns 1-6 and ` V2000` in columns 34-39, its last. */
function isStandardTaggedCounts(raw: string | undefined): boolean {
  return raw !== undefined && raw.trimEnd().length === 39 && raw.slice(33, 39) === " V2000" && countsReading(raw) !== undefined;
}

/**
 * Where the counts line stands: line 1 only when it is the standard tagged counts line (counts in
 * columns 1-6, ` V2000` in columns 34-39), else line 4, after the three header lines. No other line
 * is ever a counts line. Any other line 1, `123 V2000` included, is a title.
 */
export function v2000CountsLineIndex(lines: readonly string[]): number {
  return isStandardTaggedCounts(lines[0]) ? 0 : 3;
}

/** A line 1 shaped like a counts line (short counts, or V2000-tagged after a digit) but not the standard one. */
function isNonStandardCountsShaped(first: string | undefined): first is string {
  if (first === undefined || isStandardTaggedCounts(first)) return false;
  return SHORT_COUNTS.test(first) || (V2000_TAGGED.test(first) && /^\s*\d/.test(first));
}

/** The first terminator-like line after `index`, else the line count. */
function stopAfter(lines: readonly string[], index: number): number {
  for (let line = index + 1; line < lines.length; line += 1) {
    if (isTerminatorLike(lines[line])) return line;
  }
  return lines.length;
}

export type OutsideV2000Counts =
  | {
      index: number;
      atoms: number;
      bonds: number;
      /** Whether the counts line stands at line 4. */
      header: boolean;
    }
  | { index: number; issue: ReaderIssue };

function undeclaredIssue(lines: readonly string[], index: number, atoms: number, bonds: number, kind: "atom" | "bond", record: number): ReaderIssue {
  const n = index + 1;
  return readerIssue({
    code: kind === "atom" ? "clipboard.v2000_undeclared_atom" : "clipboard.v2000_undeclared_bond",
    prefix: "",
    detail: `V2000 counts line (line ${n}, "${quoteLine(lines[index] ?? "")}") declares ${atoms} atoms and ${bonds} bonds, ` +
      `but an undeclared ${kind} record follows them (line ${record + 1}); refusing to drop it.`,
    line: record + 1
  });
}

/**
 * The counts line at its fixed place, its reading or a refusal naming it; undefined when that
 * line is no counts candidate at all (missing, V3000-tagged, an atom row, or not counts-shaped).
 */
function locateUnguarded(lines: readonly string[]): OutsideV2000Counts | undefined {
  const first = lines[0];
  // A counts-shaped line 1 over a fixed atom row, where no header can stand: a headerless table
  // without the standard counts line, refused naming line 1.
  if (isNonStandardCountsShaped(first) && isFixedAtomRow(lines[1])) return { index: 0, issue: notFixedColumnsIssue(0) };
  const located = locateAt(lines, v2000CountsLineIndex(lines));
  // A V2000-tagged line 1 is a title when line 4 holds the counts line; when line 4 holds none,
  // that line 1 was the start of a headerless table and is refused by name.
  if (located === undefined && isNonStandardCountsShaped(first) && V2000_TAGGED.test(first)) {
    return { index: 0, issue: notFixedColumnsIssue(0) };
  }
  return located;
}

/** The counts line at `index`: its reading, a refusal naming it, or undefined when it is no candidate. */
function locateAt(lines: readonly string[], index: number): OutsideV2000Counts | undefined {
  const raw = lines[index];
  if (raw === undefined || V3000_TAGGED.test(raw) || isFixedAtomRow(raw)) return undefined;
  const tagged = V2000_TAGGED.test(raw);
  const reading = countsReading(raw);
  if (reading === undefined) {
    if (!tagged && !SHORT_COUNTS.test(raw)) return undefined;
    // Counts not in columns 1-6: tab- or token-separated, or unreadable.
    if (raw.includes("\t") || TOKEN_COUNTS.test(raw) || !tagged) return { index, issue: notFixedColumnsIssue(index) };
    const n = index + 1;
    return {
      index,
      issue: readerIssue({
        code: "clipboard.v2000_counts_unreadable",
        prefix: "",
        detail: `V2000 counts line (line ${n}, "${quoteLine(raw)}") has no readable atom and bond counts: ` +
          "they must be two integers of at most three digits each.",
        line: n
      })
    };
  }
  if (!isFullShapedCounts(raw) && !SHORT_COUNTS.test(raw)) return undefined;
  // Token-separated counts the columns read differently (`100 100` is 100 atoms and 10 bonds by
  // the columns): the token layout, refused.
  const tokens = raw.match(TOKEN_COUNTS);
  if (tokens && (Number(tokens[1]) !== reading.atoms || Number(tokens[2]) !== reading.bonds)) {
    return { index, issue: notFixedColumnsIssue(index) };
  }
  const stop = stopAfter(lines, index);
  const spanEnd = Math.min(index + 1 + reading.atoms, stop);
  for (let line = index + 1; line < spanEnd; line += 1) {
    if (!isBlank(lines[line])) continue;
    return {
      index,
      issue: readerIssue({
        code: "clipboard.v2000_blank_declared_row",
        prefix: "MOL paste refused: ",
        detail: `the counts line declares ${countNoun(reading.atoms, "atom", "atoms")} but only ${line - index - 1} atom rows were read.`,
        line: line + 1
      })
    };
  }
  const next = index + 1 + reading.atoms + reading.bonds;
  // A blank line in the declared bond span cut the table: step 4's count refusal, not an
  // undeclared record.
  let cut = false;
  for (let line = index + 1 + reading.atoms; line < Math.min(next, stop); line += 1) cut ||= isBlank(lines[line]);
  if (!cut && next < stop) {
    const kind = undeclaredKind(lines, next, reading.atoms);
    if (kind !== undefined) return { index, issue: undeclaredIssue(lines, index, reading.atoms, reading.bonds, kind, next) };
  }
  return { index, atoms: reading.atoms, bonds: reading.bonds, header: index === 3 };
}

/**
 * The V2000 counts line of a record: its index and its counts by the fixed columns, a refusal
 * naming it, or undefined when the record has no candidate.
 */
export function locateOutsideV2000Counts(lines: readonly string[]): OutsideV2000Counts | undefined {
  const located = locateUnguarded(lines);
  if (!located || "issue" in located || located.atoms !== 0) return located;
  const stop = stopAfter(lines, located.index);
  for (let line = located.index + 1; line < stop; line += 1) {
    if (!isFixedAtomRow(lines[line])) continue;
    const n = located.index + 1;
    return {
      index: located.index,
      issue: readerIssue({
        code: "clipboard.v2000_counts_zero_with_atoms",
        prefix: "",
        detail: `V2000 counts line (line ${n}, "${quoteLine(lines[located.index] ?? "")}") declares no atoms, ` +
          "but atom records follow it; refusing to read the structure as empty.",
        line: n
      })
    };
  }
  return located;
}

/** The counts line is missing; `index` names the counts slot when the record reaches it. */
function countsMissingIssue(index?: number): ReaderIssue {
  return readerIssue({
    code: "clipboard.v2000_counts_missing",
    prefix: "",
    detail: "V2000 molfile is missing its atom/bond counts line.",
    ...(index === undefined ? {} : { line: index + 1 })
  });
}

// ---------------------------------------------------------------------------------------------
// Rows

type DepthField =
  | { kind: "absent" }
  | { kind: "blank" }
  | { kind: "value"; z: number }
  | { kind: "unreadable" };

const ATOM_FIELD_NAMES = ["mass", "charge", "parity", "hhh", "bbb", "valence", "HHH", "rrr", "iii", "map", "nnn", "eee"] as const;
type AtomFieldName = (typeof ATOM_FIELD_NAMES)[number];

type AtomFields = {
  number: number;
  index: number;
  raw: string;
  /** A tab outside column 31: the columns cannot be located. */
  strayTab: boolean;
  x: number;
  y: number;
  depth: DepthField;
  /** The column-31 character, a space when the line ends before it. */
  column31: string;
  symbol: string;
  fields: Record<AtomFieldName, string>;
  extra: boolean;
};

const BOND_FIELD_NAMES = ["first", "second", "type", "stereo", "xxx", "topology", "center"] as const;
type BondFieldName = (typeof BOND_FIELD_NAMES)[number];

type BondFields = {
  number: number;
  index: number;
  raw: string;
  /** A tab anywhere: the columns cannot be located. */
  strayTab: boolean;
  fields: Record<BondFieldName, string>;
  extra: boolean;
};

const ACCEPTED_LABELS = new Set(["D", "T", "*", "R#", "A"]);

function isAcceptedLabel(symbol: string): boolean {
  return atomicNumberForElementSymbol(symbol) !== undefined || ACCEPTED_LABELS.has(symbol);
}

/** The z column (21-30): absent when the line ends before it. */
function depthFromColumn(raw: string): DepthField {
  if (raw.length <= 20) return { kind: "absent" };
  const trimmed = raw.slice(20, 30).trim();
  if (trimmed === "") return { kind: "blank" };
  const z = Number(trimmed);
  return COORDINATE_TEXT.test(trimmed) && Number.isFinite(z) ? { kind: "value", z } : { kind: "unreadable" };
}

/** A coordinate column's value: a finite number as written, else NaN (refused as invalid coordinates). */
function coordinateFromText(text: string): number {
  const trimmed = text.trim();
  return NUMBER_TEXT.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * An atom slot by the fixed columns only: x 1-10, y 11-20, z 21-30, column 31, symbol 32-34, mass
 * 35-36, then twelve 3-column fields. A column the line does not reach is blank; a value standing
 * in the wrong column is refused by that column's check, never moved to another field.
 */
function readAtomFields(raw: string, index: number, number: number): AtomFields {
  const fields = {} as Record<AtomFieldName, string>;
  ATOM_FIELD_NAMES.forEach((name, position) => {
    const start = position === 0 ? 34 : 36 + (position - 1) * 3;
    const end = position === 0 ? 36 : start + 3;
    fields[name] = raw.slice(start, end).trim();
  });
  return {
    number,
    index,
    raw,
    strayTab: hasStrayTab(raw, 30),
    x: coordinateFromText(raw.slice(0, 10)),
    y: coordinateFromText(raw.slice(10, 20)),
    depth: depthFromColumn(raw),
    column31: raw[30] ?? " ",
    symbol: raw.slice(31, 34).trim(),
    fields,
    extra: raw.slice(69).trim() !== ""
  };
}

/** A bond slot by the fixed columns only: seven 3-column fields from column 1. */
function readBondFields(raw: string, index: number, number: number): BondFields {
  const fields = {} as Record<BondFieldName, string>;
  BOND_FIELD_NAMES.forEach((name, position) => {
    fields[name] = raw.slice(position * 3, position * 3 + 3).trim();
  });
  return { number, index, raw, strayTab: raw.includes("\t"), fields, extra: raw.slice(21).trim() !== "" };
}

type TableRows = { atoms: AtomFields[]; bonds: BondFields[]; end: number };

/** Atom slots in the declared span (fixed atom rows past it), then bond rows, stopping at `stop`. */
function readRows(lines: readonly string[], counts: { index: number; atoms: number; bonds: number }, stop: number): TableRows {
  const atoms: AtomFields[] = [];
  const bonds: BondFields[] = [];
  const atomSpanEnd = counts.index + 1 + counts.atoms;
  const bondSpanEnd = atomSpanEnd + counts.bonds;
  let line = counts.index + 1;
  while (line < stop) {
    const raw = lines[line] ?? "";
    // A line in the declared bond span is a bond slot, whatever its shape.
    if (line >= atomSpanEnd && line < bondSpanEnd) break;
    if (line < atomSpanEnd ? !isAtomSlot(raw) : !isFixedAtomRow(raw)) break;
    atoms.push(readAtomFields(raw, line, atoms.length + 1));
    line += 1;
  }
  while (line < stop) {
    const raw = lines[line] ?? "";
    if (isBlank(raw)) break;
    const inSpan = line >= atomSpanEnd && line < bondSpanEnd;
    if (inSpan ? isV2000PropertyLine(raw) : !isBondRowAt(lines, line)) break;
    bonds.push(readBondFields(raw, line, bonds.length + 1));
    line += 1;
  }
  return { atoms, bonds, end: line };
}

// ---------------------------------------------------------------------------------------------
// Counts-line fields

const COUNTS_FIELD_NAMES = ["lll", "fff", "ccc", "sss", "xxx", "rrr", "ppp", "iii", "mmm"] as const;
type CountsFieldName = (typeof COUNTS_FIELD_NAMES)[number];

type CountsFields = { fields: Record<CountsFieldName, string>; version?: string; extra: boolean };

/**
 * The fields after the counts by 3-character columns from column 7, each read where it stands and
 * never moved to another field; a trailing non-integer word after them is the version.
 */
function readCountsFields(raw: string): CountsFields {
  const start = 6;
  let body = raw.trimEnd();
  let version: string | undefined;
  const last = body.match(/(\S+)$/);
  if (last && last.index !== undefined && last.index >= start && !INTEGER_TEXT.test(last[1] ?? "")) {
    version = last[1];
    body = body.slice(0, last.index).trimEnd();
  }
  const rest = body.slice(start);
  const fields = {} as Record<CountsFieldName, string>;
  COUNTS_FIELD_NAMES.forEach((name, position) => {
    fields[name] = rest.slice(position * 3, position * 3 + 3).trim();
  });
  return { fields, ...(version === undefined ? {} : { version }), extra: rest.slice(27).trim() !== "" };
}

// ---------------------------------------------------------------------------------------------
// Property hook and values

/** What the property block states, by 1-based atom number; empty without a property block. */
export type V2000PropertyValues = {
  charges: Map<number, number>;
  radicals: Map<number, number>;
  isotopes: Map<number, number>;
  chargeLines: boolean;
  radicalLines: boolean;
  rGroups: { atom: number; values: number[] }[];
  aliases: { atom: number; text: string }[];
};

export function emptyV2000PropertyValues(): V2000PropertyValues {
  return {
    charges: new Map(),
    radicals: new Map(),
    isotopes: new Map(),
    chargeLines: false,
    radicalLines: false,
    rGroups: [],
    aliases: []
  };
}

/** `start`: 0-based index of the first property line; `end`: index of the terminator. */
export type V2000PropertyBlock = { start: number; end: number; atoms: number; bonds: number };

export type V2000PropertyReading =
  | { values: V2000PropertyValues; warnings: ClipboardTransferWarning[]; frame: Partial<FrameFacts> }
  | { issue: ReaderIssue };

export type V2000PropertyReader = (lines: readonly string[], block: V2000PropertyBlock) => V2000PropertyReading;

export type V2000TableOptions = {
  hasDepth: (atoms: readonly { z?: number }[]) => boolean;
  readProperties: V2000PropertyReader;
};

// ---------------------------------------------------------------------------------------------
// Field checks

/** A field's integer value: blank is 0; undefined when it is not an integer. */
function integerField(text: string): number | undefined {
  if (text === "") return 0;
  return INTEGER_TEXT.test(text) ? Number(text) : undefined;
}

type Located = { line: number; atom?: number; bond?: number };

function fieldInvalid(block: string, record: string, name: string, text: string, reason: string, at: Located): ReaderIssue {
  return readerIssue({
    code: "clipboard.field_invalid",
    prefix: "MOL paste refused: ",
    detail: `${block}: ${record} field "${name}" has invalid value "${text}"; ${reason}.`,
    ...at
  });
}

function obsoleteWarning(block: string, record: string, name: string, value: number): ClipboardTransferWarning {
  return {
    code: "clipboard.obsolete_field_nonzero",
    message: `${block}: ${record} field ${name}=${value} is obsolete; it is not kept in the editable molecule.`
  };
}

function reactionWarning(record: string, name: string, value: number): ClipboardTransferWarning {
  return {
    code: "clipboard.reaction_field_not_kept",
    message: `V2000 ${record} field ${name}=${value} is not kept in the editable molecule; ` +
      "reaction-specific atom/count semantics are not imported."
  };
}

function notKeptWarning(kind: "atom" | "bond", number: number, name: string, value: number): ClipboardTransferWarning {
  return {
    code: "clipboard.bond_property_not_kept",
    message: `V2000 ${kind} ${number} field ${name}=${value} is not kept in the editable molecule.`
  };
}

function recordUnknown(lines: readonly string[], index: number, row: { atom?: number; bond?: number } = {}): ReaderIssue {
  const n = index + 1;
  return readerIssue({
    code: "clipboard.record_unknown",
    prefix: "MOL paste refused: ",
    detail: `line ${n} ("${quoteLine(lines[index] ?? "")}") is not a listed V2000 record; the paste was refused rather than dropping it.`,
    line: n,
    ...row
  });
}

function checkCountsFields(
  lines: readonly string[],
  index: number,
  counts: CountsFields,
  hasPropertyBlock: boolean,
  warnings: ClipboardTransferWarning[]
): ReaderIssue | undefined {
  const at: Located = { line: index + 1 };
  const block = "V2000 header";
  const record = "counts line";
  for (const name of COUNTS_FIELD_NAMES) {
    const text = counts.fields[name];
    const value = integerField(text);
    if (name === "ccc") {
      if (value !== 0 && value !== 1) return fieldInvalid(block, record, name, text, "it must be 0 or 1", at);
      continue;
    }
    if (name === "mmm") {
      if (value !== 0 && value !== 999) return fieldInvalid(block, record, name, text, "it must be 999", at);
      continue;
    }
    if (value === undefined) return fieldInvalid(block, record, name, text, "it must be an integer", at);
    if (value === 0) continue;
    if (name === "lll" || name === "sss") {
      if (hasPropertyBlock) continue;
      return readerIssue({
        code: "clipboard.count_entries",
        prefix: "",
        detail: `V2000 header: counts line field ${name} declares ${value} entries but contains 0; the counts must agree.`,
        ...at
      });
    }
    if (name === "fff") warnings.push(obsoleteWarning(block, record, name, value));
    else warnings.push(reactionWarning(record, name, value));
  }
  if (counts.extra) return recordUnknown(lines, index);
  if (counts.version !== undefined && counts.version !== "V2000") return { ...notMolfileIssue(), line: index + 1 };
  return undefined;
}

type CheckedAtom = {
  number: number;
  element: string;
  x: number;
  y: number;
  z?: number;
  chargeCode: number;
  massDifference: number;
  valenceCode: number;
  map: number;
  parity: number;
};

function checkAtom(
  lines: readonly string[],
  atom: AtomFields,
  depth: boolean,
  allZero: boolean,
  warnings: ClipboardTransferWarning[]
): CheckedAtom | { issue: ReaderIssue } {
  const n = atom.number;
  const at: Located = { line: atom.index + 1, atom: n };
  const block = "V2000 atom block";
  const record = `atom ${n}`;
  const refuse = (issue: ReaderIssue) => ({ issue });
  if (atom.strayTab) return refuse(notFixedColumnsIssue(atom.index, { atom: n }));
  if (depth && atom.depth.kind !== "value") {
    const reason = atom.depth.kind === "absent" ? "missing" : atom.depth.kind === "blank" ? "blank" : "nonfinite";
    return refuse(readerIssue({
      code: "clipboard.atom_depth_invalid",
      prefix: "3D MOL paste refused: ",
      detail: `atom ${n} has ${reason} depth.`,
      desktop: `atom ${n} has ${reason} depth.`,
      ...at
    }));
  }
  if (!depth && atom.depth.kind === "unreadable") {
    return refuse(readerIssue({
      code: "clipboard.atom_coordinate_invalid",
      prefix: "",
      detail: `V2000 atom ${n} has invalid coordinates.`,
      ...at
    }));
  }
  if (!Number.isFinite(atom.x) || !Number.isFinite(atom.y)) {
    return refuse(readerIssue({
      code: "clipboard.atom_coordinate_invalid",
      prefix: "",
      detail: `V2000 atom ${n} has invalid coordinates.`,
      ...at
    }));
  }
  if (atom.column31 !== " " && atom.column31 !== "\t") {
    return refuse(fieldInvalid(block, record, "column 31", atom.column31, "it must be blank", at));
  }
  const element = atom.symbol;
  if (element === "Q" || element === "L") {
    const detail = `V2000 atom ${n} uses query label "${element}", which ChemDraft cannot represent.`;
    return refuse(readerIssue({ code: "clipboard.query_atom_label", prefix: "MOL paste refused: ", detail, desktop: detail, ...at }));
  }
  if (!isAcceptedLabel(element)) {
    const detail = `V2000 atom ${n} has an unreadable atom label.`;
    return refuse(readerIssue({ code: "clipboard.atom_label_invalid", prefix: "MOL paste refused: ", detail, desktop: detail, ...at }));
  }
  const { fields } = atom;
  const massDifference = integerField(fields.mass);
  if (massDifference === undefined) {
    return refuse(readerIssue({
      code: "clipboard.v2000_mass_difference_invalid",
      prefix: "",
      detail: `V2000 atom ${n} has an invalid mass difference.`,
      ...at
    }));
  }
  const chargeCode = integerField(fields.charge);
  if (chargeCode === undefined) {
    return refuse(readerIssue({
      code: "clipboard.v2000_atom_charge_invalid",
      prefix: "MOL paste refused: ",
      detail: `V2000 atom ${n} (${element}) has atom-row charge "${fields.charge}"; the charge must be an integer.`,
      ...at
    }));
  }
  if (chargeCode < 0 || chargeCode > 7) {
    return refuse(readerIssue({
      code: "clipboard.v2000_atom_row_charge_code_invalid",
      prefix: "MOL paste refused: ",
      detail: `V2000 atom ${n} (${element}) has atom-row charge code "${fields.charge}"; the code must be between 0 and 7.`,
      desktop: `V2000 atom ${n} has an invalid charge code.`,
      ...at
    }));
  }
  const parity = integerField(fields.parity);
  if (parity === undefined) return refuse(fieldInvalid(block, record, "parity", fields.parity, "it must be an integer", at));
  if (parity < 0 || parity > 3) return refuse(fieldInvalid(block, record, "parity", fields.parity, "it must be 0 to 3", at));
  if (parity !== 0 && allZero) {
    warnings.push({
      code: "clipboard.atom_parity_ignored",
      message: `V2000 atom ${n} has stereo parity ${parity} with every coordinate zero; parity is ignored on reading, ` +
        "so that stereo assertion is lost."
    });
  }
  for (const name of ["hhh", "HHH", "bbb", "rrr", "iii", "nnn", "eee"] as const) {
    const value = integerField(fields[name]);
    if (value === undefined) return refuse(fieldInvalid(block, record, name, fields[name], "it must be an integer", at));
    if (value === 0) continue;
    if (name === "hhh" || name === "HHH") warnings.push(obsoleteWarning(block, record, name, value));
    else if (name === "bbb") warnings.push(notKeptWarning("atom", n, name, value));
    else warnings.push(reactionWarning(record, name, value));
  }
  const valence = integerField(fields.valence);
  let valenceCode = 0;
  if (valence !== undefined && valence >= 0 && valence <= 15) valenceCode = valence;
  else warnings.push(invalidValenceWarning(n, element, valence ?? fields.valence));
  const map = integerField(fields.map);
  if (map === undefined || map < 0 || !Number.isSafeInteger(map)) {
    const detail = `V2000 atom ${n} has an invalid atom-map number.`;
    return refuse(readerIssue({ code: "clipboard.atom_map_invalid", prefix: "MOL paste refused: ", detail, desktop: detail, ...at }));
  }
  if (atom.extra) return refuse(recordUnknown(lines, atom.index, { atom: n }));
  return {
    number: n,
    element,
    x: atom.x,
    y: atom.y,
    ...(atom.depth.kind === "value" ? { z: atom.depth.z } : {}),
    chargeCode,
    massDifference,
    valenceCode,
    map,
    parity
  };
}

type CheckedBond = { number: number; from: number; to: number; type: number; stereo: number };

function checkBond(
  lines: readonly string[],
  bond: BondFields,
  atomCount: number,
  pairs: Map<string, number>,
  warnings: ClipboardTransferWarning[]
): CheckedBond | { issue: ReaderIssue } {
  const n = bond.number;
  const at: Located = { line: bond.index + 1, bond: n };
  const block = "V2000 bond block";
  const record = `bond ${n}`;
  const refuse = (issue: ReaderIssue) => ({ issue });
  const plain = (code: string, detail: string) => refuse(readerIssue({ code, prefix: "", detail, ...at }));
  const { fields } = bond;
  if (bond.strayTab) return refuse(notFixedColumnsIssue(bond.index, { bond: n }));
  if (!isIntegerText(fields.first) || !isIntegerText(fields.second)) {
    return plain("clipboard.bond_references_invalid", `V2000 bond ${n} has invalid atom references.`);
  }
  const from = Number(fields.first);
  const to = Number(fields.second);
  // Both endpoints' lower bounds before either upper bound: references, low, missing, self.
  for (const end of [from, to]) {
    if (end < 1) return plain("clipboard.bond_endpoint_low", `V2000 bond ${n} refers to atom ${end}, but atom numbers start at 1.`);
  }
  for (const end of [from, to]) {
    if (end > atomCount) {
      return plain("clipboard.bond_endpoint_missing", `V2000 bond ${n} refers to atom ${end}, but the molfile has ${atomCount} atoms.`);
    }
  }
  if (from === to) return plain("clipboard.bond_self", `V2000 bond ${n} joins atom ${from} to itself.`);
  const pair = from < to ? `${from}-${to}` : `${to}-${from}`;
  const other = pairs.get(pair);
  if (other !== undefined) {
    return refuse(readerIssue({
      code: "clipboard.bond_duplicate",
      prefix: "MOL paste refused: ",
      detail: `V2000 bond ${n} duplicates the endpoint pair of bond ${other}.`,
      ...at
    }));
  }
  pairs.set(pair, n);
  // The type column is required: blank is no bond order, never order 0.
  const type = fields.type === "" ? undefined : integerField(fields.type);
  if (type === undefined || type < 0 || type > 9) {
    return refuse(readerIssue({
      code: "clipboard.bond_order_invalid",
      prefix: "MOL paste refused: ",
      detail: `V2000 bond ${n} has an invalid bond order "${fields.type}".`,
      ...at
    }));
  }
  if (type === 0) {
    warnings.push({ code: "clipboard.bond_order_unknown", message: `V2000 bond ${n} has bond order 0; read as an unknown-order bond.` });
  } else if (type >= 5 && type <= 8) {
    warnings.push({ code: "clipboard.query_bond_unknown", message: `V2000 bond ${n} uses query bond type ${type}; read as an unknown-order bond.` });
  } else if (type === 9) {
    warnings.push({
      code: "clipboard.v2000_coordination_bond",
      message: `V2000 bond ${n} uses coordination type 9; read as a dative (dashed) single bond.`
    });
  }
  const stereo = integerField(fields.stereo);
  if (stereo === undefined) return refuse(fieldInvalid(block, record, "stereo", fields.stereo, "it must be an integer", at));
  const keptStereo = stereo === 0 || (type === 1 && (stereo === 1 || stereo === 6 || stereo === 4)) || (type === 2 && stereo === 3);
  if (!keptStereo) {
    return refuse(readerIssue({
      code: "clipboard.bond_stereo_invalid",
      prefix: "MOL paste refused: ",
      detail: `V2000 bond ${n} has stereo ${stereo} with order ${type}; that combination cannot be kept.`,
      ...at
    }));
  }
  const xxx = integerField(fields.xxx);
  if (xxx === undefined) return refuse(fieldInvalid(block, record, "xxx", fields.xxx, "it must be an integer", at));
  if (xxx !== 0) warnings.push(obsoleteWarning(block, record, "xxx", xxx));
  const topology = integerField(fields.topology);
  if (topology === undefined) return refuse(fieldInvalid(block, record, "topology", fields.topology, "it must be an integer", at));
  if (topology < 0 || topology > 2) return refuse(fieldInvalid(block, record, "topology", fields.topology, "it must be 0, 1 or 2", at));
  if (topology !== 0) warnings.push(notKeptWarning("bond", n, "topology", topology));
  const center = integerField(fields.center);
  if (center === undefined) {
    return refuse(fieldInvalid(block, record, "reacting center", fields.center, "it must be an integer", at));
  }
  if (center !== 0) warnings.push(notKeptWarning("bond", n, "reacting center", center));
  if (bond.extra) return refuse(recordUnknown(lines, bond.index, { bond: n }));
  return { number: n, from, to, type, stereo };
}

// ---------------------------------------------------------------------------------------------
// Graph

export type V2000GraphRows = {
  atoms: readonly CheckedAtom[];
  bonds: readonly CheckedBond[];
  /** Warnings of the rows, kept ahead of the graph's own. */
  warnings: readonly ClipboardTransferWarning[];
};

export type V2000GraphParts = { graph: ParsedMolfileGraph; depthGraph?: ParsedMolfileGraph };

/**
 * The flat graph of checked rows (and, with depth, the graph with z), applying the property
 * block's values with the release reader's supersession: any charge or radical line supersedes
 * every atom-row charge code; an isotope replaces the mass difference. Stated hydrogens last.
 */
export function v2000Graph(rows: V2000GraphRows, properties: V2000PropertyValues, depth: boolean): V2000GraphParts | { issue: ReaderIssue } {
  const warnings: ClipboardTransferWarning[] = [...rows.warnings];
  const valences = new Map<string, StatedValence>();
  const atoms = rows.atoms.map((row): ParsedClipboardAtom => {
    if (row.valenceCode !== 0) {
      valences.set(atomId(row.number), { atomNumber: row.number, valence: row.valenceCode === 15 ? 0 : row.valenceCode });
    }
    return { id: atomId(row.number), element: row.element, x: row.x, y: row.y, formalCharge: 0 };
  });
  const bonds = rows.bonds.map((row): ParsedClipboardBond => {
    const bondStyle = row.type === 9 ? "dashed" : row.stereo === 4
      ? (row.type === 1 ? "wavy" : undefined) : bondStyleFromV2000Stereo(row.stereo);
    return {
      id: bondId(row.number),
      fromAtomId: atomId(row.from),
      toAtomId: atomId(row.to),
      order: bondOrderFromMolfile(row.type),
      ...(row.type === 2 && row.stereo === 3 ? { stereo: "either" as const } : {}),
      ...(bondStyle ? { bondStyle } : {})
    };
  });
  const superseding = [properties.chargeLines ? "M  CHG" : "", properties.radicalLines ? "M  RAD" : ""].filter(Boolean);
  const supersededBy = superseding.length === 0 ? ""
    : superseding.length === 1 ? `an ${superseding[0]} line supersedes`
    : `${superseding[0]} and ${superseding[1]} lines supersede`;
  for (const [index, atom] of atoms.entries()) {
    const row = rows.atoms[index]!;
    const i = row.number;
    const blockCharge = chargeFromV2000AtomCode(row.chargeCode);
    atom.formalCharge = superseding.length > 0 ? (properties.charges.get(i) ?? 0) : blockCharge;
    if (superseding.length > 0 && blockCharge !== 0 && atom.formalCharge !== blockCharge) {
      warnings.push({
        code: "clipboard.charge_code_superseded",
        message: `Atom ${i} (${atom.element}) has atom-block charge code ${row.chargeCode} ` +
          `(${blockCharge > 0 ? "+" : ""}${blockCharge}), but ${supersededBy} the atom block's charge codes ` +
          `(as RDKit reads it), so it was read as charge ${atom.formalCharge > 0 ? "+" : ""}${atom.formalCharge}.`
      });
    }
    let mass = properties.isotopes.get(i);
    if (mass === undefined && row.massDifference !== 0) {
      const reference = mdlDefaultMass[atom.element];
      if (reference === undefined) {
        warnings.push({
          code: "clipboard.isotope_default_mass_unknown",
          message: `Atom ${i} (${atom.element}) has mass difference ${row.massDifference}; its MDL default mass is unknown.`
        });
      } else {
        mass = reference + row.massDifference;
      }
    }
    if (mass !== undefined) {
      let normalized: ParsedClipboardAtom;
      try {
        normalized = normalizeAtomIsotope({ ...atom, isotope: mass });
      } catch (error) {
        return {
          issue: readerIssue({
            code: "clipboard.isotope_invalid",
            prefix: "",
            detail: `V2000 atom ${i}: ${(error as Error).message}`,
            atom: i
          })
        };
      }
      Object.assign(atom, normalized);
      if (normalized.isotope === undefined) delete atom.isotope;
    }
    const blockRadical = row.chargeCode === 4 ? 2 : undefined;
    const lineRadical = properties.radicals.get(i);
    const superseded = superseding.length > 0;
    if (lineRadical === undefined && blockRadical !== undefined && superseded) {
      warnings.push({
        code: "clipboard.radical_code_superseded",
        message: `Atom ${i} (${atom.element}) has atom-block charge code 4 (radical), but ${supersededBy} ` +
          "the atom block's charge and radical codes (as RDKit reads it), so it was read as an ordinary atom."
      });
    }
    applyRadicalCode(atom, i, lineRadical ?? (superseded ? 0 : blockRadical ?? 0), warnings);
  }
  readStatedHydrogens(atoms, bonds, valences, "V2000", warnings);
  const graph: ParsedMolfileGraph = { format: "molfile-v2000", atoms, bonds, warnings };
  if (!depth) return { graph };
  const depthAtoms = atoms.map((atom, index) => ({ ...atom, z: rows.atoms[index]!.z ?? 0 }));
  return {
    graph,
    depthGraph: { format: "molfile-v2000", atoms: depthAtoms, bonds: bonds.map((bond) => ({ ...bond })), warnings: [...warnings] }
  };
}

// ---------------------------------------------------------------------------------------------
// Table

type CheckedRows = { atoms: CheckedAtom[]; bonds: CheckedBond[]; allZero: boolean };

/** Every column of the read atom rows, then the bond rows; the first refusal, else the checked rows. */
function checkRows(
  lines: readonly string[],
  rows: TableRows,
  depth: boolean,
  warnings: ClipboardTransferWarning[]
): CheckedRows | { issue: ReaderIssue } {
  const allZero = rows.atoms.every((atom) => atom.x === 0 && atom.y === 0 &&
    (atom.depth.kind === "absent" || atom.depth.kind === "blank" || (atom.depth.kind === "value" && atom.depth.z === 0)));
  const atoms: CheckedAtom[] = [];
  for (const row of rows.atoms) {
    const checked = checkAtom(lines, row, depth, allZero, warnings);
    if ("issue" in checked) return checked;
    atoms.push(checked);
  }
  const bonds: CheckedBond[] = [];
  const pairs = new Map<string, number>();
  for (const row of rows.bonds) {
    const checked = checkBond(lines, row, atoms.length, pairs, warnings);
    if ("issue" in checked) return checked;
    bonds.push(checked);
  }
  return { atoms, bonds, allZero };
}

function refuse(issue: ReaderIssue): OutsideReadResult {
  return { kind: "refusal", issue };
}

function isV3000TableLine(raw: string): boolean {
  return (isV3000RecordLine(raw) && raw.trim() === "M  V30 BEGIN CTAB") || V3000_TAGGED.test(raw);
}

/**
 * Reads the V2000 connection table of a record's lines: the counts line, atom and bond rows up to
 * the terminator, the property block through `readProperties`, and every column of each.
 */
export function readV2000Table(lines: readonly string[], { hasDepth, readProperties }: V2000TableOptions): OutsideReadResult {
  const counts = locateOutsideV2000Counts(lines);
  if (!counts) {
    // Line 4 holds something other than a counts line: refused naming it, never searched past.
    const fixed = lines[3];
    if (fixed === undefined) return refuse(countsMissingIssue());
    return refuse(isBlank(fixed) || isTerminatorLike(fixed) ? countsMissingIssue(3) : notFixedColumnsIssue(3));
  }
  if ("issue" in counts) return refuse(counts.issue);

  // Rows, depth and frame first, so every later refusal carries the frame.
  const stop = stopAfter(lines, counts.index);
  const rows = readRows(lines, counts, stop);
  const depthOf = (atom: AtomFields) => (atom.depth.kind === "value" ? { z: atom.depth.z } : {});
  const depth = hasDepth(rows.atoms.map(depthOf));
  const frame: FrameFacts = emptyFrameFacts();
  frame.header = counts.header;
  frame.z = rows.atoms.map((atom) => (atom.depth.kind === "value" ? atom.depth.z : undefined));
  frame.maps = rows.atoms.some((atom) => { const map = integerField(atom.fields.map); return map !== undefined && map !== 0; });
  frame.queries = rows.atoms.some((atom) => atom.symbol === "A") ||
    rows.bonds.some((bond) => { const type = integerField(bond.fields.type); return type !== undefined && type >= 5 && type <= 8; });
  frame.unknownOrder = rows.bonds.some((bond) => integerField(bond.fields.type) === 0);
  const framed = (issue: ReaderIssue): OutsideReadResult => refuse({ ...issue, frame: { ...frame } });

  const scan = scanCtab(lines, counts.index + 1, { joinV3000: false });
  if ("issue" in scan) return framed(scan.issue);

  let properties = emptyV2000PropertyValues();
  const propertyWarnings: ClipboardTransferWarning[] = [];
  let hasPropertyBlock = false;
  let unknownLine: number | undefined;
  let first = rows.end;
  while (first < scan.end && isBlank(lines[first])) first += 1;
  // A blank line inside the declared bond span cut the table: a bond row after it is one of the
  // declared bonds, so the count refusal below names the table rather than that row.
  const bondSpanEnd = counts.index + 1 + counts.atoms + counts.bonds;
  const cutInBondSpan = rows.atoms.length === counts.atoms && rows.end < bondSpanEnd && isBlank(lines[rows.end]);
  if (first < scan.end) {
    const raw = lines[first] ?? "";
    const kind = startsSecondTable(lines, first) ? undefined
      : isFixedAtomRow(raw) ? "atom" : isFixedBondRow(raw) ? "bond" : undefined;
    // After that blank, a declared slot or a displaced atom or bond record is no undeclared or
    // unknown record: the count refusal below names the cut table. Property lines and a second
    // table are still read as such.
    const cutSlot = cutInBondSpan && (first < bondSpanEnd || kind !== undefined) && !isV2000PropertyLine(raw) &&
      !startsSecondTable(lines, first) && !lines.slice(first, scan.end).some(isV3000TableLine);
    if (cutSlot) {
      // The count refusal follows.
    } else if (kind !== undefined) {
      return framed(undeclaredIssue(lines, counts.index, counts.atoms, counts.bonds, kind, first));
    } else if (isV2000PropertyLine(raw)) {
      hasPropertyBlock = true;
      const reading = readProperties(lines, { start: first, end: scan.end, atoms: rows.atoms.length, bonds: rows.bonds.length });
      if ("issue" in reading) return framed(reading.issue);
      properties = reading.values;
      propertyWarnings.push(...reading.warnings);
      Object.assign(frame, reading.frame);
    } else if (startsSecondTable(lines, first)) {
      // The first table's declared rows are checked first: a malformed row is named before the
      // second table is.
      const firstTable = checkRows(lines, rows, depth, []);
      if ("issue" in firstTable) return framed(firstTable.issue);
      const n = first + 1;
      return framed(readerIssue({
        code: "clipboard.second_ctab",
        prefix: "MOL paste refused: ",
        detail: `line ${n} ("${quoteLine(raw)}") starts a second connection table before the first one's M  END.`,
        line: n
      }));
    } else if (lines.slice(first, scan.end).some(isV3000TableLine)) {
      return framed(readerIssue({
        code: "clipboard.multiple_ctabs",
        prefix: "",
        detail: "The MOL block contains multiple connection tables before its terminator."
      }));
    } else {
      unknownLine = first;
    }
  }
  const terminatorIssue = terminatorRefusal(lines, scan);
  if (terminatorIssue) return framed(terminatorIssue);
  if (unknownLine !== undefined) return framed(recordUnknown(lines, unknownLine));

  if (rows.atoms.length !== counts.atoms || rows.bonds.length !== counts.bonds) {
    const declared = `${countNoun(counts.atoms, "atom", "atoms")} and ${countNoun(counts.bonds, "bond", "bonds")}`;
    const produced = `${countNoun(rows.atoms.length, "atom", "atoms")} and ${countNoun(rows.bonds.length, "bond", "bonds")}`;
    return framed(readerIssue({
      code: "clipboard.count_mismatch",
      prefix: "",
      detail: `The V2000 counts line declares ${declared}, but ${depth ? "the connection table contains" : "the paste produced"} ${produced}.`,
      line: counts.index + 1
    }));
  }

  const warnings: ClipboardTransferWarning[] = [];
  const countsFields = readCountsFields(lines[counts.index] ?? "");
  const countsIssueFound = checkCountsFields(lines, counts.index, countsFields, hasPropertyBlock, warnings);
  if (countsIssueFound) return framed(countsIssueFound);

  const checkedRows = checkRows(lines, rows, depth, warnings);
  if ("issue" in checkedRows) return framed(checkedRows.issue);
  const { atoms, bonds, allZero } = checkedRows;
  // Parity is never read as stereo. On placed atoms it is lost without a word only where a wedge
  // or hash starting at the atom carries the drawn stereo; elsewhere the loss is warned by name.
  if (!allZero) {
    for (const atom of atoms) {
      if (atom.parity === 0 || bonds.some((bond) => bond.from === atom.number && (bond.stereo === 1 || bond.stereo === 6))) continue;
      warnings.push({
        code: "clipboard.atom_parity_ignored",
        message: `V2000 atom ${atom.number} has stereo parity ${atom.parity} and no wedge or hash bond starts at it; ` +
          "parity is ignored on reading, so that stereo assertion is lost."
      });
    }
  }
  if (integerField(countsFields.fields.ccc) === 0 && bonds.some((bond) => bond.stereo === 1 || bond.stereo === 6)) {
    warnings.push({
      code: "clipboard.chiral_flag_relative",
      message: "Chiral flag 0 marks this molfile's stereo as relative (racemic); its wedges and hashes are shown as drawn."
    });
  }
  if (atoms.length === 0) {
    return framed(readerIssue({ code: "clipboard.molfile_insert_empty", prefix: "", detail: "Cannot paste MOL payload: no atoms were found." }));
  }

  const parts = v2000Graph({ atoms, bonds, warnings: [...warnings, ...propertyWarnings] }, properties, depth);
  if ("issue" in parts) return framed(parts.issue);
  // Only once the first table is read: what follows its terminator (a second table, SD data).
  if (scan.terminator === "exact") {
    const after = checkAfterTerminator(lines, scan.end);
    if ("issue" in after) return framed(after.issue);
    if (after.dataLine !== undefined) return framed(outsideReaderIncomplete("SD records"));
  }
  const ctab: OutsideCtab = {
    begin: counts.index,
    end: scan.end,
    records: [...rows.atoms, ...rows.bonds].map((row) => ({ line: row.index + 1, text: row.raw }))
  };
  return {
    kind: "mol",
    record: buildOutsideMolRecord({
      format: "molfile-v2000",
      text: lines.join("\n"),
      graph: parts.graph,
      depth,
      ...(parts.depthGraph ? { depthGraph: parts.depthGraph } : {}),
      atomMaps: atoms.filter((atom) => atom.map !== 0).map((atom) => atom.map),
      metadata: { rGroups: properties.rGroups, aliases: properties.aliases },
      frame,
      ctab
    })
  };
}
