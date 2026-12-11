// The read entry of the strict reader: normalize, frame, and hand each table family to its
// reader. Every family not yet landed refuses with clipboard.outside_reader_incomplete.
import type { ClipboardMolfileFormat } from "../index";
import { OutsideReaderError, outsideReaderIncomplete, readerIssue } from "./issues";
import { splitOutsideLines } from "./lines";
import { normalizeOutsideText } from "./normalize";
import { checkAfterTerminator, chooseMolTable, frameV3000, terminatorRefusal } from "./record";
import type { OutsideDepthTable, OutsideMolRecord, OutsideReadResult, ReaderIssue } from "./result";
import { locateOutsideV2000Counts, readV2000Table, type V2000PropertyReading } from "./v2000Table";

export type OutsideReadOptions = {
  /** The caller's depth rule: whether a record's atoms are read as 3D. */
  hasDepth?: (atoms: readonly { z?: number }[]) => boolean;
};

/** The release reader's refusal of text that is no molfile. */
export function notMolfileIssue(): ReaderIssue {
  return readerIssue({
    code: "clipboard.not_molfile",
    prefix: "",
    detail: "Clipboard text is not a supported V2000 or V3000 molfile."
  });
}

/** Whether the first nonblank line starts, after spaces, with `$RXN`. */
export function startsAsRxnText(lines: readonly string[]): boolean {
  const first = lines.find((line) => line.trim() !== "");
  return first !== undefined && /^ *\$RXN/.test(first);
}

function isSdDelimiter(line: string): boolean {
  return line.trim() === "$$$$";
}

/** The index of the V2000 counts line the strict locator picks, if any. */
function findV2000CountsIndex(lines: readonly string[]): number | undefined {
  return locateOutsideV2000Counts(lines)?.index;
}

/** The property hook until the V2000 property reader lands: every property block refuses. */
function readV2000PropertiesPending(): V2000PropertyReading {
  return { issue: outsideReaderIncomplete("V2000 properties") };
}

function refuse(issue: ReaderIssue): OutsideReadResult {
  return { kind: "refusal", issue };
}

function readMolLines(lines: readonly string[], hasDepth: NonNullable<OutsideReadOptions["hasDepth"]>): OutsideReadResult {
  const format = chooseMolTable(lines, findV2000CountsIndex);
  if (format === "molfile-v3000") {
    const framed = frameV3000(lines);
    if (!framed) return refuse(notMolfileIssue());
    if ("issue" in framed) return refuse(framed.issue);
    const { scan, frame } = framed;
    if (scan.terminator === "exact") {
      const after = checkAfterTerminator(lines, scan.end);
      if ("issue" in after) return refuse(after.issue);
      if (after.dataLine !== undefined) return refuse(outsideReaderIncomplete("SD records"));
    } else {
      const issue = terminatorRefusal(lines, scan);
      if (issue) return refuse(issue);
    }
    return refuse({ ...outsideReaderIncomplete("V3000 tables"), frame });
  }
  if (format === "molfile-v2000") return readV2000Table(lines, { hasDepth, readProperties: readV2000PropertiesPending });
  return refuse(notMolfileIssue());
}

/** Reads MOL, SDF or RXN text from outside the app; pure, text in, result out. */
export function readOutsideMolText(text: string, { hasDepth = () => false }: OutsideReadOptions = {}): OutsideReadResult {
  const normalized = normalizeOutsideText(text);
  if ("issue" in normalized) return refuse(normalized.issue);
  const lines = splitOutsideLines(normalized.text);
  if (startsAsRxnText(lines)) return refuse(outsideReaderIncomplete("RXN text"));
  if (lines.some(isSdDelimiter)) return refuse(outsideReaderIncomplete("SD records"));
  return readMolLines(lines, hasDepth);
}

/**
 * The table format the reader chooses for the text: for SD text, of the lines before its first
 * `$$$$` line; undefined for RXN text, a refusal of normalization, or no table.
 */
export function outsideRecordFormat(text: string): ClipboardMolfileFormat | undefined {
  const normalized = normalizeOutsideText(text);
  if ("issue" in normalized) return undefined;
  const lines = splitOutsideLines(normalized.text);
  if (startsAsRxnText(lines)) return undefined;
  const delimiter = lines.findIndex(isSdDelimiter);
  return chooseMolTable(delimiter === -1 ? lines : lines.slice(0, delimiter), findV2000CountsIndex);
}

/** The depth table until the composed table lands: no rows, and a stereo witness that refuses. */
export function placeholderDepthTable(format: ClipboardMolfileFormat): OutsideDepthTable {
  return {
    source: undefined,
    format,
    atoms: [],
    bonds: [],
    unexpectedAtoms: [],
    groupTypes: [],
    enhancedStereo: false,
    atomLists: false,
    countMismatch: false,
    unreadRecords: true,
    stereoWitness(): string {
      throw new OutsideReaderError(outsideReaderIncomplete("checked 3D paste"));
    }
  };
}

export type OutsideMolRecordParts = Omit<OutsideMolRecord, "lineOffset" | "table"> & { lineOffset?: number };

/** A record from a table reader's parts, with its line offset (default 0) and depth table. */
export function buildOutsideMolRecord(parts: OutsideMolRecordParts): OutsideMolRecord {
  return { ...parts, lineOffset: parts.lineOffset ?? 0, table: placeholderDepthTable(parts.format) };
}
