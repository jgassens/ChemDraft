import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { stereochemistryLabels } from "@chemdraft/analysis-core";
import { applyPatches, createEmptyDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeSingleBondGraphSmiles } from "@chemdraft/document-workflow-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting } from "../../../packages/rdkit-adapter/src/conformer";
import { createRdkitAdapter } from "../../../packages/rdkit-adapter/src/index";
import { installRealRdkitModuleLoader } from "../../../packages/rdkit-adapter/src/testing";
import {
  analysisFacingStructure, applyAnalysisToSelectedMolecule, clearSelectedAtomIsotopes, clearSelectedAtomIsotopesDisabledReason, clearSelectedAtomIsotopesStatus,
  createNativeSavePayload, createPhase4Document, insertNativeMolfileMolecule, insertSmilesMolecule, normalizeCommittedDocument, openNativeDocument,
  selectDocumentObject, validationFacingStructure
} from "./documentWorkflow";
import { depictSmilesForPaste } from "./smilesListPaste";

// Release-review faults of Structure > Clear Isotope: it wiped stored stereo no isotope can decide, and it
// skipped deuterium and tritium. Every drawing here is written by hand for this file.

const page = (body: string) => `<CDXML><page id="1"><fragment id="2">${body}</fragment></page></CDXML>`;
const bond = (id: string, from: string, to: string, attributes = "") => `<b id="${id}" B="${from}" E="${to}"${attributes}/>`;

const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const openCdxml = (xml: string) => {
  const document = openChemDraftPayload(xml).document!;
  return selectDocumentObject(document, moleculeOf(document).id);
};
const parts = (document: ChemDraftDocument, indices: number[]) => {
  const molecule = moleculeOf(document);
  return [{ objectId: molecule.id, atomIds: indices.map(index => molecule.atoms[index]!.id) }];
};
const viaCdx = (document: ChemDraftDocument) =>
  importCdx(exportDocumentToCdx(document, { embedNativePayload: false }).bytes).document!;
const viaSave = (document: ChemDraftDocument) => openNativeDocument(createNativeSavePayload(document).contents).document!;
/** Stored assignments as "<element><1-based drawn index> <label>". */
const stereo = (document: ChemDraftDocument) => {
  const molecule = moleculeOf(document);
  return (molecule.chemistry?.stereochemistry ?? []).map(label => {
    const index = molecule.atoms.findIndex(atom => label.startsWith(`${atom.id}:`));
    return index < 0 ? label : `${molecule.atoms[index]!.element}${index + 1} ${label.slice(label.lastIndexOf(":") + 1)}`;
  });
};
const record = (document: ChemDraftDocument) =>
  Object.keys((moleculeOf(document).compatibility?.unknown.cdxmlAtomStereochemistryByAtomId ?? {}) as object);
const groupLabels = (document: ChemDraftDocument) => moleculeOf(document).superatoms.map(group => group.label);

const c13 = ' Isotope="13"';
const deuterium = ' Element="1" Isotope="2"';

/** 13CH3-CHFCl, the CHFCl kept as an abbreviation whose central atom states AS="R" and has no wedge. */
const abbreviated = page(`<n id="3" p="0 0"${c13}/>
  <n id="4" p="30 0" NodeType="Fragment"><fragment id="5">
    <n id="6" p="30 0" AS="R" Geometry="Tetrahedral"/><n id="7" p="45 25" Element="9"/><n id="8" p="45 -25" Element="17"/>
    <n id="9" p="0 0" NodeType="ExternalConnectionPoint"/>${bond("10", "6", "7")}${bond("11", "6", "8")}${bond("12", "9", "6")}
  </fragment><t id="13" p="30 0"><s>CHFCl</s></t></n>${bond("14", "3", "4")}`);

/** `first`-C(AS=R)(`second`)(OH), its hydrogen not drawn. */
const alcohol = (first: string, second: string, rest = "") => page(`<n id="3" p="0 0"${first}/>
  <n id="4" p="30 0" AS="R"/><n id="5" p="45 25"${second}/><n id="6" p="45 -25" Element="8"/>
  ${bond("10", "3", "4")}${bond("11", "4", "5")}${bond("12", "4", "6")}${rest}`);

