import { applyPatch, createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { exportedLabels } from "./exportedLabelInk.testUtils";
import { exportDocumentToSvg } from "./svg";

describe("a charged group label in exported SVG", () => {
  it("writes the NMe3 count and its plus as separate runs", () => {
    const molecule: MoleculeObject = {
      id: "m", type: "molecule", x: 0, y: 0, width: 100, height: 100, rotation: 0,
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
      style: { source: "chemdraft-native-drawing" },
      atoms: [
        { id: "g", element: "NMe3", x: 200, y: 200, formalCharge: 1, labelLiteral: true },
        { id: "c", element: "C", x: 178, y: 200, formalCharge: 0 }
      ],
      bonds: [{ id: "b", fromAtomId: "g", toAtomId: "c", order: "single" }]
    };
    const document = applyPatch(createEmptyDocument({ now: "2026-12-24T00:00:00.000Z" }), {
      op: "addObject", pageId: "page_001", object: molecule
    }, { now: "2026-12-24T00:00:00.000Z" });
    const label = exportedLabels(exportDocumentToSvg(document).contents).find((candidate) => candidate.label === "NMe3+");
    expect(label?.runs.map((run) => run.text)).toEqual(["NMe", "3", "+"]);
  });
});
