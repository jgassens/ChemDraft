import { describe, expect, it } from "vitest";

import { LETTER_CASES, drawnMolecule, reportOfMolecule } from "./nmrDocumentFigure.testUtils";
import { moleculeHydrogenCounts } from "./nmrDocumentHydrogens";

// The hydrogens the window writes at the atoms of a report's figure, from the molecule the predictor read: every
// atom whose letters are drawn shows the count the page's own labels show, whatever its element, charge or mass.

describe("the hydrogens read from the document's molecule", () => {
  it.each(LETTER_CASES)("count $name as the page does", ({ molecule, hydrogens }) => {
    const counts = moleculeHydrogenCounts(molecule, reportOfMolecule(molecule));
    expect(counts ?? []).toEqual(hydrogens);
  });

  it("reads the plugin's labels as the molfile hands them over", () => {
    const labels = (name: string) => {
      const { molecule } = LETTER_CASES.find((candidate) => candidate.name === name)!;
      const section = reportOfMolecule(molecule).sections[0] as unknown as { structure: { atoms: { element: string }[] } };
      return section.structure.atoms.map((atom) => atom.element);
    };
    expect(labels("an ammonium N+ to the right of one carbon")).toEqual(["C", "N+"]);
    expect(labels("a terminal 13C")).toEqual(["C", "13C"]);
    expect(labels("15NH2 on a carbon")).toEqual(["C", "15N"]);
    expect(labels("O- on a carbon")).toEqual(["C", "O\u2212"]);
    expect(labels("a methyl radical")).toEqual(["C\u2022"]);
    expect(labels("a deuterium on a carbon")).toEqual(["C", "D"]);
    // A group typed with its hydrogens reaches the plugin as the heavy atom with its charge.
    expect(labels("an ammonium typed as NH3 with charge +1")).toEqual(["C", "N+"]);
  });

  it("counts nothing where a typed label with its charge in its text is not what the report was read from", () => {
    // "NH3+" typed as text is not spelled to the plugin, so no report can name it; the count stays unproven.
    const typedText = drawnMolecule([{ element: "C", x: 100, y: 100 }, { element: "NH3+", x: 145, y: 100, literal: true }], [[0, 1]]);
    const { molecule } = LETTER_CASES.find((candidate) => candidate.name === "an ammonium typed as NH3 with charge +1")!;
    expect(moleculeHydrogenCounts(typedText, reportOfMolecule(molecule))).toBeUndefined();
  });

  it("hands on the text of a typed label with its count, and of no other atom", () => {
    const chain = (element: string, literal: boolean) => drawnMolecule(
      [{ element, x: 55, y: 100, literal }, { element: "C", x: 100, y: 100 }, { element: "N", x: 145, y: 100 }], [[0, 1], [1, 2]]
    );
    for (const [text, count] of [["OH", 1], ["NH2", 2], ["SH", 1], ["PH2", 2], ["HO", 1]] as const) {
      const typed = chain(text, true);
      expect(moleculeHydrogenCounts(typed, reportOfMolecule(typed)), text).toEqual([[0, count, text], [2, 2]]);
    }
    const plain = chain("O", false);
    expect(moleculeHydrogenCounts(plain, reportOfMolecule(plain))).toEqual([[0, 1], [2, 2]]);
    // A typed O says no hydrogen, so nothing is handed on for it.
    const bare = chain("O", true);
    expect(moleculeHydrogenCounts(bare, reportOfMolecule(bare))).toEqual([[2, 2]]);
  });

  it("never counts a hydrogen on a bare carbon vertex", () => {
    const methane = drawnMolecule([{ element: "C", x: 100, y: 100 }, { element: "C", x: 145, y: 100 }], [[0, 1]]);
    expect(moleculeHydrogenCounts(methane, reportOfMolecule(methane))).toBeUndefined();
  });

  it("gives nothing for a report with no figure or with two", () => {
    const { molecule } = LETTER_CASES[0]!;
    const report = reportOfMolecule(molecule);
    expect(moleculeHydrogenCounts(molecule, { title: "NMR Prediction", sections: [] } as never)).toBeUndefined();
    expect(moleculeHydrogenCounts(molecule, { ...report, sections: [report.sections[0]!, report.sections[0]!] })).toBeUndefined();
  });
});
