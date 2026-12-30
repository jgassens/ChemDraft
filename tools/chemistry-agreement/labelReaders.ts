import * as identifiers from "@chemdraft/rdkit-adapter/identifiers";
import { vi } from "vitest";
import { documentSummary } from "../../apps/desktop/src/assistant/documentSummary";
import { getStructure } from "../../apps/desktop/src/assistant/tools/read";
import { testContext } from "../../apps/desktop/src/assistant/tools/testContext";
import { inspectStructureOffThread } from "../../apps/desktop/src/depiction2d/identityClient";
import { copyAsSmiles } from "../../apps/desktop/src/documentWorkflow";
import { loadStereoEngine, stereoReadoutLabel } from "../../apps/desktop/src/stereoReadout";
import { renderCheckCanReadDiagnosedMolecule, renderDocumentMoleculeResults } from "../../packages/chemdraft-cli/src/commands/renderDocument";
import { nativeMoleculeExportWarnings } from "../../packages/document-workflow-core/src";
import type { ExportWarning } from "../../packages/export-engine/src";
import { compositionFromRdkitJson, type RdkitJson } from "../../packages/rdkit-adapter/src/composition";
import type { RdkitMinimalModule } from "../../packages/rdkit-adapter/src/conformer";
import { LABEL_READER_IDS, type LabelReaderId, type LabelReadingRow } from "./labelRows";

/**
 * One structure as RDKit reads it: "formula: canonical SMILES; CIP of each centre". RDKit is here only the yardstick that
 * reads each reader's own output (its SMILES or molfile); nothing here reads the drawing.
 */
export function structureText(engine: RdkitMinimalModule, structure: string | undefined, givenFormula?: string): string {
  if (!structure) return "no structure";
  const read = engine.get_mol(structure, JSON.stringify({ removeHs: false }));
  if (!read) return `unreadable: ${structure}`;
  try {
    const formula = givenFormula ?? compositionFromRdkitJson(JSON.parse(read.get_json!()) as RdkitJson).formula;
    const tags = JSON.parse((read as unknown as { get_stereo_tags(): string }).get_stereo_tags()) as { CIP_atoms?: [number, string][] };
    const centres = (tags.CIP_atoms ?? []).map(([, label]) => label.replace(/[()]/g, "")).join(" ") || "no centre";
    return `${formula}: ${read.get_smiles!()}; ${centres}`;
  } finally {
    read.delete();
  }
}

/** What each reader must answer: the hand-written drawing, RDKit's canonical spelling of its SMILES, and its R or S. */
export function expectedLabelText(engine: RdkitMinimalModule, row: LabelReadingRow, reader: LabelReaderId): string {
  if (row.answers) return row.answers[reader];
  if (reader === "R/S menu") return `Stereocenter: ${row.descriptor}`;
  const meant = structureText(engine, row.smiles, row.formula);
  return reader === "CLI render check" ? `${meant}; 1 stereocenter` : meant;
}

async function read(engine: RdkitMinimalModule, row: LabelReadingRow, reader: LabelReaderId): Promise<string> {
  const { document, molecule } = row;
  switch (reader) {
    case "Copy As SMILES": return structureText(engine, await copyAsSmiles(document));
    case "R/S menu":
      return stereoReadoutLabel({ molecule, atomId: row.centreAtomId }, await loadStereoEngine()) ?? "no row";
    case "CLI render check": {
      const [result] = await renderDocumentMoleculeResults(document, []);
      if (!result?.canonicalSmiles) return "unverified";
      return `${structureText(engine, result.canonicalSmiles)}; ${result.stereoCenters} stereocenter${result.stereoCenters === 1 ? "" : "s"}`;
    }
    case "CLI render check fallback": {
      // The check a diagnosed drawing goes through, with what it hands the engine read. A row whose own drawing production
      // answers earlier (a radical label) is read as its diagnosed drawing, through render-document's own dispatch.
      const compute = identifiers.computeStructureIdentifiers;
      const inputs: string[] = [];
      const spy = vi.spyOn(identifiers, "computeStructureIdentifiers").mockImplementation((input, options) => {
        inputs.push(input);
        return compute(input, options);
      });
      let readable: boolean;
      try {
        if (row.diagnosed) {
          const warnings: ExportWarning[] = [];
          const [result] = await renderDocumentMoleculeResults(row.diagnosed.document, warnings);
          if (warnings.some(({ code }) => code === "export.smiles_radical_loss")) return "the radical branch answered first";
          // The stand-in must itself be flagged, so the fallback branch is the one taken, and the fallback must have run.
          if (nativeMoleculeExportWarnings(row.diagnosed.molecule).length === 0) throw new Error("the stand-in drawing is not flagged");
          if (inputs.length < 2) throw new Error(`the fallback did not run (${inputs.length} engine inputs)`);
          // The dispatch writes a drawing the check could not read as unverified, with no SMILES.
          readable = result?.canonicalSmiles !== null && result?.canonicalSmiles !== undefined;
        } else {
          readable = await renderCheckCanReadDiagnosedMolecule(molecule);
        }
      } finally {
        spy.mockRestore();
      }
      // The helper's own answer, never a reading recomputed from what it was given: a check that refuses reads nothing.
      if (!readable) return "unverified: the render check could not read the drawing";
      if (!row.diagnosed && inputs.length !== 1) throw new Error(`the render check helper gave the engine ${inputs.length} inputs, not 1`);
      return inputs.length >= 1 ? structureText(engine, (await compute(inputs[0]!))?.smiles) : "engine never asked";
    }
    default: {
      const { context } = testContext();
      const asked = { ...context, getDocument: () => document, getSelectionAtSend: () => [molecule.id], chemistry: { ...context.chemistry,
        inspectStructure: (format: "smiles" | "molfile", value: string) => inspectStructureOffThread(format, value) } } as typeof context;
      if (reader === "assistant summary") {
        const entry = (await documentSummary(asked)).objects.find(({ id }) => id === molecule.id);
        return entry?.smiles ? structureText(engine, entry.smiles as string, entry.formula as string) : `no SMILES: ${JSON.stringify(entry?.warnings)}`;
      }
      const format = reader === "get_structure SMILES" ? "smiles" : "molfile";
      return structureText(engine, (await getStructure(asked, { objectId: molecule.id, format })).structure);
    }
  }
}

/** Every reader's answer for one row, a refusal included as text. */
export async function readLabelRow(engine: RdkitMinimalModule, row: LabelReadingRow): Promise<Record<LabelReaderId, string>> {
  const answers = {} as Record<LabelReaderId, string>;
  for (const reader of LABEL_READER_IDS) {
    try {
      answers[reader] = await read(engine, row, reader);
    } catch (error) {
      answers[reader] = `refused: ${error instanceof Error ? error.message : String(error)}`;
    }
    // A row with hand-written answers names why a reader declines, not the sentence it says it in.
    if (row.answers && /^(no SMILES|refused):.*radical electron/.test(answers[reader])) answers[reader] = "declined: radical label";
  }
  return answers;
}
