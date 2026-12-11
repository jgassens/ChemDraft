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

  const text = (run: string, name = "oxidation") =>
    `<objecttag TagType="String" Name="${name}" Visible="yes"><t p="10 -4"><s font="3" size="10" face="64">${run}</s></t></objecttag>`;

  it("reports numeral text that the XML parser turns into a number", () => {
    const { warnings } = open(cdxml(text("2"), text("3")));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain('("2", "3")');
  });

  it("reports text written as CDATA", () => {
    const { warnings } = open(cdxml(text("<![CDATA[IV]]>")));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain('("IV")');
  });

  it("finds an object tag nested inside another object tag", () => {
    const nested = '<objecttag TagType="String" Name="outer"><objecttag TagType="String" Name="inner"><t><s>VI</s></t></objecttag></objecttag>';
    const { warnings } = open(cdxml(nested));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain('("VI")');
  });

  it("quotes several object tags on one atom separately", () => {
    const { warnings, molecule } = open(cdxml(text("II") + text("3+")));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.atomIds).toEqual([molecule.atoms[0]!.id]);
    expect(warnings[0]!.message).toContain('("II", "3+")');
  });

  it("does not warn for a stereo or CIP tag on an atom whose AS the reader takes", () => {
    const stereo = (name: string) => `<objecttag TagType="String" Name="${name}"><t><s>(R)</s></t></objecttag>`;
    const source = `<CDXML><page id="1"><fragment id="2">
      <n id="5" p="0 0" Element="6" AS="R">${stereo("stereo")}</n>
      <n id="7" p="14 8" Element="6" AS="S">${stereo("CIP")}</n>
      <n id="9" p="28 0" Element="8"/>
      <b id="20" B="5" E="7"/><b id="21" B="7" E="9"/>
    </fragment></page></CDXML>`;
    expect(open(source).warnings).toEqual([]);
    // Without an AS the tag's text is not read from anywhere else, so it is reported.
    expect(open(cdxml(stereo("stereo"))).warnings).toHaveLength(1);
  });

  it("does not warn for ChemDraft's own envelope tags", () => {
    const own = '<objecttag Name="org.chemdraft/visible-cdxml-hash" TagType="String"><t><s>abc</s></t></objecttag>';
    expect(open(cdxml(own)).warnings).toEqual([]);
  });

  describe("abbreviation nodes", () => {
    const expanded = (tag: string) => `<CDXML><page id="1"><fragment id="2">
      <n id="3" p="100 100"/>
      <n id="9" p="130 100" NodeType="Fragment">${tag}<fragment id="19">
        <n id="21" p="150 100"/><n id="20" p="170 100" Element="8"/><n id="25" p="120 100" NodeType="ExternalConnectionPoint"/>
        <b id="22" B="21" E="20"/><b id="26" B="25" E="21"/></fragment><t><s>OMe</s></t></n>
      <b id="4" B="3" E="9"/></fragment></page></CDXML>`;

    it("checks an expanded abbreviation's own node and says its source is kept", () => {
      const { warnings, molecule } = open(expanded(text("III")));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ sourceObjectId: molecule.id });
      expect(warnings[0]!.atomIds ?? []).not.toEqual([]);
      expect(warnings[0]!.message).toBe('CDXML atom 9 carries object-tag text ("III") that ChemDraft does not show; the source node is kept and written back on export.');
      expect(warnings[0]!.message).not.toContain("dropped");
    });

    it("keeps dropped and kept text in separate warnings", () => {
      const source = expanded(text("III")).replace('<n id="3" p="100 100"/>', `<n id="3" p="100 100">${text("II")}</n>`);
      const { warnings } = open(source);
      expect(warnings.map((warning) => warning.message)).toEqual([
        'CDXML atom 3 carries object-tag text ("II") that ChemDraft does not import; it was dropped.',
        'CDXML atom 9 carries object-tag text ("III") that ChemDraft does not show; the source node is kept and written back on export.'
      ]);
    });
  });
});
