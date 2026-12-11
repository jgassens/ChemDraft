// The graph entry points of the strict reader, shaped like the release reader's graph parser and
// format detector.
import type { ClipboardMolfileFormat, ParsedMolfileGraph } from "../index";
import { OutsideReaderError, outsideReaderIncomplete, readerIssue } from "./issues";
import { splitOutsideLines } from "./lines";
import { normalizeOutsideText } from "./normalize";
import { notMolfileIssue, outsideRecordFormat, readOutsideMolText, startsAsRxnText } from "./read";
import type { OutsideMolRecord } from "./result";

export { readOutsideMolText } from "./read";

function recordGraph(record: OutsideMolRecord, includeZ: boolean): ParsedMolfileGraph {
  if (!includeZ) return record.graph;
  if (!record.depthGraph) throw new OutsideReaderError(outsideReaderIncomplete("checked 3D paste"));
  return record.depthGraph;
}

/**
 * The graph of MOL text, or of SD text holding one structure. RXN text is no molfile; every
 * refusal is thrown as an OutsideReaderError carrying its issue.
 */
export function readOutsideMolfileGraph(text: string, { includeZ = false } = {}): ParsedMolfileGraph {
  const normalized = normalizeOutsideText(text);
  if (!("issue" in normalized) && startsAsRxnText(splitOutsideLines(normalized.text))) {
    throw new OutsideReaderError(notMolfileIssue());
  }
  const result = readOutsideMolText(text, { hasDepth: () => includeZ });
  switch (result.kind) {
    case "refusal":
      throw new OutsideReaderError(result.issue);
    case "mol":
      return recordGraph(result.record, includeZ);
    case "sdf": {
      const structures = result.records.flatMap((record) => (record.structure ? [record.structure] : []));
      if (structures.length >= 2) {
        throw new OutsideReaderError(
          readerIssue({
            code: "clipboard.sdf_multiple_structures",
            prefix: "MOL paste refused: ",
            detail: `the payload holds ${structures.length} structures; read it as SDF to keep every record.`
          })
        );
      }
      const [structure] = structures;
      if (!structure) throw new OutsideReaderError(notMolfileIssue());
      return recordGraph(structure, includeZ);
    }
    case "rxn":
      throw new OutsideReaderError(notMolfileIssue());
  }
}

export function detectOutsideMolfileFormat(text: string): ClipboardMolfileFormat | undefined {
  return outsideRecordFormat(text);
}
