// The exported SVG of a label centred on its atom unread shows its bond (`centredUnreadBond.test.ts` in layout-engine
// has the table); its letters stay where they were, with no outline.

import { applyPatch, createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { exportedLines } from "./exportedLabelInk.testUtils";
import { exportDocumentToSvg } from "./svg";

const now = "2026-12-25T00:00:00.000Z";

function exported(label: string, degrees: number): string {
  const radians = degrees * Math.PI / 180;
  const object: MoleculeObject = {
    id: "m", type: "molecule", x: 60, y: 60, width: 80, height: 80, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: { source: "chemdraft-native-drawing", bondLengthPx: 22, atomLabelFontSizePx: 15 },
    atoms: [
      { id: "c", element: "C", x: 100 + 22 * Math.cos(radians), y: 100 + 22 * Math.sin(radians), formalCharge: 0 },
      { id: "x", element: label, labelLiteral: true, x: 100, y: 100, formalCharge: 0 }
    ],
    bonds: [{ id: "b", fromAtomId: "c", toAtomId: "x", order: "single" }]
  };
  return exportDocumentToSvg(applyPatch(createEmptyDocument({ now }), { op: "addObject", pageId: "page_001", object }, { now })).contents;
}

describe("a bond under a label centred on its atom, exported", () => {
  // What a person saw of the 22 px bond in 1.2.5, the least of the four slanted directions; for B(OH)2 and OCH3 what is
  // drawn at 30 degrees, two of the six cases that fall short of it (`centredUnreadBond.test.ts`).
  it.each([["N(CH3)2", 8], ["B(OH)2", 2.5], ["CONH2", 5.9], ["COCH3", 6.9], ["OCH3", 1.2]] as const)("%s", (label, seen) => {
    for (const degrees of [30, 150, 210, 330]) {
      const svg = exported(label, degrees);
      const drawn = exportedLines(svg).filter((line) => line.bondId === "b" && line.width > 0)
        .map((line) => Math.hypot(line.x2 - line.x1, line.y2 - line.y1));
      expect(drawn.length, `${degrees} degrees`).toBeGreaterThan(0);
      expect(Math.min(...drawn), `${degrees} degrees`).toBeGreaterThanOrEqual(seen);
      expect(svg).not.toContain("native-atom-label-halo");
    }
  });
});
