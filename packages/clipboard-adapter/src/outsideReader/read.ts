// The read entry of the strict reader: normalize, frame, and hand each table family to its
// reader. Every family not yet landed refuses with clipboard.outside_reader_incomplete.
import type { ClipboardMolfileFormat } from "../index";
import { outsideReaderIncomplete } from "./issues";
import { splitOutsideLines, terminatorKind } from "./lines";
import { normalizeOutsideText } from "./normalize";
import { checkAfterTerminator, chooseMolTable, frameV3000, notMolfileIssue, terminatorRefusal } from "./record";
import type { OutsideReadResult, ReaderIssue } from "./result";
import { readV2000Properties } from "./v2000Properties";
import { isAtomShaped, locateOutsideV2000Counts, readV2000Table, type OutsideV2000Counts } from "./v2000Table";

export { buildOutsideMolRecord, notMolfileIssue, placeholderDepthTable, type OutsideMolRecordParts } from "./record";

export type OutsideReadOptions = {
  /** The caller's depth rule: whether a record's atoms are read as 3D. */
  hasDepth?: (atoms: readonly { z?: number }[]) => boolean;
};

/** Whether the first nonblank line starts, after spaces, with `$RXN`. */
export function startsAsRxnText(lines: readonly string[]): boolean {
  const first = lines.find((line) => line.trim() !== "");
  return first !== undefined && /^ *\$RXN/.test(first);
}

function isSdDelimiter(line: string): boolean {
  return line.trim() === "$$$$";
}

/**
 * The index of the V2000 counts line at its fixed place, given the locator's answer for it. An
 * untagged candidate counts only with other MOL evidence: a terminator-like line, or an atom row
 * after it. Text such as `title / program / comment /   1  0` alone is no molfile.
 */
function v2000CountsIndex(lines: readonly string[], located: OutsideV2000Counts | undefined): number | undefined {
  if (!located) return undefined;
  const candidate = lines[located.index] ?? "";
  const evidence = /\bV2000\b/i.test(candidate) || isAtomShaped(lines[located.index + 1]) ||
    lines.some((raw) => terminatorKind(raw) !== undefined);
  return evidence ? located.index : undefined;
}

function findV2000CountsIndex(lines: readonly string[]): number | undefined {
  return v2000CountsIndex(lines, locateOutsideV2000Counts(lines));
}

function refuse(issue: ReaderIssue): OutsideReadResult {
  return { kind: "refusal", issue };
}

/** The V2000 table with its property block; the table merges the property reader's frame facts. */
function readV2000Record(
  lines: readonly string[],
  hasDepth: NonNullable<OutsideReadOptions["hasDepth"]>,
  located: OutsideV2000Counts | undefined
): OutsideReadResult {
  return readV2000Table(lines, { hasDepth, readProperties: readV2000Properties, located: { counts: located } });
}

function readMolLines(lines: readonly string[], hasDepth: NonNullable<OutsideReadOptions["hasDepth"]>): OutsideReadResult {
  // The counts line is located once: the table choice and the V2000 reader share the answer.
  const located = locateOutsideV2000Counts(lines);
  const format = chooseMolTable(lines, () => v2000CountsIndex(lines, located));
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
  if (format === "molfile-v2000") {
    return readV2000Record(lines, hasDepth, located);
  }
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
