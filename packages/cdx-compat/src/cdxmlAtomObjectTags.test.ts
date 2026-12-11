import { describe, expect, it } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphSmiles } from "../../document-workflow-core/src/index";
import { openChemDraftPayload } from "./index";

/**
 * Crystal Builder writes an oxidation-state numeral as an <objecttag> inside the atom's own <n>, its
 * <t> holding a superscript (face="64") run. ChemDraft reads an atom's label from the atom's direct
 * <t> only, so that text is not imported; the import says so (AGENTS.md §7) and changes nothing else.
 */
const objectTag = (numeral: string) =>
  `<objecttag TagType="String" Name="oxidation" Visible="yes"><t p="10 -4"><s font="3" size="10" face="64">${numeral}</s></t></objecttag>`;

function cdxml(tagOnFirst = "", tagOnSecond = ""): string {
  return `<CDXML><page id="1"><fragment id="2">
    <n id="5" p="0 0" Element="26">${tagOnFirst}</n>
    <n id="7" p="14 8" Element="8">${tagOnSecond}</n>
    <n id="9" p="28 0" Element="8"/>
    <b id="20" B="5" E="7"/>
    <b id="21" B="7" E="9"/>
  </fragment></page></CDXML>`;
}

function open(source: string) {
  const result = openChemDraftPayload(source);
  const molecule = result.document?.pages[0]!.objects.find((object): object is MoleculeObject =>
    (object as MoleculeObject).type === "molecule");
  if (!molecule) throw new Error("no molecule imported");
  return { warnings: result.warnings.filter((warning) => warning.code === "cdxml.atom_objecttag_text_dropped"), molecule };
}

describe("CDXML atom object-tag text", () => {
  it("warns once per fragment, naming the atoms and the dropped text", () => {
    const { warnings, molecule } = open(cdxml(objectTag("III"), objectTag(" II ")));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      sourceObjectId: molecule.id,
      atomIds: [molecule.atoms[0]!.id, molecule.atoms[1]!.id],
      message: 'CDXML atoms 5, 7 carry object-tag text ("III", "II") that ChemDraft does not import; it was dropped.'
    });
  });

  it("words a single atom in the singular", () => {
    const { warnings } = open(cdxml(objectTag("III")));
    expect(warnings[0]!.message).toBe('CDXML atom 5 carries object-tag text ("III") that ChemDraft does not import; it was dropped.');
  });

  it("truncates long text", () => {
    const { warnings } = open(cdxml(objectTag("x".repeat(100))));
    expect(warnings[0]!.message).toContain(`"${"x".repeat(40)}…"`);
    expect(warnings[0]!.message).not.toContain("x".repeat(41));
  });

  it("imports the same molecule as the file without the object tag", () => {
    const tagged = open(cdxml(objectTag("III"), objectTag("II"))).molecule;
    const plain = open(cdxml()).molecule;
    expect(tagged.atoms).toEqual(plain.atoms);
    expect(tagged.bonds).toEqual(plain.bonds);
    expect(tagged.atoms.map((atom) => [atom.element, atom.formalCharge])).toEqual(plain.atoms.map((atom) => [atom.element, atom.formalCharge]));
    expect(nativeSingleBondGraphSmiles(tagged.atoms, tagged.bonds)).toBe(nativeSingleBondGraphSmiles(plain.atoms, plain.bonds));
  });

  it("gives no such warning for atoms without object-tag text", () => {
    expect(open(cdxml()).warnings).toEqual([]);
    expect(open(cdxml('<objecttag TagType="String" Name="empty" Visible="no"/>')).warnings).toEqual([]);
  });
});
