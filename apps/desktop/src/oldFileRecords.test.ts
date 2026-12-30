import { readdirSync, readFileSync } from "node:fs";
import { join as path } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPatch, createDocumentHistory, createEmptyDocument, readDocument, redo, serializeDocument, undo, type ChemDraftDocument, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, writtenGroupMolecules } from "@chemdraft/cdx-compat";
import {
  applyColorToNativeMoleculePart, applyEditorSaveResultWithLabelWarnings, applyFreeformSingleBondToolAtPoint, applyNativeAtomLabelDraft,
  applyNativeAtomLabelClearTarget, applyNativeMoleculePartsDelete, cleanUpNativeMolecules2d, commitNativeAtomLabelTarget, editorSaveLabelWarningsStatus,
  storedSourceNoticeStatus, atomLabelDeletedStatus,
  createNativeSavePayload, createSelectionClipboardPayload, deleteDocumentSelection, duplicateSelectedDocumentObjects, moveDocumentObject,
  nativeSingleBondHotkeyAtAtomTarget, normalizeCommittedDocument, openNativeDocument, parseSelectionClipboardPayload, pasteSelectionClipboardPayload,
  selectDocumentObject, serializeSelectionClipboardPayload, tiltNativeMoleculeProjectedPlane
} from "./documentWorkflow";
import { cdxElementFromOrderedTree, writeCdx } from "../../../packages/cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../../packages/cdx-compat/src/cdxmlXml";

/**
 * F-CONH-Cl with carbon-13 in CONH, and on F also an R1 (by a bond of an order ChemDraft does not draw) and an OMe that
 * is opened into its atoms, carbon-13 too. The bracketed group makes the reader keep every source id. Written for these tests.
 */
