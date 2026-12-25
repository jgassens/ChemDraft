import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { exportDocumentToCdxml, openChemDraftPayload } from "./index";
import { inChainGroupFiles } from "./labelEnds.testkit";

const source = (nodeType: "Nickname" | "GenericNickname", label: string, charge: number) => `<CDXML><page id="1"><fragment id="2">
  <n id="3" p="40 60"/><b id="4" B="3" E="5"/>
  <n id="5" p="60 60" NodeType="${nodeType}" Charge="${charge}"><t id="6" p="56 63" LabelJustification="Left"><s font="3" size="10" face="96">${label}</s></t></n>
</fragment></page></CDXML>`;

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const endsOf = (document: ChemDraftDocument) => {
  const molecule = moleculeOf(document);
  return molecule.atoms.find((atom) => atom.labelLiteral)?.labelEnds
    ?.map(({ text, atomId }) => [text, molecule.atoms.find((atom) => atom.id === atomId)?.element]);
};

describe.each(["Nickname", "GenericNickname"] as const)("a kept %s whose text and charge agree", (nodeType) => {
  it.each([
    ["NMe3+", 1, "+", [
      { text: "NMe", script: "normal" },
      { text: "3", script: "subscript" },
      { text: "+", script: "superscript" }
    ]],
    ["CO2-", -1, "-", [
      { text: "CO", script: "normal" },
      { text: "2", script: "subscript" },
      { text: "-", script: "superscript" }
    ]]
  ] as const)("%s keeps its stored data and saves identically after drawing", (label, formalCharge, charge, runs) => {
    const document = openChemDraftPayload(source(nodeType, label, formalCharge)).document!;
    const beforeDrawing = structuredClone(document);
    const molecule = moleculeOf(document);
    const atom = molecule.atoms.find((candidate) => candidate.labelLiteral)!;
    expect(atom).toMatchObject({ element: label, formalCharge });

    const before = exportDocumentToCdxml(document, { embedNativePayload: false }).contents;
    const plan = planMoleculeAtomLabels(molecule).find((candidate) => candidate.atom.id === atom.id)!;
    expect(plan.label).toBe(label);
    expect(plan.charge).toBe(charge);
    expect(plan.layout.runs.map(({ text, script }) => ({ text, script }))).toEqual(runs);
    expect(plan.layout.chargeHitBounds).toBeDefined();

    expect(exportDocumentToCdxml(document, { embedNativePayload: false }).contents).toBe(before);
    expect(document).toEqual(beforeDrawing);
  });
});

describe("charged text and the stored record of a group's ends", () => {
  it("records exactly what the stored-text grammar recorded before drawing kept counts low", () => {
    const amide = inChainGroupFiles.CONMe!.replace(">CONMe<", ">CONMe2+<");
    expect(endsOf(openChemDraftPayload(amide).document!)).toEqual([["CO", "F"], ["NMe", "Cl"]]);

    const ester = inChainGroupFiles.CO2!.replace(">CO2<", ">CO2-<");
    expect(endsOf(openChemDraftPayload(ester).document!)).toBeUndefined();
  });

  it("keeps an older native document's record when its charged text is opened again", () => {
    const older = openChemDraftPayload(inChainGroupFiles.CONMe!).document!;
    moleculeOf(older).atoms.find((atom) => atom.labelLiteral)!.element = "CONMe2+";
    const reopened = openChemDraftPayload(exportDocumentToCdxml(older).contents).document!;
    expect(endsOf(reopened)).toEqual([["CO", "F"], ["NMe", "Cl"]]);
  });
});