describe("Clear Isotope and stored stereo", () => {
  it("keeps the R of an abbreviated CHFCl beside the cleared 13CH3, through save and CDX", () => {
    const document = openCdxml(abbreviated);
    expect(groupLabels(document)).toEqual(["CHFCl"]);
    expect(stereo(document)).toEqual(["C2 R"]);
    const cleared = normalizeCommittedDocument(clearSelectedAtomIsotopes(document));
    expect(moleculeOf(cleared).atoms.some(atom => atom.isotope !== undefined)).toBe(false);
    expect(stereo(cleared)).toEqual(["C2 R"]);
    expect(record(cleared)).toEqual(record(document));
    expect(groupLabels(cleared)).toEqual(["CHFCl"]);
    expect(stereo(viaSave(cleared))).toEqual(["C2 R"]);
    expect(stereo(viaCdx(cleared)).map(label => label.slice(-1))).toEqual(["R"]);
    expect(clearSelectedAtomIsotopesStatus(document)).toBe("Cleared isotope 13 from C");
  });

  it.each([
    ["CHD", alcohol(deuterium, "")],
    ["13CH3 against CH3", alcohol(c13, "")],
    ["two carbons that differ further out, which nothing here ranks", alcohol(c13, "", `<n id="7" p="75 25"/>${bond("13", "5", "7")}`)]
  ])("removes the R of %s everywhere it is stored, and names it", (_name, xml) => {
    const document = openCdxml(xml);
    expect(stereo(document)).toEqual(["C2 R"]);
    expect(record(document)).toHaveLength(1);
    const cleared = normalizeCommittedDocument(clearSelectedAtomIsotopes(document));
    for (const after of [cleared, viaSave(cleared), viaCdx(cleared)]) {
      expect(stereo(after)).toEqual([]);
      expect(record(after)).toEqual([]);
    }
    expect(clearSelectedAtomIsotopesStatus(document)).toMatch(
      /^Cleared isotope \d+ from [CH]\. Removed stored stereo that may have depended on it: R at C2$/);
  });

  it("removes the R that Validate stored on a P with a hydrogen the drawing does not count, and names it", async () => {
    installRealRdkitModuleLoader();
    try {
      const smiles = "C[P@H](=O)[2H]";
      const pasted = insertSmilesMolecule(createPhase4Document(), { x: 300, y: 300 }, (await depictSmilesForPaste(smiles))!.depiction, smiles);
      const validated = applyAnalysisToSelectedMolecule(pasted,
        await createRdkitAdapter().analyzeStructure(validationFacingStructure(moleculeOf(pasted))));
      expect(moleculeOf(validated).chemistry?.stereochemistry).toEqual(["atom 1 (R)"]);
      expect(moleculeOf(clearSelectedAtomIsotopes(validated)).chemistry?.stereochemistry).toEqual([]);
      expect(clearSelectedAtomIsotopesStatus(validated))
        .toBe("Cleared isotope 2 from H. Removed stored stereo that may have depended on it: R at P2");
    } finally { resetRdkitForTesting(); }
  });

  it("leaves wedges alone when it removes the R stored beside them", () => {
    const document = openCdxml(alcohol(c13, "").replace('id="12"', 'id="12" Display="WedgeBegin"'));
    const before = moleculeOf(document);
    expect(before.bonds.some(entry => entry.display?.bondStyle === "wedge")).toBe(true);
    expect(moleculeOf(clearSelectedAtomIsotopes(document)).bonds).toEqual(before.bonds);
  });
});