const source = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
  <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
   <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
    <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
  <n id="8" p="100 60" Element="17"/>
  <n id="60" p="20 60" NodeType="Nickname"><t><s>OMe</s></t><fragment id="70"><n id="71" p="20 60" Element="8"/><n id="72" p="10 50" Isotope="13"/>
   <n id="73" p="26 65" NodeType="ExternalConnectionPoint"/><b id="74" B="73" E="71"/><b id="75" B="71" E="72"/></fragment></n>
  <n id="50" p="40 100" NodeType="GenericNickname" GenericNickname="R1"><t><s>R1</s></t></n>
  <b id="4" B="3" E="5" BeginAttach="1"/><b id="10" B="5" E="8" EndAttach="2"/><b id="52" B="3" E="60"/><b id="51" B="3" E="50" Order="0.5"/></fragment>
  <bracketedgroup id="80" BracketedObjectIDs="8"/></page></CDXML>`;

/** A second molecule, N-CO2H, to join to the first. */
const withSecond = (text: string) => text.replace("</fragment>\n  <bracketedgroup", '</fragment><fragment id="100"><n id="101" p="140 90" Element="7"/><n id="102" p="160 80" NodeType="Fragment"><t><s>CO2H</s></t>' +
  '<fragment id="103"><n id="104" p="160 80"/><n id="105" p="170 70" Element="8"/><n id="106" p="170 90" Element="8"/><n id="107" p="150 85" NodeType="ExternalConnectionPoint"/>' +
  '<b id="108" B="104" E="105" Order="2"/><b id="109" B="104" E="106"/><b id="110" B="107" E="104"/></fragment></n><b id="111" B="101" E="102"/></fragment>\n  <bracketedgroup');

type Unknown = Record<string, unknown> & { cdxmlAbbreviations?: { atomIds: string[]; source: unknown }[] };
const moleculesOf = (document: ChemDraftDocument) => document.pages[0]!.objects.filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument) => moleculesOf(document)[0]!;
const unknownOf = (document: ChemDraftDocument) => moleculeOf(document).compatibility!.unknown as Unknown;
const atom = (document: ChemDraftDocument, element: string, isotope?: number) => moleculeOf(document).atoms.find(item => item.element === element && item.isotope === isotope)!;
const target = (document: ChemDraftDocument, { id }: MoleculeAtom) => ({ kind: "atom" as const, objectId: moleculeOf(document).id, atomId: id, distanceToPointer: 0 });
// Every step is committed as the app commits it, and a file is opened as the app opens it.
const commit = (document: ChemDraftDocument) => normalizeCommittedDocument(document);
const opened = (contents: string | Uint8Array = source) => normalizeCommittedDocument(openNativeDocument(contents).document!, { preserveElectronMarks: true });
/** The edit as the delete command makes it, before the commit funnel normalizes it: what it says of what it removed is on this document. */
const eraseRaw = (document: ChemDraftDocument, atoms: MoleculeAtom[], bondIds: string[] = []) => applyNativeMoleculePartsDelete(document,
  { objectId: moleculeOf(document).id, atomIds: atoms.map(({ id }) => id), bondIds });
const erase = (document: ChemDraftDocument, atoms: MoleculeAtom[], bondIds: string[] = []) => commit(eraseRaw(document, atoms, bondIds));
/** Draws a bond from an atom to a new carbon, and types a label on it if one is given. */
const grow = (document: ChemDraftDocument, from: MoleculeAtom, label?: string) => {
  const before = new Set(moleculeOf(document).atoms.map(({ id }) => id));
  const grown = commit(nativeSingleBondHotkeyAtAtomTarget(document, target(document, from),
    { direction: { x: 0, y: 1 }, newAtomPoint: { x: from.x + 20, y: from.y - 20 } }).document);
  const added = moleculeOf(grown).atoms.find(({ id }) => !before.has(id))!;
  return { added, document: label ? commit(commitNativeAtomLabelTarget(grown, target(grown, added), label, { replaceElement: true }).document) : grown };
};
/** Colours every atom and bond of one molecule, as the colour chooser does for a selection of its parts. */
const paint = (document: ChemDraftDocument, color: string, molecule = moleculeOf(document)) => commit(applyColorToNativeMoleculePart(document,
  { objectId: molecule.id, kind: "parts", atomIds: molecule.atoms.map(({ id }) => id), bondIds: molecule.bonds.map(({ id }) => id) }, color));
/** The R/S records and the label and bond colours of a molecule, each under its atom or bond id. */
const marks = ({ compatibility, style }: MoleculeObject) => ({
  stereo: (compatibility!.unknown.cdxmlAtomStereochemistryByAtomId ?? {}) as Record<string, unknown>,
  atomColors: (style.atomLabelColors ?? {}) as Record<string, string>,
  bondColors: (style.bondColors ?? {}) as Record<string, string>
});
const without = (map: Record<string, unknown>, ...ids: string[]) => Object.fromEntries(Object.entries(map).filter(([id]) => !ids.includes(id)));
const cdxml = (document: ChemDraftDocument) => exportDocumentToCdxml(document, { embedNativePayload: false });
/** What the edit from `before` to `after` (as the command returned it) says of the hidden structures it removed: the status line's words. */
const removals = (before: ChemDraftDocument, after: ChemDraftDocument) => {
  const status = storedSourceNoticeStatus(before, after, "Deleted");
  return status === "Deleted" ? [] : [status.slice("Deleted. ".length)];
};
/** Warnings of removed hidden structures stored in a molecule: none may ever be. */
const storedRemovals = (document: ChemDraftDocument) => moleculesOf(document).flatMap(molecule => molecule.compatibility?.warnings ?? [])
  .filter(({ code }) => code === "chemistry.hidden_structure_removed").map(({ message }) => message);
const files: Record<string, (document: ChemDraftDocument) => string | Uint8Array> = {
  "native JSON": serializeDocument,
  ".chemdraft": document => createNativeSavePayload(document).contents,
  CDXML: document => exportDocumentToCdxml(document).contents,
  CDX: document => exportDocumentToCdx(document).bytes
};
/** Every id a record in a molecule is kept under or names as its own atom or bond. */
const namedIds = ({ superatoms, rGroups, compatibility }: MoleculeObject) => {
  const unknown = compatibility!.unknown as Unknown;
  return new Set([...superatoms.flatMap(({ atomIds }) => atomIds ?? []), ...rGroups.flatMap(group => group.attachmentPoints.map(({ atomId }) => atomId)),
    ...(unknown.cdxmlAbbreviations ?? []).flatMap(({ atomIds }) => atomIds),
    ...["cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId", "cdxmlAbbreviationAttachmentsByBondId", "cdxmlUnknownBondOrdersByBondId"]
      .flatMap(key => Object.keys(unknown[key] ?? {}))]);
};

/** The objects with the source bond records (`cdxmlAbbreviationBonds`) left out: the commit funnel marks a dead bond's key "gone" in them. */
const goneMarked = (objects: ChemDraftDocument["pages"][number]["objects"]) => JSON.parse(JSON.stringify(objects, (key, value) =>
  key === "cdxmlAbbreviationBonds" ? undefined : value));
/** The ids the source bond records are kept under, which opening never removes, and what each says: its key, or "gone". */
const bondKeys = (document: ChemDraftDocument) => Object.keys((moleculeOf(document).compatibility!.unknown as Record<string, Record<string, string>>).cdxmlAbbreviationBonds ?? {});

/** The ids that records are kept under and no atom or bond of the molecule has. */
const orphans = (molecule: MoleculeObject) => {
  const ids = new Set<string | undefined>([...molecule.atoms, ...molecule.bonds].map(({ id }) => id));
  return [...namedIds(molecule)].filter(id => !ids.has(id));
};

describe("file records of deleted atoms are dropped by the edit that deletes them", () => {
  it("the reader makes each kind of record this suite is about", () => {
    const molecule = moleculeOf(opened()), unknown = molecule.compatibility!.unknown;
    expect(Object.keys(unknown).sort()).toEqual(["cdxmlAbbreviationAttachmentsByBondId", "cdxmlAbbreviationBonds", "cdxmlAbbreviations",
      "cdxmlAtomIdsByAtomId", "cdxmlBondIdsByBondId", "cdxmlUnknownBondOrdersByBondId"]);
    expect([molecule.superatoms.map(({ label }) => label), molecule.rGroups.map(({ label }) => label)]).toEqual([["OMe"], ["R1"]]);
    expect(JSON.stringify(molecule.superatoms)).toContain("MASS=13");
  });

  it.each(Object.keys(files))("a saved file holds nothing of a deleted closed group, %s", kind => {
    const document = opened(), group = atom(document, "CONH");
    expect(JSON.stringify(moleculesOf(opened(files[kind]!(document))))).toContain("CONH");
    const raw = eraseRaw(document, [group, atom(document, "R1")]), erased = commit(raw);
    expect(removals(document, raw)).toEqual([expect.stringContaining('group "CONH" (it held an isotope)')]);
    // Said by the edit alone: no warning is stored in the molecule, so none is saved with the file.
    expect(storedRemovals(erased)).toEqual([]);
    const back = opened(files[kind]!(erased));
    for (const molecule of moleculesOf(back)) expect(orphans(molecule)).toEqual([]);
    expect(JSON.stringify(moleculesOf(back))).not.toMatch(/CONH|R1|"NodeType":"Fragment"|hidden_structure_removed/);
  });

  it.each(["at once", "after a save and an opening"])("a new atom never takes the record of a deleted one, %s", when => {
    // Cl is erased with the group so that the new atom gets the group's id.
    const document = opened(source.replace(/<n id="60"[\s\S]*?<\/fragment><\/n>|<n id="50"[\s\S]*?<\/n>|<b id="5[12]"[^>]*>/g, ""));
    const group = atom(document, "CONH");
    let bare = erase(document, [group, atom(document, "Cl")]);
    if (when !== "at once") bare = opened(createNativeSavePayload(bare).contents);
    const { added, document: typed } = grow(bare, atom(bare, "F"), "CONH");
    expect(added.id).toBe(group.id);
    expect(cdxml(document).contents).toContain('Isotope="13"');
    expect(cdxml(typed).contents).toContain("CONH");
    expect(cdxml(typed).contents).not.toContain("Isotope");
    expect(exportDocumentToCdx(typed, { embedNativePayload: false }).warnings.map(({ code }) => code)).not.toContain("cdxml.abbreviation_expansion_not_written");
  });

  it("a group that lost an atom goes on being reported, and a new atom does not join it", () => {
    const document = opened(source.replace(/<n id="50"[\s\S]*?<\/n>|<b id="51"[^>]*>/g, "")), oxygen = atom(document, "O"), carbon = atom(document, "C", 13);
    const bare = erase(document, [carbon]);
    expect(moleculeOf(bare).superatoms).toMatchObject([{ label: "OMe", atomIds: [oxygen.id, "gone"] }]);
    const lost = (file: ReturnType<typeof cdxml>) => file.warnings.filter(({ code }) => code === "cdxml.superatom_not_collapsed").map(({ message }) => message);
    expect(lost(cdxml(bare))).toEqual([expect.stringContaining('"OMe" is written as its live expanded atoms: its expanded atom membership is missing')]);
    expect(lost(cdxml(bare))[0]).toMatch(/no longer valid\. The label remains in the native document\.$/);
    const reopened = opened(createNativeSavePayload(bare).contents);
    expect(moleculeOf(reopened).superatoms).toEqual(moleculeOf(bare).superatoms);
    expect(JSON.stringify(moleculeOf(reopened).superatoms)).not.toContain("MASS");
    const { added, document: grown } = grow(reopened, atom(reopened, "O"));
    expect(added.id).toBe(carbon.id);
    expect(moleculeOf(grown).superatoms).toEqual(moleculeOf(bare).superatoms);
    expect(lost(cdxml(grown))).toEqual(lost(cdxml(bare)));
    // The group goes with its last atom.
    expect(moleculeOf(erase(bare, [oxygen])).superatoms).toEqual([]);
  });

  it("a group that names no atoms has lost none, so the warning says its source data remain", () => {
    const document = opened(source.replace(/<n id="50"[\s\S]*?<\/n>|<b id="51"[^>]*>/g, ""));
    const bare = commit(applyPatch(document, { op: "updateObject", objectId: moleculeOf(document).id,
      changes: { superatoms: moleculeOf(document).superatoms.map(({ atomIds: _atoms, ...group }) => group) } }));
    expect(cdxml(bare).warnings.filter(({ code }) => code === "cdxml.superatom_not_collapsed").map(({ message }) => message))
      .toEqual([expect.stringMatching(/no longer valid\. The label and source data remain in the native document\.$/)]);
  });

  it.each(["CDXML", "CDX"])("an opened %s file holds no record of a bond that joins nothing, so a new bond takes none", kind => {
    const text = '<CDXML><colortable><color r="1" g="1" b="1"/><color r="0" g="0" b="0"/><color r="1" g="0" b="0"/></colortable><page id="1">' +
      '<fragment id="2"><n id="5" p="40 70"/><n id="6" p="60 60"/><b id="9" B="5" E="6"/><b id="10" B="5" E="99" color="4" Order="0.5"/></fragment></page></CDXML>';
    const read = kind === "CDXML" ? openNativeDocument(text).document! : importCdx(writeCdx(cdxElementFromOrderedTree(parseCdxml(text)), [])).document!;
    expect(orphans(moleculeOf(read))).toEqual([]);
    expect(moleculeOf(read).style.bondColors ?? {}).toEqual({});
    const document = commit(read), { document: grown } = grow(document, moleculeOf(document).atoms[1]!);
    expect(moleculeOf(grown).bonds.map(({ id }) => id)).toContain("bond_002");
    expect(marks(moleculeOf(grown)).bondColors).toEqual({});
    expect(moleculeOf(grown).compatibility!.unknown.cdxmlUnknownBondOrdersByBondId).toBeUndefined();
    expect(cdxml(grown).contents).not.toContain('Order="0.5"');
    // Open, save, open again, save: the same bytes.
    const saved = serializeDocument(document);
    expect(serializeDocument(opened(saved))).toBe(saved);
  });

  it("the other groups keep their source nodes when a group before them goes", () => {
    const two = source.replace('<n id="50"', `<n id="160" p="120 50" NodeType="Nickname"><t><s>OEt</s></t><fragment id="170"><n id="171" p="120 50" Element="8"/><n id="172" p="130 40"/><n id="176" p="140 50"/>
      <n id="173" p="110 55" NodeType="ExternalConnectionPoint"/><b id="174" B="173" E="171"/><b id="175" B="171" E="172"/><b id="177" B="172" E="176"/></fragment></n><b id="152" B="8" E="160"/><n id="50"`);
    const document = opened(two);
    const [first, second] = moleculeOf(document).superatoms;
    const members = moleculeOf(document).atoms.filter(({ id }) => first!.atomIds!.includes(id));
    const bare = erase(document, members);
    expect(moleculeOf(bare).superatoms).toEqual([second]);
    expect(unknownOf(bare).cdxmlAbbreviations!.filter(record => "superatomIndex" in record)).toMatchObject([{ atomIds: second!.atomIds, superatomIndex: 0 }]);
    expect(cdxml(bare).contents).toContain("OEt");
    expect(cdxml(bare).warnings.map(({ code }) => code)).not.toContain("cdxml.superatom_not_collapsed");
  });

  it("the records of a deleted bond go, and the atoms at its ends keep theirs", () => {
    const document = opened(), molecule = moleculeOf(document), records = unknownOf(document);
    const bond = molecule.bonds.find(({ order }) => order === "unknown")!, other = molecule.bonds.find(({ toAtomId }) => toAtomId === atom(document, "CONH").id)!;
    const bare = erase(document, [], [bond.id, other.id]);
    const named = namedIds(moleculeOf(bare));
    expect([named.has(bond.id), named.has(other.id)]).toEqual([false, false]);
    expect(unknownOf(bare).cdxmlUnknownBondOrdersByBondId).toBeUndefined();
    expect(unknownOf(bare).cdxmlAtomIdsByAtomId).toEqual(records.cdxmlAtomIdsByAtomId);
    expect(unknownOf(bare).cdxmlAbbreviations).toEqual(records.cdxmlAbbreviations);
    expect(moleculeOf(bare).rGroups).toEqual(molecule.rGroups);
  });

  it("Undo and Redo bring an atom and its records back and away together", () => {
    const document = opened(), bare = erase(document, [atom(document, "CONH"), atom(document, "R1")]);
    const back = undo({ ...createDocumentHistory(bare), past: [document] });
    expect(serializeDocument(back.present)).toBe(serializeDocument(document));
    expect(cdxml(back.present).contents).toBe(cdxml(document).contents);
    expect(serializeDocument(redo(back).present)).toBe(serializeDocument(bare));
  });
});

describe("the records of atoms that stay are kept", () => {
  const records = (molecule: MoleculeObject) => ({ superatoms: molecule.superatoms.map(({ label, atomIds }) => ({ label, atomIds })),
    rGroups: molecule.rGroups.map(({ label }) => label), unknown: molecule.compatibility?.unknown });
  const select = (document: ChemDraftDocument) => selectDocumentObject(document, moleculeOf(document).id);
  const pasted = (document: ChemDraftDocument, payload: NonNullable<ReturnType<typeof createSelectionClipboardPayload>>) => commit(pasteSelectionClipboardPayload(document,
    parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x: 300, y: 400 }));

  it.each<[string, (document: ChemDraftDocument) => ChemDraftDocument]>([
    ["a move", document => moveDocumentObject(document, moleculeOf(document).id, { x: 200, y: 220 })],
    ["Clean Up", document => cleanUpNativeMolecules2d(document, [moleculeOf(document).id])],
    ["a new atom", document => grow(document, atom(document, "Cl")).document]
  ])("through %s", (_name, edit) => {
    const document = opened(), edited = commit(edit(document));
    expect(moleculeOf(edited)).not.toEqual(moleculeOf(document));
    expect(records(moleculeOf(edited))).toEqual(records(moleculeOf(document)));
  });

  it("through a tilt", () => {
    const document = opened(), tilted = commit(tiltNativeMoleculeProjectedPlane(document, moleculeOf(document).id, { x: 80, y: 80 }, 0.4, 0.5).document);
    expect(moleculeOf(tilted).atoms).not.toEqual(moleculeOf(document).atoms);
    expect(records(moleculeOf(tilted))).toMatchObject(records(moleculeOf(document)));
  });

  it("in a copy, in a pasted whole, and in a cut part that is pasted", () => {
    const document = opened(), before = records(moleculeOf(document));
    expect(records(moleculesOf(commit(duplicateSelectedDocumentObjects(select(document))))[1]!)).toEqual(before);
    expect(records(moleculesOf(pasted(document, createSelectionClipboardPayload(select(document))!))[1]!)).toEqual(before);
    const group = atom(document, "CONH"), chlorine = atom(document, "Cl");
    const payload = createSelectionClipboardPayload(document, [{ objectId: moleculeOf(document).id, atomIds: [group.id, chlorine.id] } as never])!;
    const cut = commit(deleteDocumentSelection(document, { wholeObjectIds: [],
      partTargets: [{ objectId: moleculeOf(document).id, kind: "parts", atomIds: [group.id, chlorine.id], bondIds: [] }] }).document);
    expect(cdxml(cut).contents).not.toContain("CONH");
    const both = opened(createNativeSavePayload(pasted(cut, payload)).contents);
    const [rest, part] = moleculesOf(both);
    expect(part!.atoms.map(({ element }) => element).sort()).toEqual(["CONH", "Cl"]);
    // The part has only its own records, and the rest only its own.
    for (const molecule of [rest!, part!]) expect(orphans(molecule)).toEqual([]);
    expect(cdxml(both).contents.match(/>CONH</g)).toHaveLength(1);
    expect([rest!.superatoms, part!.superatoms].map(groups => groups.map(({ label }) => label))).toEqual([["OMe"], []]);
    expect(cdxml(both).contents.match(/Isotope="13"/g)).toHaveLength(2);
  });

  it("when a molecule is split and its parts are joined to another one", () => {
    const document = opened(withSecond(source));
    const other = moleculesOf(document)[1]!.atoms.find(({ element }) => element === "N")!;
    const halved = erase(document, [], [moleculeOf(document).bonds.find(({ toAtomId }) => toAtomId === atom(document, "CONH").id)!.id]);
    const joined = commit(applyFreeformSingleBondToolAtPoint(halved, moleculeOf(halved).id, atom(halved, "Cl").id, { x: other.x, y: other.y }));
    expect(moleculesOf(joined)).toHaveLength(1);
    for (const text of [">CONH<", ">CO2H<", 'Isotope="13"']) expect(cdxml(joined).contents).toContain(text);
    expect(moleculeOf(joined).superatoms.map(({ label, atomIds }) => [label, atomIds!.length])).toEqual([["OMe", 2], ["CO2H", 3]]);
    expect(unknownOf(joined).cdxmlAbbreviations).toHaveLength(unknownOf(document).cdxmlAbbreviations!.length +
      (moleculesOf(document)[1]!.compatibility!.unknown as Unknown).cdxmlAbbreviations!.length);
  });
});

describe("file records of deleted atoms are dropped: R/S records, label colors and bond colors", () => {
  const RED = "#cc0000", BLUE = "#0000cc";
  // R or S on F, on Cl, on R1 and on the N of the second molecule.
  const stereo = source.replace('<n id="3" ', '<n id="3" AS="R" ').replace('<n id="8" ', '<n id="8" AS="S" ').replace('<n id="50" ', '<n id="50" AS="S" ');
  const painted = () => paint(opened(stereo), RED);

  it("go with the deleted atom and its bond, and Undo and Redo move them with it", () => {
    const document = painted(), before = marks(moleculeOf(document)), chlorine = atom(document, "Cl");
    expect([before.stereo, before.atomColors, before.bondColors].map(map => Object.keys(map).length))
      .toEqual([3, moleculeOf(document).atoms.length, moleculeOf(document).bonds.length]);
    const bond = moleculeOf(document).bonds.find(({ toAtomId }) => toAtomId === chlorine.id)!;
    const bare = erase(document, [chlorine]);
    expect(marks(moleculeOf(bare))).toEqual({ stereo: without(before.stereo, chlorine.id),
      atomColors: without(before.atomColors, chlorine.id), bondColors: without(before.bondColors, bond.id) });
    const back = undo({ ...createDocumentHistory(bare), past: [document] });
    expect(marks(moleculeOf(back.present))).toEqual(before);
    expect(marks(moleculeOf(redo(back).present))).toEqual(marks(moleculeOf(bare)));
  });

  it.each(["at once", "after a save and an opening"])("are not taken by an atom and a bond drawn again in the same place, %s", when => {
    const document = painted(), last = moleculeOf(document).atoms.at(-1)!;
    const bond = moleculeOf(document).bonds.find(({ toAtomId }) => toAtomId === last.id)!;
    let bare = erase(document, [last]);
    if (when !== "at once") bare = opened(createNativeSavePayload(bare).contents);
    const from = moleculeOf(bare).atoms.find(({ id }) => id === bond.fromAtomId)!;
    const drawn = commit(nativeSingleBondHotkeyAtAtomTarget(bare, target(bare, from),
      { direction: { x: 0, y: 1 }, newAtomPoint: { x: last.x, y: last.y } }).document);
    const molecule = moleculeOf(drawn), again = molecule.atoms.at(-1)!, bondAgain = molecule.bonds.at(-1)!;
    expect([again.id, again.x, again.y]).toEqual([last.id, last.x, last.y]);
    expect(marks(molecule)).toEqual(marks(moleculeOf(bare)));
    expect(Object.keys(marks(molecule).atomColors)).not.toContain(again.id);
    expect(Object.keys(marks(molecule).stereo)).not.toContain(again.id);
    expect(Object.keys(marks(molecule).bondColors)).not.toContain(bondAgain.id);
  });

  it("stay with every atom and bond when another molecule is joined to theirs", () => {
    let document = opened(withSecond(stereo).replace('<n id="101" ', '<n id="101" AS="R" '));
    document = paint(paint(document, RED), BLUE, moleculesOf(document)[1]!);
    const [host, other] = moleculesOf(document), nitrogen = other!.atoms.find(({ element }) => element === "N")!;
    const joined = commit(applyFreeformSingleBondToolAtPoint(document, host!.id, atom(document, "Cl").id, { x: nitrogen.x, y: nitrogen.y }));
    expect(moleculesOf(joined)).toHaveLength(1);
    const molecule = moleculeOf(joined), after = marks(molecule), before = marks(host!);
    const joinedNitrogen = molecule.atoms[host!.atoms.length + other!.atoms.indexOf(nitrogen)]!.id;
    expect(after.stereo).toEqual({ ...before.stereo, [joinedNitrogen]: { assignment: "R", cdxmlAtomId: "101" } });
    // The joined atoms come after the host's own, with the joining bond last.
    const colorsOf = (parts: { id: string }[], map: Record<string, string>) => parts.map(({ id }) => map[id]);
    expect(colorsOf(molecule.atoms, after.atomColors)).toEqual([...host!.atoms.map(() => RED), ...other!.atoms.map(() => BLUE)]);
    expect(colorsOf(molecule.bonds, after.bondColors)).toEqual([...host!.bonds.map(() => RED), ...other!.bonds.map(() => BLUE), undefined]);
  });

  it("are copied and pasted with their atoms, and a pasted part keeps them through an edit", () => {
    const document = painted(), before = marks(moleculeOf(document));
    const select = selectDocumentObject(document, moleculeOf(document).id);
    const paste = (payload: NonNullable<ReturnType<typeof createSelectionClipboardPayload>>) => commit(pasteSelectionClipboardPayload(document,
      parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x: 300, y: 400 }));
    expect(marks(moleculesOf(paste(createSelectionClipboardPayload(select)!))[1]!)).toEqual(before);
    const fluorine = atom(document, "F"), group = atom(document, "CONH");
    const part = paste(createSelectionClipboardPayload(document, [{ objectId: moleculeOf(document).id, atomIds: [fluorine.id, group.id] } as never])!);
    const pasted = moleculesOf(part)[1]!, bondId = pasted.bonds[0]!.id;
    const grown = commit(nativeSingleBondHotkeyAtAtomTarget(part, { kind: "atom", objectId: pasted.id, atomId: fluorine.id, distanceToPointer: 0 },
      { direction: { x: 0, y: 1 }, newAtomPoint: { x: pasted.atoms[0]!.x - 20, y: pasted.atoms[0]!.y + 20 } }).document);
    expect(moleculesOf(grown)[1]!.atoms).toHaveLength(3);
    expect(marks(moleculesOf(grown)[1]!)).toEqual({ stereo: { [fluorine.id]: before.stereo[fluorine.id] },
      atomColors: { [fluorine.id]: RED, [group.id]: RED }, bondColors: { [bondId]: RED } });
    expect(marks(moleculesOf(grown)[0]!)).toEqual(before);
  });

  it("an older version's colors and R/S records of deleted atoms stay when its file is opened", () => {
    const file = JSON.parse(serializeDocument(painted()));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    const chlorine = molecule.atoms.find(({ element }) => element === "Cl")!.id;
    const bond = molecule.bonds.find(({ toAtomId }) => toAtomId === chlorine)!.id;
    molecule.atoms = molecule.atoms.filter(({ id }) => id !== chlorine);
    molecule.bonds = molecule.bonds.filter(({ id }) => id !== bond);
    const kept = marks(molecule);
    expect([chlorine in kept.stereo, chlorine in kept.atomColors, bond in kept.bondColors]).toEqual([true, true, true]);
    expect(marks(moleculeOf(opened(JSON.stringify(file))))).toEqual(kept);
  });
});

describe("a living atom keeps its records when molecules are joined", () => {
  /** F-CONH-Cl: the closed group hides carbon-13, a charge and an R. */
  const plain = source.replace(/<n id="60"[\s\S]*?<\/fragment><\/n>|<n id="50"[\s\S]*?<\/n>|<b id="5[12]"[^>]*>/g, "")
    .replace(' BondOrdering="4 10"', "").replace('<n id="20" p="60 60" Isotope="13"/>', '<n id="20" p="60 60" Isotope="13" AS="R"/>').replace('<n id="24" p="80 70" Element="7"/>', '<n id="24" p="80 70" Element="7" Charge="1"/>')
    .replace('<n id="8" ', '<n id="8" AS="S" ');
  /** The export writes the hidden isotope and charge. It leaves the hidden R out, with a warning, once a neighbor changed: that is read in the record. */
  const expectTwoGroups = (joined: ChemDraftDocument, molecule: MoleculeObject, inIt: number) => {
    for (const text of ['Isotope="13"', 'Charge="1"', ">CONH<"]) expect([text, cdxml(joined).contents.split(text).length - 1]).toEqual([text, 2]);
    expect(recordsOf(molecule)).toHaveLength(inIt);
    for (const record of recordsOf(molecule)) expect(JSON.stringify(record.source)).toMatch(/"Isotope":"13","AS":"R".*"Charge":"1"/);
  };
  const copyOf = (document: ChemDraftDocument, ...elements: string[]) => createSelectionClipboardPayload(document,
    [{ objectId: moleculeOf(document).id, atomIds: elements.map(element => atom(document, element).id), bondIds: [] }])!;
  const pasted = (document: ChemDraftDocument, payload: ReturnType<typeof copyOf>, x: number) => commit(pasteSelectionClipboardPayload(document,
    parseSelectionClipboardPayload(serializeSelectionClipboardPayload(payload))!, { x, y: 400 }));
  /** Draws a bond from the F of one molecule to the Cl of another, which joins the second to the first. */
  const join = (document: ChemDraftDocument, host: MoleculeObject, other: MoleculeObject) => {
    const count = moleculesOf(document).length, end = other.atoms.find(({ element }) => element === "Cl")!;
    const joined = commit(applyFreeformSingleBondToolAtPoint(document, host.id, host.atoms.find(({ element }) => element === "F")!.id, { x: end.x, y: end.y }));
    expect(moleculesOf(joined)).toHaveLength(count - 1);
    return { document: joined, molecule: moleculesOf(joined).find(({ id }) => id === host.id)! };
  };
  const recordsOf = (molecule: MoleculeObject) => (molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations!;
  const RED = "#cc0000";

  it("a copied part names only its own atoms and bonds", () => {
    const document = paint(opened(plain), RED);
    const [part] = copyOf(document, "F").objects as MoleculeObject[];
    expect(orphans(part!)).toEqual([]);
    expect(recordsOf(part!)).toBeUndefined();
    expect(marks(part!)).toEqual({ stereo: {}, atomColors: { [part!.atoms[0]!.id]: RED }, bondColors: {} });
  });

  it.each([["from the clipboard", false], ["in a file of an older version", true]])("a part without the group, %s, is joined to a molecule with the same group", (_name, old) => {
    const document = paint(opened(plain), RED), whole = moleculeOf(document);
    let both = pasted(pasted(document, copyOf(document, "F"), 200), copyOf(document, "CONH", "Cl"), 400);
    if (old) {
      const file = JSON.parse(serializeDocument(both));
      const part = moleculesOf(file)[1]!;
      // As an older version copied the part: with every record of the molecule it came from.
      part.compatibility = JSON.parse(JSON.stringify(whole.compatibility));
      part.style = JSON.parse(JSON.stringify(whole.style));
      both = opened(JSON.stringify(file));
    }
    const [, part, other] = moleculesOf(both), before = marks(other!);
    const { document: joined, molecule } = join(both, part!, other!);
    // The joined atoms skip every id either molecule names, the absorbed molecule's own atom_002 and atom_003 included
    // (they were the very ids these atoms had), so they follow on atom_004 and atom_005.
    const [group, chlorine] = molecule.atoms.slice(1);
    expect([group!.id, chlorine!.id]).toEqual(["atom_004", "atom_005"]);
    expect(other!.atoms.map(({ id }) => id)).toEqual([atom(document, "CONH").id, atom(document, "Cl").id]);
    // The absorbed molecule's record now names the group on its new id. The older version's part keeps the record it was
    // saved with, which names no atom: opening removed nothing, and no joined atom took its number.
    const own = recordsOf(other!).map((record) => ({ ...record, atomIds: [group!.id] }));
    const stale = old ? recordsOf(part!) : [];
    expect(stale.flatMap(({ atomIds }) => atomIds).filter((id) => molecule.atoms.some((one) => one.id === id))).toEqual([]);
    // (The join numbers the source nodes' own ids afresh.)
    expect(recordsOf(molecule).map(({ atomIds }) => atomIds)).toEqual([...stale, ...own].map(({ atomIds }) => atomIds));
    expectTwoGroups(joined, molecule, stale.length + 1);
    // Likewise the R/S records and colours the older version's part was saved with stay under their own numbers.
    const kept = marks(part!);
    expect(marks(molecule).stereo).toEqual({ ...kept.stereo, [chlorine!.id]: before.stereo[other!.atoms[1]!.id] });
    expect(marks(molecule).atomColors).toEqual({ ...kept.atomColors, ...Object.fromEntries(molecule.atoms.map(({ id }) => [id, RED])) });
    expect(marks(molecule).bondColors).toEqual({ ...kept.bondColors, [molecule.bonds[0]!.id]: RED });
  });

  it("two copies of one molecule are joined", () => {
    const document = paint(opened(plain), RED);
    const both = commit(duplicateSelectedDocumentObjects(selectDocumentObject(document, moleculeOf(document).id), { x: 0, y: 100 }));
    const [host, other] = moleculesOf(both);
    const { document: joined, molecule } = join(both, host!, other!);
    expect(recordsOf(molecule).map(({ atomIds }) => atomIds)).toEqual(molecule.atoms.filter(({ element }) => element === "CONH").map(({ id }) => [id]));
    expectTwoGroups(joined, molecule, 2);
    expect(Object.keys(marks(molecule).stereo)).toEqual(molecule.atoms.filter(({ element }) => element === "Cl").map(({ id }) => id));
    expect(Object.keys(marks(molecule).atomColors)).toEqual(molecule.atoms.map(({ id }) => id));
    expect(Object.keys(marks(molecule).bondColors)).toEqual(molecule.bonds.slice(0, -1).map(({ id }) => id));
  });
});

describe("a file that an older version saved with file records of deleted atoms", () => {
  /** The JSON as that version wrote it: the atoms and bonds are gone, and nothing else is. */
  const older = (...elements: string[]) => {
    const file = JSON.parse(serializeDocument(opened()));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    const ids = molecule.atoms.filter(item => elements.includes(item.element)).map(({ id }) => id);
    molecule.atoms = molecule.atoms.filter(({ id }) => !ids.includes(id));
    molecule.bonds = molecule.bonds.filter(bond => !ids.includes(bond.fromAtomId) && !ids.includes(bond.toAtomId));
    return { ids, contents: JSON.stringify(file, null, 2) };
  };

  it("keeps every one of them when it is opened and saved, and warns of nothing", () => {
    const { ids, contents } = older("CONH", "Cl", "R1", "O", "C"), document = opened(contents);
    const stored = JSON.parse(contents) as ChemDraftDocument;
    expect(openNativeDocument(contents).warnings).toEqual([]);
    expect(ids.filter(id => namedIds(moleculeOf(document)).has(id))).toEqual(ids);
    // The commit funnel marks the key of a source bond that is gone "gone" (`withGoneCdxmlBonds`), keeping every key; the rest is as saved.
    expect(goneMarked(document.pages[0]!.objects)).toEqual(goneMarked(stored.pages[0]!.objects));
    expect(bondKeys(document)).toEqual(bondKeys(stored));
    expect(serializeDocument(opened(serializeDocument(document)))).toBe(serializeDocument(document));
  });

  it("does not give their numbers to an atom drawn after that", () => {
    const { ids, contents } = older("CONH", "Cl", "R1", "O", "C"), document = opened(contents);
    const { added, document: typed } = grow(document, atom(document, "F"), "CONH");
    expect(ids).not.toContain(added.id);
    expect(namedIds(moleculeOf(typed)).has(added.id)).toBe(false);
    expect(cdxml(typed).contents).not.toContain("Isotope");
    expect(storedRemovals(typed)).toEqual([]);
  });

  /** A half group (OMe without its O, its hidden structure still there), and a label side and an end naming gone atoms. */
  const halfGroup = () => {
    const { contents } = older("O");
    const file = JSON.parse(contents);
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    const [fluorine, group] = ["F", "CONH"].map(element => molecule.atoms.find(item => item.element === element)!);
    fluorine!.labelBondSide = { side: "left", atomId: "atom_gone_1" };
    group!.labelEnds = [{ text: "CO", atomId: "atom_gone_2" }, { text: "NH" }];
    return { contents: JSON.stringify(file), molecule };
  };

  it("is read with a stale half group, label side and label end exactly as written, and its records stay in the app", () => {
    const { contents, molecule } = halfGroup(), read = readDocument(JSON.parse(contents));
    expect([read.warnings, openNativeDocument(contents).warnings]).toEqual([[], []]);
    expect(moleculeOf(read.document)).toEqual(molecule);
    expect(molecule.superatoms[0]!.expandedStructure).toContain("MASS=13");
    // The app then records the side every label is read from (document-workflow-core `withNativeLabelBondSides`), which
    // is not this cleanup and keeps no side or end naming an atom its label is not bonded to.
    const { atoms: _after, ...shown } = moleculeOf(opened(contents)), { atoms: _written, ...written } = molecule;
    // (Except the key of a source bond that is gone, which the commit funnel marks "gone": `withGoneCdxmlBonds`.)
    expect(goneMarked([shown as never])).toEqual(goneMarked([written as never]));
    expect(Object.keys((shown.compatibility!.unknown as Record<string, object>).cdxmlAbbreviationBonds))
      .toEqual(Object.keys((written.compatibility!.unknown as Record<string, object>).cdxmlAbbreviationBonds));
  });

  it("leaves the stale half group alone through an edit of an unrelated part", () => {
    const { contents, molecule } = halfGroup(), document = opened(contents);
    const edited = erase(grow(document, atom(document, "Cl")).document, [atom(document, "Cl")]);
    expect(moleculeOf(edited).superatoms).toEqual(molecule.superatoms);
    expect(unknownOf(edited).cdxmlAbbreviations).toEqual((molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations);
    expect(storedRemovals(edited)).toEqual([]);
  });
});

describe("an edit that deletes atoms of a group removes its hidden structure, and says so unless it was certainly empty", () => {
  /** The OMe group alone beside CONH-Cl, with no isotope in it. */
  const plain = source.replace('<n id="72" p="10 50" Isotope="13"/>', '<n id="72" p="10 50"/>');
  /** The atoms of the OMe group. */
  const membersOf = (document: ChemDraftDocument) => moleculeOf(document).atoms.filter(({ id }) => moleculeOf(document).superatoms[0]!.atomIds!.includes(id));
  const carbonOfOMe = (document: ChemDraftDocument) => membersOf(document).find(({ element }) => element === "C")!;
  /** The same document with the OMe group's stored structure replaced, and its source record gone, as an old file may be. */
  const storing = (expandedStructure: string, expandedStructureFormat: "smiles" | "molfile-v2000" | "unknown") => {
    const file = JSON.parse(serializeDocument(opened(plain)));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    Object.assign(molecule.superatoms[0]!, { expandedStructure, expandedStructureFormat });
    delete (molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations;
    return opened(JSON.stringify(file));
  };

  it("removes the file's OMe, which is not exactly what the writer produces for the label, with a warning that names it", () => {
    const document = opened(plain);
    expect(moleculeOf(document).superatoms[0]).toMatchObject({ label: "OMe", expandedStructureFormat: "molfile-v3000" });
    const raw = eraseRaw(document, [carbonOfOMe(document)]), edited = commit(raw);
    expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
    expect(moleculeOf(edited).superatoms[0]!.atomIds!.at(-1)).toBe("gone");
    // The source records left are those of CONH, of the oxygen's own node and of R1.
    expect(unknownOf(edited).cdxmlAbbreviations!.map(({ atomIds }) => atomIds)).toEqual(
      [atom(document, "CONH"), membersOf(document).find(({ element }) => element === "O")!, atom(document, "R1")].map(({ id }) => [id]));
    expect(removals(document, raw)).toEqual([expect.stringContaining('group "OMe" (it could not be read, so it may have held chemistry)')]);
    expect(storedRemovals(edited)).toEqual([]);
  });

  it("removes a ChemDraft-written OMe, at the writer's own coordinates, silently", () => {
    const written = writtenGroupMolecules("OMe").opened!;
    const empty = createEmptyDocument();
    const document = applyPatch(empty, { op: "addObject", pageId: empty.pages[0]!.id, object: written });
    const carbon = written.atoms.find(({ id }) => written.superatoms[0]!.atomIds!.includes(id) && id !== written.superatoms[0]!.attachmentPoints[0]!.atomId)!;
    const raw = applyNativeMoleculePartsDelete(document, { objectId: written.id, atomIds: [carbon.id], bondIds: [] });
    expect(moleculeOf(raw).atoms).toHaveLength(written.atoms.length - 1);
    expect(moleculeOf(raw).superatoms[0]).not.toHaveProperty("expandedStructure");
    expect(removals(document, raw)).toEqual([]);
    expect(storedSourceNoticeStatus(document, raw, "Deleted")).toBe("Deleted");
  });

  it.each([["V2000", "OC\n  other\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END", "molfile-v2000"],
    ["SMILES", "OC", "smiles"], ["unknown text", "methoxy", "unknown"]] as const)(
    "removes hidden %s text that holds nothing recognizable, saying it could not be read", (_name, text, format) => {
      const document = storing(text, format);
      expect(moleculeOf(document).superatoms[0]!.expandedStructure).toBe(text);
      const raw = eraseRaw(document, [carbonOfOMe(document)]), edited = commit(raw);
      expect(moleculeOf(edited).superatoms[0]).not.toHaveProperty("expandedStructure");
      const said = `group "OMe" (it could not be read, so it may have held chemistry)`;
      expect(removals(document, raw)).toEqual([expect.stringContaining(said)]);
      expect(storedSourceNoticeStatus(document, raw, "Deleted")).toContain(said);
      expect(storedRemovals(edited)).toEqual([]);
    });

  it("names the chemistry it held, and Undo brings the group back whole", () => {
    const document = opened(), raw = eraseRaw(document, [carbonOfOMe(document)]), edited = commit(raw);
    expect(removals(document, raw)).toEqual([expect.stringContaining('group "OMe" (it held an isotope)')]);
    const back = undo({ ...createDocumentHistory(edited), past: [document] }).present;
    expect(serializeDocument(back)).toBe(serializeDocument(document));
    expect(moleculeOf(back).superatoms[0]!.expandedStructure).toContain("MASS=13");
  });

  it("a structure-editor save that drops atoms of a group says what went", () => {
    const file = JSON.parse(serializeDocument(opened()));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    Object.assign(molecule, { structureFormat: "molfile-v3000", superatoms: [{ label: "Et", atomIds: ["atom_002", "atom_003"],
      expandedStructure: "CC", expandedStructureFormat: "smiles", attachmentPoints: [], warnings: [] }], rGroups: [],
      atoms: [1, 2, 3].map(index => ({ id: `atom_00${index}`, element: "C", x: 40 + index * 20, y: 60, formalCharge: 0 })),
      bonds: [1, 2].map(index => ({ id: `bond_00${index}`, fromAtomId: `atom_00${index}`, toAtomId: `atom_00${index + 1}`, order: "single" })),
      style: {}, compatibility: { warnings: [], unknown: {} } });
    const document = selectDocumentObject(opened(JSON.stringify(file)), molecule.id);
    const structure = ["", "  ChemDraft", "", "  0  0  0     0  0            999 V3000", "M  V30 BEGIN CTAB", "M  V30 COUNTS 2 1 0 0 0",
      "M  V30 BEGIN ATOM", "M  V30 1 C 0 0 0 0", "M  V30 2 C 1.5 0 0 0", "M  V30 END ATOM", "M  V30 BEGIN BOND", "M  V30 1 1 1 2",
      "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");
    const applied = applyEditorSaveResultWithLabelWarnings(document,
      { object: { ...moleculeOf(document), structureFormat: "molfile-v3000", structure }, warnings: [] });
    expect(applied.refusal).toBeUndefined();
    expect(editorSaveLabelWarningsStatus(applied.labelWarnings)).toContain('group "Et" (it could not be read');
  });
});

describe("copying is not deletion", () => {
  const copyOf = (document: ChemDraftDocument, atoms: MoleculeAtom[]) => createSelectionClipboardPayload(document,
    [{ objectId: moleculeOf(document).id, atomIds: atoms.map(({ id }) => id), bondIds: [] } as never])!;
  const ome = (document: ChemDraftDocument) => moleculeOf(document).atoms.filter(({ id }) => moleculeOf(document).superatoms[0]!.atomIds!.includes(id));

  it("a copy of part of a group leaves the group behind, without a warning", () => {
    const document = opened(), [first] = ome(document);
    const [part] = copyOf(document, [first!, atom(document, "F")]).objects as MoleculeObject[];
    expect(part!.superatoms).toEqual([]);
    expect(JSON.stringify(part)).not.toMatch(/MASS=13|"OMe"/);
    expect(part!.compatibility!.warnings).toEqual(moleculeOf(document).compatibility!.warnings);
    expect(moleculeOf(document).superatoms).toHaveLength(1);
  });

  it("a copy of a whole group takes it unchanged", () => {
    const document = opened();
    const copied = [...ome(document), atom(document, "F")], ids = new Set(copied.map(({ id }) => id));
    const [part] = copyOf(document, copied).objects as MoleculeObject[];
    expect(part!.superatoms).toEqual(moleculeOf(document).superatoms);
    expect((part!.compatibility!.unknown as Unknown).cdxmlAbbreviations)
      .toEqual(unknownOf(document).cdxmlAbbreviations!.filter(({ atomIds }) => atomIds.every(id => ids.has(id))));
    expect(part!.compatibility!.warnings).toEqual(moleculeOf(document).compatibility!.warnings);
  });
});

describe("a closed group typed over is gone with its hidden structure", () => {
  const type = (document: ChemDraftDocument, atomId: string, label: string) => {
    const target = { kind: "atom" as const, objectId: moleculeOf(document).id, atomId, distanceToPointer: 0 };
    const result = commitNativeAtomLabelTarget(document, target, label, { replaceElement: true });
    return { ...result, document: commit(result.document) };
  };
  const groupRecords = (document: ChemDraftDocument, atomId: string) =>
    (unknownOf(document).cdxmlAbbreviations ?? []).filter(({ atomIds }) => atomIds.includes(atomId));
  /** Whether a record of that atom still holds a hidden structure. */
  const hides = (document: ChemDraftDocument, atomId: string) => JSON.stringify(groupRecords(document, atomId)).includes('"name":"fragment"');

  it.each(["N", "S"])("CONH typed over with %s and back does not bring the old hidden structure back", label => {
    const document = opened(), group = atom(document, "CONH");
    const carbons = cdxml(document).contents.match(/Isotope="13"/g)!.length;
    const over = type(document, group.id, label);
    expect(over.message).toContain('group "CONH" (it held an isotope)');
    expect(storedRemovals(over.document)).toEqual([]);
    const back = type(over.document, group.id, "CONH");
    expect([hides(document, group.id), hides(over.document, group.id), hides(back.document, group.id)]).toEqual([true, false, false]);
    expect(cdxml(back.document).contents.match(/Isotope="13"/g)).toHaveLength(carbons - 1);
    expect(back.message).toBeUndefined();
    // Undo, not retyping, brings it back.
    const undone = undo({ ...createDocumentHistory(over.document), past: [document] }).present;
    expect(serializeDocument(undone)).toBe(serializeDocument(document));
  });

  it("a group label typed over a one-bond CONH removes what it hid, and CONH typed again does not bring it back", () => {
    const document = opened(source.replace('<b id="10" B="5" E="8" EndAttach="2"/>', "")), group = atom(document, "CONH");
    const over = type(document, group.id, "Ph");
    expect(over.message).toContain('group "CONH" (it held an isotope)');
    const back = type(over.document, group.id, "CONH");
    expect([hides(document, group.id), hides(over.document, group.id), hides(back.document, group.id)]).toEqual([true, false, false]);
    expect(cdxml(back.document).contents.match(/Isotope="13"/g)).toHaveLength(cdxml(document).contents.match(/Isotope="13"/g)!.length - 1);
  });

  it("a keystroke of an unfinished label keeps it", () => {
    const document = opened(), group = atom(document, "CONH");
    const drafted = applyNativeAtomLabelDraft(document, target(document, group), "C", { element: "CONH", literal: false });
    expect(groupRecords(drafted, group.id)).toEqual(groupRecords(document, group.id));
    expect(removals(document, drafted)).toEqual([]);
  });

  it("Delete on its label, which leaves a carbon, removes it too", () => {
    const document = opened(), group = atom(document, "CONH");
    const raw = applyNativeAtomLabelClearTarget(document, target(document, group)), reverted = commit(raw);
    expect(moleculeOf(reverted).atoms.find(({ id }) => id === group.id)!.element).toBe("C");
    expect(hides(reverted, group.id)).toBe(false);
    expect(storedSourceNoticeStatus(document, raw, "Deleted")).toContain('group "CONH" (it held an isotope)');
    // The line the Delete command shows (MainWindow): the label's own status, and the group's isotope named.
    expect(atomLabelDeletedStatus(document, raw)).toMatch(/^Deleted atom label\. .*group "CONH" \(it held an isotope\)/);
    expect(storedRemovals(reverted)).toEqual([]);
  });

  it("the same group spelled another way keeps it", () => {
    const document = opened(source.replace("<s>CONH</s>", "<s>COMe</s>")), group = atom(document, "COMe");
    const typed = type(document, group.id, "Ac");
    expect(groupRecords(typed.document, group.id)).toEqual(groupRecords(document, group.id));
    expect(storedRemovals(typed.document)).toEqual([]);
  });
});

/** A node of the codec's tree as the parser's ordered tree keeps it: the tag is the key, the text an entry of its own. */
const orderedEntry = (node: { name: string; attrs: Record<string, string>; kids: unknown[]; text: string }): Record<string, unknown> => ({
  [node.name]: [...(node.text ? [{ "#text": node.text }] : []), ...(node.kids as never[]).map(orderedEntry)], ":@": node.attrs });

describe("a closed group typed over: the legacy form of its source node, and an attachment map of any shape", () => {
  const type = (document: ChemDraftDocument, atomId: string, label: string) => {
    const target = { kind: "atom" as const, objectId: moleculeOf(document).id, atomId, distanceToPointer: 0 };
    const result = commitNativeAtomLabelTarget(document, target, label, { replaceElement: true });
    return { ...result, document: commit(result.document) };
  };
  /** The file with each record of CONH also in the parser's ordered form (`sourceNode`), as an older version kept it, and `more` set in the molecule's records. */
  const legacy = (more: (unknown: Record<string, unknown>, groupAtomId: string) => void = () => undefined) => {
    const file = JSON.parse(serializeDocument(opened(source.replace('<b id="10" B="5" E="8" EndAttach="2"/>', ""))));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    const group = molecule.atoms.find(({ element }) => element === "CONH")!;
    for (const record of (molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations as { atomIds: string[]; source: never; sourceNode?: unknown }[]) {
      if (record.atomIds.includes(group.id)) {
        const { name, attrs, kids } = record.source as { name: string; attrs: Record<string, string>; kids: never[] };
        record.sourceNode = { name, attributes: attrs, children: kids.map(orderedEntry) };
      }
    }
    more(molecule.compatibility!.unknown, group.id);
    const document = opened(JSON.stringify(file));
    return { document, group: atom(document, "CONH") };
  };
  const hidden = (document: ChemDraftDocument, atomId: string) => JSON.stringify((unknownOf(document).cdxmlAbbreviations ?? [])
    .filter(({ atomIds }) => atomIds.includes(atomId)));

  it("a label of another group strips the hidden fragment from both forms, so the exporter cannot bring it back", () => {
    const { document, group } = legacy();
    expect(hidden(document, group.id)).toContain('"sourceNode"');
    expect(hidden(document, group.id)).toMatch(/"fragment":\[/);
    const carbons = cdxml(document).contents.match(/Isotope="13"/g)!.length;
    const over = type(document, group.id, "Ph");
    expect(over.message).toContain('group "CONH"');
    const [record] = (unknownOf(over.document).cdxmlAbbreviations ?? []).filter(({ atomIds }) => atomIds.includes(group.id)) as unknown as
      { source: { kids: { name: string }[] }; sourceNode: { children: Record<string, unknown>[] } }[];
    // The record stays for the label's kind, in both forms, without what it hid.
    expect(record!.sourceNode.children.length).toBeGreaterThan(0);
    expect(record!.sourceNode.children.some(child => Object.hasOwn(child, "fragment"))).toBe(false);
    expect(record!.source.kids.some(child => child.name === "fragment")).toBe(false);
    expect(hidden(over.document, group.id)).not.toMatch(/"fragment"/);
    expect(cdxml(over.document).contents.match(/Isotope="13"/g)).toHaveLength(carbons - 1);
    expect(cdxml(over.document).contents).not.toMatch(/<n [^>]*NodeType="ExternalConnectionPoint"[^>]*\/>[^]*CONH/);
  });

  it("a record that kept the hidden fragment only in the parser's form (empty codec kids) is stripped too, so the exporter cannot bring it back", () => {
    const { document, group } = legacy(unknown => {
      for (const record of unknown.cdxmlAbbreviations as unknown as { source: unknown; sourceNode?: unknown }[]) {
        if (record.sourceNode) record.source = { name: "n", attrs: {}, kids: [], text: "" };
      }
    });
    const [before] = (unknownOf(document).cdxmlAbbreviations ?? []).filter(({ atomIds }) => atomIds.includes(group.id)) as unknown as
      { source: { kids: unknown[] }; sourceNode: { children: Record<string, unknown>[] } }[];
    // Not vacuous: the fragment is in the parser's form alone.
    expect(before!.source.kids).toEqual([]);
    expect(before!.sourceNode.children.some(child => Object.hasOwn(child, "fragment"))).toBe(true);
    const carbons = cdxml(document).contents.match(/Isotope="13"/g)!.length;
    const over = type(document, group.id, "Ph");
    expect(over.message).toContain('group "CONH"');
    const [record] = (unknownOf(over.document).cdxmlAbbreviations ?? []).filter(({ atomIds }) => atomIds.includes(group.id)) as unknown as
      { sourceNode: { children: Record<string, unknown>[] } }[];
    expect(record!.sourceNode.children.some(child => Object.hasOwn(child, "fragment"))).toBe(false);
    expect(hidden(over.document, group.id)).not.toMatch(/"fragment"/);
    expect(cdxml(over.document).contents.match(/Isotope="13"/g)).toHaveLength(carbons - 1);
  });

  it("an attachment entry that names the retyped atom but has neither attachment field is left untouched", () => {
    const { document, group } = legacy((unknown, groupAtomId) => {
      unknown.cdxmlAbbreviationAttachmentsByBondId = { ...(unknown.cdxmlAbbreviationAttachmentsByBondId as object),
        named: { fromAtomId: groupAtomId, toAtomId: "atom_900", note: "kept" }, namedEnd: { fromAtomId: "atom_901", toAtomId: groupAtomId } };
    });
    const over = type(document, group.id, "Ph");
    const after = unknownOf(over.document).cdxmlAbbreviationAttachmentsByBondId as Record<string, unknown>;
    expect(after.named).toEqual({ fromAtomId: group.id, toAtomId: "atom_900", note: "kept" });
    expect(after.namedEnd).toEqual({ fromAtomId: "atom_901", toAtomId: group.id });
    // An entry that does carry the group's attachment still loses it.
    const before = unknownOf(document).cdxmlAbbreviationAttachmentsByBondId as Record<string, Record<string, unknown>>;
    const carrying = Object.keys(before).filter(key => !["named", "namedEnd"].includes(key) && (before[key]!.fromAtomId === group.id || before[key]!.toAtomId === group.id));
    expect(carrying.length).toBeGreaterThan(0);
    for (const key of carrying) {
      const entry = after[key] as { fromAtomId?: string; toAtomId?: string; BeginAttach?: string; EndAttach?: string } | undefined;
      if (entry?.fromAtomId === group.id) expect(entry.BeginAttach).toBeUndefined();
      if (entry?.toAtomId === group.id) expect(entry.EndAttach).toBeUndefined();
    }
  });

  it("an attachment map with a null entry, an entry of another shape and one without attachment fields is never thrown on, and those entries stay", () => {
    const { document, group } = legacy(unknown => {
      unknown.cdxmlAbbreviationAttachmentsByBondId = { ...(unknown.cdxmlAbbreviationAttachmentsByBondId as object), ghost: null, seven: 7,
        bare: { note: "kept" }, other: { fromAtomId: "atom_900", toAtomId: "atom_901", BeginAttach: "3" }, list: ["x"] };
    });
    const before = unknownOf(document).cdxmlAbbreviationAttachmentsByBondId as Record<string, unknown>;
    expect(before).toMatchObject({ ghost: null, seven: 7 });
    let over!: ReturnType<typeof type>;
    expect(() => { over = type(document, group.id, "Ph"); }).not.toThrow();
    const after = unknownOf(over.document).cdxmlAbbreviationAttachmentsByBondId as Record<string, unknown>;
    expect(after).toMatchObject({ ghost: null, seven: 7, bare: { note: "kept" }, other: before.other, list: ["x"] });
    // The group's own connection point goes with what it hid.
    expect(Object.entries(before).filter(([, entry]) => (entry as { fromAtomId?: string } | null)?.fromAtomId === group.id
      || (entry as { toAtomId?: string } | null)?.toAtomId === group.id).length).toBeGreaterThan(0);
    for (const [id, entry] of Object.entries(after)) {
      const named = entry as { fromAtomId?: string; toAtomId?: string; BeginAttach?: string; EndAttach?: string } | null;
      if (named?.fromAtomId === group.id) expect(named.BeginAttach).toBeUndefined();
      if (named?.toAtomId === group.id) expect(named.EndAttach).toBeUndefined();
      expect(id).not.toBe("");
    }
  });

  it("a map that is no map at all is left as it is", () => {
    for (const value of [null, 5, "map", ["x"]]) {
      const { document, group } = legacy(unknown => { unknown.cdxmlAbbreviationAttachmentsByBondId = value; });
      let over!: ReturnType<typeof type>;
      expect(() => { over = type(document, group.id, "Ph"); }).not.toThrow();
      expect(unknownOf(over.document).cdxmlAbbreviationAttachmentsByBondId).toEqual(value);
    }
  });
});

describe("a copy of part of a molecule drops the records of groups it does not hold whole", () => {
  const copyOf = (document: ChemDraftDocument, atoms: MoleculeAtom[]) => (createSelectionClipboardPayload(document,
    [{ objectId: moleculeOf(document).id, atomIds: atoms.map(({ id }) => id), bondIds: [] } as never])!.objects as MoleculeObject[])[0]!;
  const records = (molecule: MoleculeObject) => ((molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations ?? []) as unknown as
    { atomIds: string[]; superatomIndex?: number }[];
  /** The opened file with `extra` source records added to its molecule. */
  const withRecords = (extra: (document: ChemDraftDocument) => object[]) => {
    const document = opened();
    const file = JSON.parse(serializeDocument(document));
    const molecule = file.pages[0].objects.find((object: { type: string }) => object.type === "molecule") as MoleculeObject;
    const template = ((molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations as { source: unknown }[])[0]!;
    (molecule.compatibility!.unknown as Unknown).cdxmlAbbreviations!.push(...extra(document).map(record => ({ ...structuredClone(template), ...record })) as never[]);
    return opened(JSON.stringify(file));
  };

  it("a record that names no atom is not carried: an empty list is whole in every copy", () => {
    const document = withRecords(() => [{ atomIds: [], expanded: false }]);
    expect(records(moleculeOf(document)).some(({ atomIds }) => atomIds.length === 0)).toBe(true);
    const part = copyOf(document, [atom(document, "F")]);
    expect(records(part).some(({ atomIds }) => atomIds.length === 0)).toBe(false);
    const whole = copyOf(document, moleculeOf(document).atoms);
    expect(records(whole).some(({ atomIds }) => atomIds.length === 0)).toBe(false);
  });

  it("a record whose group stayed behind is not carried with its index stripped", () => {
    const document = withRecords(document => [{ atomIds: [atom(document, "F").id], expanded: true, superatomIndex: 0 }]);
    expect(records(moleculeOf(document)).some(({ superatomIndex }) => superatomIndex === 0)).toBe(true);
    // F is in the copy, the OMe group (index 0) is not.
    const part = copyOf(document, [atom(document, "F")]);
    expect(part.superatoms).toEqual([]);
    expect(records(part).filter(({ atomIds }) => atomIds.includes(atom(document, "F").id))).toEqual([]);
    expect(records(part).some(record => "superatomIndex" in record)).toBe(false);
  });

  it("a record of a group the copy holds whole still names its group, by its place in the copy", () => {
    const document = opened();
    const group = moleculeOf(document).superatoms[0]!;
    const members = moleculeOf(document).atoms.filter(({ id }) => group.atomIds!.includes(id));
    const part = copyOf(document, members);
    expect(part.superatoms).toHaveLength(1);
    expect(records(part).filter(({ superatomIndex }) => superatomIndex !== undefined).map(({ superatomIndex }) => superatomIndex)).toEqual([0]);
  });
});

describe("a file that is opened and saved unchanged", () => {
  const root = path(__dirname, "../../..");
  const fixtures = ["packages/fixtures/cdxml", "packages/fixtures/open-double-bonds", "packages/chem-core/src/__fixtures__/compat", "apps/desktop/src/__fixtures__"]
    .flatMap(folder => readdirSync(path(root, folder)).filter(name => /\.(cdxml|chemdraft)$/.test(name)).map(name => `${folder}/${name}`));
  const refusedOnPurpose = new Map([
    ["packages/fixtures/cdxml/empty-page.cdxml", "An empty CDXML page has no supported visible objects to open."],
    ["packages/chem-core/src/__fixtures__/compat/unknown-chem-field.chemdraft", "An undeclared chemistry field is refused because chemical identity cannot be preserved."]
  ]);

  it.each(["this suite's own source", ...fixtures])("keeps every record it was opened with: %s", name => {
    const contents = name.startsWith("packages") || name.startsWith("apps") ? readFileSync(path(root, name), "utf8") : source;
    const opened = openNativeDocument(contents);
    const expectedRefusal = refusedOnPurpose.get(name);
    if (!opened.document) {
      expect(expectedRefusal, `${name} was unexpectedly refused: ${opened.warnings.map(warning => warning.message).join("; ")}`).toBeDefined();
      return;
    }
    expect(expectedRefusal, `${name} is listed as refused on purpose, but it opened`).toBeUndefined();
    const { document } = opened;
    const stored = (pages: ChemDraftDocument["pages"]) => JSON.stringify(pages.flatMap(page => page.objects).map(object => object.type === "molecule"
      ? [object.superatoms, object.rGroups, object.compatibility?.unknown, object.style.atomLabelColors, object.style.bondColors] : object.id));
    if (contents.startsWith("{")) expect(stored(document.pages)).toBe(stored(JSON.parse(contents).pages));
    const saved = serializeDocument(document);
    expect(stored(JSON.parse(saved).pages)).toBe(stored(document.pages));
    expect(stored(openNativeDocument(saved).document!.pages)).toBe(stored(document.pages));
  });
});
