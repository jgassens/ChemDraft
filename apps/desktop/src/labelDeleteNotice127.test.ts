import { describe, expect, it } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { writtenGroupMolecules } from "@chemdraft/cdx-compat";
import {
  applyNativeAtomLabelClearTarget, atomLabelDeletedStatus, normalizeCommittedDocument, openNativeDocument
} from "./documentWorkflow";

/**
 * Delete on the label of a closed group (the atom reverts to a carbon, and the structure the label hid goes with it): what the status
 * line says. F-CONH-Cl with carbon-13 in CONH, as an opened CDXML file holds it. Written for this test.
 */
const source = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
   <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
    <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
  <n id="8" p="100 60" Element="17"/>
  <b id="4" B="3" E="5" BeginAttach="1"/><b id="10" B="5" E="8" EndAttach="2"/></fragment>
  <bracketedgroup id="80" BracketedObjectIDs="8"/></page></CDXML>`;

const opened = () => normalizeCommittedDocument(openNativeDocument(source).document!, { preserveElectronMarks: true });
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const atomOf = (document: ChemDraftDocument, element: string) => moleculeOf(document).atoms.find(item => item.element === element)!;
const target = (document: ChemDraftDocument, { id }: MoleculeAtom) => ({ kind: "atom" as const, objectId: moleculeOf(document).id, atomId: id, distanceToPointer: 0 });
/** The source records the molecule keeps of the hidden structures of its groups. */
const records = (document: ChemDraftDocument) => {
  const kept = moleculeOf(document).compatibility?.unknown.cdxmlAbbreviations;
  return Array.isArray(kept) ? kept : [];
};

describe("Delete on the label of a closed group", () => {
  it("removes the hidden carbon-13 and the status line names the group and the isotope", () => {
    const document = opened(), group = atomOf(document, "CONH");
    expect(records(document).length).toBeGreaterThan(0);
    const cleared = applyNativeAtomLabelClearTarget(document, target(document, group));
    expect(cleared).not.toBe(document);
    expect(moleculeOf(cleared).atoms.find(({ id }) => id === group.id)!.element).toBe("C");
    expect(records(cleared)).toEqual([]);
    expect(JSON.stringify(moleculeOf(cleared))).not.toContain('Isotope="13"');
    const status = atomLabelDeletedStatus(document, cleared);
    expect(status).toMatch(/^Deleted atom label\. /);
    expect(status).toContain('group "CONH" (it held an isotope)');
  });

  it("says it once, and the committed document says nothing of it again", () => {
    const document = opened(), cleared = applyNativeAtomLabelClearTarget(document, target(document, atomOf(document, "CONH")));
    expect(atomLabelDeletedStatus(document, cleared).match(/CONH/g)).toHaveLength(1);
    // A later edit from the cleared document is judged by what it added.
    expect(atomLabelDeletedStatus(cleared, cleared)).toBe("Deleted atom label");
  });

  it("says nothing more for a label that hid nothing (an element)", () => {
    const document = opened(), cleared = applyNativeAtomLabelClearTarget(document, target(document, atomOf(document, "Cl")));
    expect(cleared).not.toBe(document);
    expect(atomLabelDeletedStatus(document, cleared)).toBe("Deleted atom label");
  });

  it("says nothing for a ChemDraft-written OMe, whose record is the writer's own and holds no structure", () => {
    // What ChemDraft writes for a typed OMe, read back (a closed group: its record keeps the label's text and no hidden structure).
    const written = writtenGroupMolecules("OMe").typed;
    const empty = createEmptyDocument();
    const document = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object: written });
    const label = moleculeOf(document).atoms.find(({ element }) => element === "OMe")!;
    expect(records(document)).toHaveLength(1);
    const cleared = applyNativeAtomLabelClearTarget(document, { kind: "atom", objectId: written.id, atomId: label.id, distanceToPointer: 0 });
    expect(cleared).not.toBe(document);
    expect(moleculeOf(cleared).atoms.find(({ id }) => id === label.id)!.element).toBe("C");
    expect(atomLabelDeletedStatus(document, cleared)).toBe("Deleted atom label");
  });
});