describe("an assignment Clear Isotope keeps is the one RDKit gives the cleared drawing", () => {
  beforeAll(() => installRealRdkitModuleLoader());
  afterAll(() => resetRdkitForTesting());

  /** The labels Validate stores: RDKit's, numbered by the atoms it reads. */
  async function labels(molecule: MoleculeObject): Promise<string[]> {
    const rdkit = await ensureRdkit() as unknown as { get_mol(text: string): { get_stereo_tags(): string; delete(): void } };
    const read = rdkit.get_mol(analysisFacingStructure(molecule).structure);
    try { return stereochemistryLabels(read.get_stereo_tags(), 0); } finally { read.delete(); }
  }

  // Takes each carbon, marked 13C, and each D in turn, stores what RDKit reads, clears it, and reads again.
  // A cleared D drawn before the center renumbers the engine's atoms, so its label goes ("some").
  it.each([
    ["C[C@H](F)Cl", "all"], ["OC(/F)=N/O", "all"], ["C/C=C/F", "all"], ["C/C=C/C", "all"],
    ["C[C@H](CC)O", "none"], ["C[S@](=O)N", "none"], ["C/C(CC)=C/F", "none"], ["C[C@H]1CC[C@H](O)CC1", "none"], ["C[C@@H]([2H])O", "none"],
    ["C[C@@H](O)[C@H](O)[C@@H](F)Cl", "some"], ["[2H][C@@](C)(F)Cl", "some"], ["[2H]/C(C)=C/F", "some"]
  ] as const)("%s", async (smiles, expected) => {
    const drawn = insertNativeMolfileMolecule(createPhase4Document(), { x: 300, y: 300 }, depictSmiles2D(smiles).molfile, "molfile-v2000");
    const plain = moleculeOf(drawn);
    let kept = 0, stored = 0;
    for (const site of plain.atoms.filter(atom => atom.element === "C" || atom.element === "D")) {
      const atoms = plain.atoms.map(atom => atom === site && atom.element === "C" ? { ...atom, isotope: 13 } : atom);
      const before = await labels({ ...plain, atoms });
      expect(before.length).toBeGreaterThan(0);
      const marked = applyPatches(drawn, [{ op: "updateObject", objectId: plain.id, changes: { atoms,
        chemistry: { isotopeLabels: [], warnings: [], stereochemistry: before } } }]);
      const selection = [{ objectId: plain.id, atomIds: [site.id] }];
      const after = moleculeOf(clearSelectedAtomIsotopes(marked, selection));
      const read = await labels(after);
      for (const label of after.chemistry!.stereochemistry) expect(read).toContain(label);
      const lost = before.length - after.chemistry!.stereochemistry.length;
      const named = /: (.*)$/.exec(clearSelectedAtomIsotopesStatus(marked, selection))?.[1]?.split(", ") ?? [];
      expect(named).toHaveLength(lost);
      stored += before.length;
      kept += before.length - lost;
    }
    expect(kept === 0 ? "none" : kept === stored ? "all" : "some").toBe(expected);
  });
});

