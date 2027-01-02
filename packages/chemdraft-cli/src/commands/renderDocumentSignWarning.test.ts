// render-document (and the MCP tool that calls it) reads a document through the shared open path, so each sign gets its
// owner by the 1.2.7 opening rule, and its output says when a sign does not match an atom's saved charge: the exported
// chemistry always uses the saved charges.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createEmptyDocument, serializeDocument, type ChemDraftDocument, type DocumentObject, type MoleculeAtom } from "@chemdraft/chem-core";
import { nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles } from "@chemdraft/document-workflow-core";
import type { CliIo } from "../output";
import { installNodeEngines } from "../engine";
import { runRenderDocumentCommand } from "./renderDocument";

const SIGN_WARNING = "Some charge or radical signs do not match an atom's saved charge; the exported chemistry uses the saved charges.";
const UNRESOLVED_LINE = "A charge or radical sign belongs to no atom: ";

let directory: string;
beforeAll(async () => {
  installNodeEngines();
  directory = await mkdtemp(join(tmpdir(), "chemdraft-sign-warning-"));
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

/** Ethane at (200, 200), plus `extra`. */
function drawing(extra: DocumentObject[]): ChemDraftDocument {
  const atoms: MoleculeAtom[] = [
    { id: "c0", element: "C", x: 200, y: 200, formalCharge: 0 },
    { id: "c1", element: "C", x: 222, y: 200, formalCharge: 0 }
  ];
  const bonds = [{ id: "cc", fromAtomId: "c0", toAtomId: "c1", order: "single" as const }];
  const document = createEmptyDocument({ pageId: "p", now: "2026-12-31T00:00:00.000Z" });
  document.pages[0]!.objects = [{
    id: "ethane", type: "molecule", x: 200, y: 200, width: 22, height: 0, rotation: 0, style: {}, atoms, bonds,
    structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, bonds), chemistry: nativeSingleBondGraphMetadata(atoms, bonds),
    superatoms: [], rGroups: []
  }, ...extra];
  return document;
}

async function render(name: string, document: ChemDraftDocument) {
  const input = join(directory, `${name}.chemdraft`);
  await writeFile(input, serializeDocument(document));
  const lines: string[] = [];
  const io: CliIo = { stdout: (line) => lines.push(line), stderr: () => {} };
  const code = await runRenderDocumentCommand(["--document", input, "--out", join(directory, `${name}.svg`)], io);
  return { code, result: JSON.parse(lines[0]!) as { ok: boolean; warnings: string[]; molecules: { canonicalSmiles: string }[] } };
}

describe("render-document and the sign rule", () => {
  it("a loose + no atom's saved share covers is reported unresolved, the export warns, and the chemistry is the saved one", async () => {
    const { code, result } = await render("loose", drawing([{
      id: "plus", type: "electron-mark", markKind: "charge", charge: 1, x: 196, y: 186, width: 8, height: 8, rotation: 0, style: {},
      anchor: { kind: "point", point: { x: 200, y: 190 } }
    }]));
    expect(code).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((warning) => warning.startsWith(UNRESOLVED_LINE))).toHaveLength(1);
    expect(result.warnings).toContain(SIGN_WARNING);
    expect(result.molecules.map((molecule) => molecule.canonicalSmiles)).toEqual(["CC"]);
  });

  it("a drawing whose signs all match carries no sign warning", async () => {
    const { code, result } = await render("clean", drawing([]));
    expect(code).toBe(0);
    expect(result.warnings).not.toContain(SIGN_WARNING);
    expect(result.warnings.filter((warning) => warning.startsWith(UNRESOLVED_LINE))).toEqual([]);
  });
});
