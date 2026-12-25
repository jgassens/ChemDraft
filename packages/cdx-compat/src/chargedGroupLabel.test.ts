import { describe, expect, it } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { exportDocumentToCdxml, openChemDraftPayload } from "./index";

const source = (nodeType: "Nickname" | "GenericNickname", label: string, charge: number) => `<CDXML><page id="1"><fragment id="2">
  <n id="3" p="40 60"/><b id="4" B="3" E="5"/>
  <n id="5" p="60 60" NodeType="${nodeType}" Charge="${charge}"><t id="6" p="56 63" LabelJustification="Left"><s font="3" size="10" face="96">${label}</s></t></n>
</fragment></page></CDXML>`;

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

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