describe("Clear Isotope clears deuterium and tritium", () => {
  const labelled = page(`<n id="3" p="0 0"${c13}/><n id="4" p="30 0"${deuterium}/><n id="5" p="0 30" Element="1" Isotope="3"/>
    ${bond("10", "3", "4")}${bond("11", "3", "5")}`);

  it("turns D and T into an H drawn where they stood, in the same edit as the 13C", () => {
    const document = openCdxml(labelled);
    const before = moleculeOf(document);
    expect(before.atoms.map(atom => atom.element)).toEqual(["C", "D", "T"]);
    const cleared = normalizeCommittedDocument(clearSelectedAtomIsotopes(document));
    const after = moleculeOf(cleared);
    expect(after.atoms).toEqual(before.atoms.map(({ isotope: _isotope, ...atom }) =>
      ({ ...atom, element: atom.element === "C" ? "C" : "H" })));
    expect(after.bonds).toEqual(before.bonds);
    expect(after.chemistry).toMatchObject({ formula: "CH4", isotopeLabels: [] });
    expect(nativeSingleBondGraphSmiles(after.atoms, after.bonds)).not.toMatch(/\[\d/);
    expect(clearSelectedAtomIsotopesStatus(document)).toBe("Cleared isotopes from 3 atoms");
    expect(moleculeOf(viaCdx(cleared)).atoms.map(atom => atom.element).sort()).toEqual(["C", "H", "H"]);
  });

  it.each([[1, "Cleared isotope 2 from H"], [2, "Cleared isotope 3 from H"]])(
    "is enabled when only atom %s, a hydrogen isotope, is selected", (index, status) => {
      const document = openCdxml(labelled);
      const selection = parts(document, [index]);
      expect(clearSelectedAtomIsotopesDisabledReason(document, selection)).toBeUndefined();
      expect(clearSelectedAtomIsotopesStatus(document, selection)).toBe(status);
      const after = moleculeOf(clearSelectedAtomIsotopes(document, selection));
      expect(after.atoms[index]).toEqual({ ...moleculeOf(document).atoms[index], element: "H" });
      expect(after.atoms[0]!.isotope).toBe(13);
      expect(after.atoms[3 - index]).toEqual(moleculeOf(document).atoms[3 - index]);
    });

  it("ends a CD3 abbreviation whose D atoms it cleared, and leaves the group beside it whole", () => {
    // CD3-O-CH(F)(OMe): the OMe is a second abbreviation, in a styled label run.
    const document = openCdxml(page(`<n id="3" p="30 0" Element="8"/>
      <n id="4" p="0 0" NodeType="Fragment"><fragment id="5"><n id="6" p="0 0"/><n id="7" p="-15 25"${deuterium}/>
        <n id="8" p="-15 -25"${deuterium}/><n id="9" p="-30 0"${deuterium}/><n id="10" p="30 0" NodeType="ExternalConnectionPoint"/>
        ${bond("11", "6", "7")}${bond("12", "6", "8")}${bond("13", "6", "9")}${bond("14", "10", "6")}
      </fragment><t id="15" p="0 0"><s>CD3</s></t></n>
      <n id="16" p="60 0"/><n id="17" p="60 30" Element="9"/>
      <n id="18" p="90 0" NodeType="Fragment"><fragment id="19"><n id="20" p="90 0" Element="8"/><n id="21" p="120 0"/>
        <n id="22" p="60 0" NodeType="ExternalConnectionPoint"/>${bond("23", "20", "21")}${bond("24", "22", "20")}
      </fragment><t id="25" p="90 0"><s face="1">OMe</s></t></n>
      ${bond("26", "4", "3", ' BeginAttach="0"')}${bond("27", "3", "16")}${bond("28", "16", "17")}${bond("29", "16", "18", ' EndAttach="0"')}`));
    expect(groupLabels(document)).toEqual(["CD3", "OMe"]);
    const visible = (value: ChemDraftDocument) => exportDocumentToCdxml(value, { embedNativePayload: false }).contents;
    expect(visible(document)).toContain("CD3");
    expect(visible(document)).toContain('BeginAttach="0"');
    const cleared = normalizeCommittedDocument(clearSelectedAtomIsotopes(document));
    expect(moleculeOf(cleared).atoms.filter(atom => atom.element === "H")).toHaveLength(3);
    expect(groupLabels(cleared)).toEqual(["OMe"]);
    expect(JSON.stringify(cleared)).not.toContain("CD3");
    expect(visible(cleared)).not.toContain("CD3");
    // The bond of the ended group no longer points into it; the other group's bond still does.
    expect(visible(cleared)).not.toContain("BeginAttach");
    expect(visible(cleared)).toContain('EndAttach="0"');
    // The other group still finds its own source node: kind and label formatting are the file's.
    expect(visible(cleared)).toMatch(/NodeType="Fragment"[\s\S]*face="1"[^>]*>OMe</);
    expect(groupLabels(viaCdx(cleared))).toEqual(["OMe"]);
  });
});

describe("Clear Isotope on a typed label that spells D", () => {
  const withLabel = (label: string) => {
    const document = openCdxml(page(`<n id="3" p="0 0"${c13}/><n id="4" p="30 0"/>${bond("10", "3", "4")}`));
    const molecule = moleculeOf(document);
    return applyPatches(document, [{ op: "updateObject", objectId: molecule.id, changes: {
      atoms: molecule.atoms.map((atom, index) => index === 1 ? { ...atom, element: label, labelLiteral: true } : atom)
    } }]);
  };

  it.each(["CD3", "OD", "CHD2", "CDCl2", "C6D5", "D2O", "OCD3", "CO2D", "OD-"])("gives %s its reason and leaves it as typed", label => {
    const document = withLabel(label);
    const selection = parts(document, [1]);
    expect(clearSelectedAtomIsotopesDisabledReason(document, selection))
      .toBe(`"${label}" is a typed label, not atoms: retype it to change its isotope`);
    expect(clearSelectedAtomIsotopes(document, selection)).toBe(document);
  });

  it("says the label is left when it clears another atom beside it", () => {
    const document = withLabel("CD3");
    const cleared = moleculeOf(clearSelectedAtomIsotopes(document));
    expect(cleared.atoms.map(atom => [atom.element, atom.isotope])).toEqual([["C", undefined], ["CD3", undefined]]);
    expect(clearSelectedAtomIsotopesStatus(document))
      .toBe('Cleared isotope 13 from C. "CD3" is a typed label, not atoms: retype it to change its isotope');
  });

  it.each(["TBS", "TIPS", "THF", "TBDPS", "Ts", "Tf", "CT3", "OT", "CH3", "DMSO", "DCC", "DBU", "COD", "Dy", "R"])(
    "does not say that of %s", label => {
      const document = withLabel(label);
      expect(clearSelectedAtomIsotopesDisabledReason(document, parts(document, [1]))).toBe("Select an atom with an isotope");
    });

  it("gives the same reason for a D2O text box", () => {
    const empty = createEmptyDocument();
    const document = applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object: {
      id: "text", type: "text", text: "D2O", spans: [], x: 0, y: 0, width: 40, height: 20, rotation: 0, style: {} } }]);
    expect(clearSelectedAtomIsotopesDisabledReason(selectDocumentObject(document, "text")))
      .toBe('"D2O" is a typed label, not atoms: retype it to change its isotope');
  });
});
