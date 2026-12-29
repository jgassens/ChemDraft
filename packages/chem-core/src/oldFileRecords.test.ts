import { afterEach, describe, expect, it, vi } from "vitest";
import { exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { cdxElementFromOrderedTree, writeCdx } from "../../cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../cdx-compat/src/cdxmlXml";
import {
  applyPatch, applyPatches, createEmptyDocument, readDocument, serializeDocument, serializeDocumentWithWarnings, withoutDeletedPartRecords,
  type ChemDraftDocument, type DocumentPatch, type MoleculeAtom, type MoleculeObject
} from "./index";

/**
 * An atom or bond number is never handed out twice with what was filed under it: no record of a dead atom, bond or group
 * reaches the next part that gets the number, in native or imported files. One block per finding of the 1.2.7 review.
 */

afterEach(() => vi.restoreAllMocks());

const atom = (id: string, element = "C"): MoleculeAtom => ({ id, element, x: 0, y: 0, formalCharge: 0 });
const bond = (id: string, fromAtomId: string, toAtomId: string) => ({ id, fromAtomId, toAtomId, order: "single" as const });
const molecule = (changes: Partial<MoleculeObject> = {}): MoleculeObject => ({
  id: "m", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structure: "", structureFormat: "unknown",
  atoms: ["a", "b", "c"].map(id => atom(id)), bonds: [bond("ab", "a", "b"), bond("bc", "b", "c")], superatoms: [], rGroups: [], ...changes
});
const withoutC = { atoms: ["a", "b"].map(id => atom(id)), bonds: [bond("ab", "a", "b")] };
const withC = { atoms: ["a", "b", "c"].map(id => atom(id)), bonds: [bond("ab", "a", "b"), bond("bc", "b", "c")] };
const drawn = (object: MoleculeObject): ChemDraftDocument => {
  const document = createEmptyDocument();
  return applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object });
};
const moleculeOf = (document: ChemDraftDocument) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const update = (changes: Partial<MoleculeObject>, objectId = "m"): DocumentPatch => ({ op: "updateObject", objectId, changes });
const unknownOf = (document: ChemDraftDocument) => moleculeOf(document).compatibility?.unknown ?? {};
const cdxml = (document: ChemDraftDocument) => exportDocumentToCdxml(document, { embedNativePayload: false });
/** Every id a molecule's records are kept under, in its compatibility bag and its style. */
const recordIds = ({ style, compatibility }: MoleculeObject) => [style, compatibility?.unknown ?? {}].flatMap(holder =>
  Object.values(holder).flatMap(value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : []));

describe("1. an opened CDXML or CDX file holds nothing of a bond it skipped", () => {
  // Bond 10 joins atom 5 to no atom: it is skipped, after the reader has noted its red colour (index 4), its source id
  // (kept for every bond, because of the bracketed group) and its order of 0.5, which ChemDraft does not draw.
  const file = `<CDXML><colortable><color r="1" g="1" b="1"/><color r="0" g="0" b="0"/><color r="1" g="0" b="0"/></colortable>
    <page id="1"><fragment id="2"><n id="5" p="10 10"/><n id="6" p="30 10"/><n id="7" p="50 10"/>
    <b id="9" B="5" E="6"/><b id="10" B="5" E="99" color="4" Order="0.5"/><b id="11" B="6" E="7" color="4"/></fragment>
    <bracketedgroup id="80" BracketedObjectIDs="7"/></page></CDXML>`;
  const opened = {
    CDXML: () => openChemDraftPayload(file),
    CDX: () => importCdx(writeCdx(cdxElementFromOrderedTree(parseCdxml(file)), []))
  };

  it.each(Object.keys(opened) as (keyof typeof opened)[])("%s: no record names the skipped bond, and the warnings say so by its id", kind => {
    const result = opened[kind](), document = result.document!, read = moleculeOf(document);
    expect(read.bonds.map(({ id }) => id)).toEqual(["bond_001", "bond_003"]);
    expect(read.style.bondColors).toEqual({ bond_003: "#ff0000" });
    expect(read.compatibility!.unknown.cdxmlBondIdsByBondId).toEqual({ bond_001: "9", bond_003: "11" });
    expect(recordIds(read)).not.toContain("bond_002");
    const skipped = result.warnings.find(({ code }) => code === "cdxml.bond_endpoints_invalid")!.message;
    expect(skipped).toMatch(new RegExp(`^Skipped 1 ${kind} bond \\(id 10\\) that did not join two different atoms of the fragment; nothing the file says about it`));
    // The order of bond 10 is not "preserved for export": nothing of it is.
    expect(result.warnings.map(({ code }) => code)).not.toContain("cdxml.bond_order_import_unsupported");

    // The next bond drawn gets number 2 and is neither red nor of order 0.5.
    const next = moleculeOf(applyPatch(document, update({ bonds: [...read.bonds, bond("bond_002", "atom_001", "atom_003")] }, read.id)));
    expect(next.style.bondColors).toEqual({ bond_003: "#ff0000" });
    expect(next.compatibility!.unknown).not.toHaveProperty("cdxmlUnknownBondOrdersByBondId");
    expect(recordIds(next)).not.toContain("bond_002");
    expect(cdxml(applyPatch(document, update({ bonds: [...read.bonds, bond("bond_002", "atom_001", "atom_003")] }, read.id))).contents).not.toContain('Order="0.5"');

    // The file is stable: the first native save is the save after reopening it.
    const first = serializeDocument(document);
    expect(serializeDocument(readDocument(JSON.parse(first)).document)).toBe(first);
  });
});

describe("2. the order of the patches of a batch never decides which records stay", () => {
  // c is removed and given out again within one batch, and a colour for c comes before, between or after.
  const red = update({ style: { atomLabelColors: { c: "red" } } }), gone = update(withoutC), back = update(withC);
  const orders = { "before": [red, gone, back], "between": [gone, red, back], "after": [gone, back, red] };

  it.each(Object.keys(orders) as (keyof typeof orders)[])("a colour the batch writes for the new atom stays, written %s", order => {
    expect(moleculeOf(applyPatches(drawn(molecule()), orders[order])).style).toEqual({ atomLabelColors: { c: "red" } });
  });

  it.each(["before", "after"])("a record of the old atom never passes to the new one, even copied back whole %s", order => {
    // An app or plugin that sends the whole map back, as read before the batch, sends the old atom's colour with it.
    const before = drawn(molecule({ style: { atomLabelColors: { a: "blue", c: "green" } } })), was = serializeDocument(before);
    const copied = update({ style: { atomLabelColors: { a: "blue", c: "green" } } });
    const after = applyPatches(before, order === "before" ? [copied, gone, back] : [gone, back, copied]);
    expect(moleculeOf(after).style).toEqual({ atomLabelColors: { a: "blue" } });
    expect(serializeDocument(before)).toBe(was);
  });

  it("and a molecule the batch adds keeps what the batch gave it, whatever was removed under its id before", () => {
    const document = drawn(molecule({ style: { atomLabelColors: { c: "green" } } }));
    const after = applyPatches(document, [gone, { op: "removeObject", objectId: "m" },
      { op: "addObject", pageId: document.pages[0]!.id, object: molecule({ style: { atomLabelColors: { c: "green" } } }) }]);
    expect(moleculeOf(after).style).toEqual({ atomLabelColors: { c: "green" } });
  });
});

describe("3. typing over a closed group's label keeps the group's records: what the label means is the label grammar's to say", () => {
  // F-CONH-Cl; CONH hides a carbon-13 and records which of its connection points each bond meets.
  const file = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
    <n id="5" p="60 60" NodeType="Fragment" BondOrdering="4 10"><t id="6" p="56 63"><s>CONH</s></t>
     <fragment id="7" ConnectionOrder="26 28"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70" Element="7"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
      <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
    <n id="8" p="100 60" Element="17"/>
    <b id="4" B="3" E="5" EndAttach="1" color="4"/><b id="10" B="5" E="8" BeginAttach="2"/></fragment></page></CDXML>`
    .replace("<CDXML>", '<CDXML><colortable><color r="1" g="1" b="1"/><color r="0" g="0" b="0"/><color r="1" g="0" b="0"/></colortable>');
  // F-COMe; COMe hides an acetyl whose carbonyl carbon is a carbon-13, and stays closed (it declares two connection
  // points). Ac spells the same group.
  const acetyl = `<CDXML><page id="1"><fragment id="2"><n id="3" p="40 70" Element="9"/>
    <n id="5" p="60 60" NodeType="Fragment"><t id="6" p="56 63"><s>COMe</s></t>
     <fragment id="7"><n id="20" p="60 60" Isotope="13"/><n id="21" p="60 40" Element="8"/><n id="24" p="80 70"/><b id="22" B="20" E="21" Order="2"/><b id="25" B="20" E="24"/>
      <n id="26" p="40 70" NodeType="ExternalConnectionPoint"/><b id="27" B="26" E="20"/><n id="28" p="100 60" NodeType="ExternalConnectionPoint"/><b id="29" B="28" E="24"/></fragment></n>
    <b id="4" B="3" E="5"/></fragment></page></CDXML>`;
  const relabel = (document: ChemDraftDocument, id: string, changes: Partial<MoleculeAtom>) => {
    const read = moleculeOf(document);
    return applyPatch(document, update({ atoms: read.atoms.map(item => {
      if (item.id !== id) return item;
      const next = { ...item, ...changes };
      if (changes.labelLiteral === undefined) delete next.labelLiteral;
      return next;
    }) }, read.id));
  };
  const opened = (text = file, label = "CONH") => {
    const document = openChemDraftPayload(text).document!;
    return { document, group: moleculeOf(document).atoms.find(({ element }) => element === label)! };
  };
  const waits = "waits for fault 3's single label reading";

  it.todo(`CONH typed over with N, then CONH again, does not revive the hidden carbon-13 (${waits})`);
  it.todo(`CONH typed over with CO2H, then CONH again, does not revive the hidden carbon-13 (${waits})`);
  it.todo(`typing an element over CONH retires its source record and the connection points its bonds met (${waits})`);
  it.todo(`a file saved by an older version with CONH typed over by N opens without the group, naming the carbon-13 (${waits})`);

  it("typing Ac over a bonded COMe (the same group, another spelling) keeps its carbon-13 and its source", () => {
    const { document, group } = opened(acetyl, "COMe"), before = moleculeOf(document);
    const sources = before.compatibility!.unknown.cdxmlAbbreviations as { source: unknown; expanded: boolean }[];
    expect(sources).toEqual([expect.objectContaining({ expanded: false, atomIds: [group.id] })]);
    expect(JSON.stringify(sources[0]!.source)).toContain('"Isotope":"13"');
    for (const labelLiteral of [true, undefined]) {
      const typed = moleculeOf(relabel(document, group.id, { element: "Ac", labelLiteral }));
      expect(typed.compatibility!.unknown.cdxmlAbbreviations).toEqual(sources);
      expect(typed.compatibility!.unknown.cdxmlAtomIdsByAtomId).toEqual(before.compatibility!.unknown.cdxmlAtomIdsByAtomId);
    }
  });

  it("an element typed over CONH keeps the record, the atom, its bonds and their other records", () => {
    const { document, group } = opened(), before = moleculeOf(document);
    const after = moleculeOf(relabel(document, group.id, { element: "N", labelLiteral: undefined }));
    expect(after.compatibility!.unknown).toEqual(before.compatibility!.unknown);
    expect(after.atoms.map(({ id }) => id)).toEqual(before.atoms.map(({ id }) => id));
    expect(after.bonds).toEqual(before.bonds);
    expect(after.style).toEqual(before.style);
  });

  it("a group label typed over it keeps the record, for the writer to leave the hidden structure out with a warning", () => {
    const { document, group } = opened();
    const typed = relabel(document, group.id, { element: "Ph", labelLiteral: true });
    expect(moleculeOf(typed).compatibility!.unknown.cdxmlAbbreviations).toEqual(moleculeOf(document).compatibility!.unknown.cdxmlAbbreviations);
    const written = cdxml(typed);
    expect(written.contents).not.toContain("Isotope");
    expect(written.warnings.map(({ code }) => code)).toContain("cdxml.abbreviation_expansion_not_written");
  });

  it("an unchanged label, or one typed over and back within one batch, keeps the group", () => {
    const { document, group } = opened(), read = moleculeOf(document);
    const moved = moleculeOf(applyPatch(document, update({ atoms: read.atoms.map(item => item.id === group.id ? { ...item, x: item.x + 5 } : item) }, read.id)));
    expect(moved.compatibility!.unknown.cdxmlAbbreviations).toEqual(read.compatibility!.unknown.cdxmlAbbreviations);
    const typed = (element: string) => update({ atoms: read.atoms.map(item => item.id === group.id ? { ...item, element } : item) }, read.id);
    expect(moleculeOf(applyPatches(document, [typed("N"), typed("CONH")])).compatibility!.unknown.cdxmlAbbreviations)
      .toEqual(read.compatibility!.unknown.cdxmlAbbreviations);
  });
});

describe("4. every record kept under an atom or bond id goes with it", () => {
  const records = (): Partial<MoleculeObject> => ({
    style: { atomLabelFontSizes: { a: 12, c: 20 }, atomLabelFontWeights: { c: 700 }, atomLabelBackgroundColors: { c: "#ffff00" },
      bondStrokeWidths: { bc: 3 }, atomIndicatorShowQueryByAtomId: { c: true }, bondLineCaps: { bc: "round" } },
    compatibility: { warnings: [], unknown: { atomQueriesById: { c: "[C,N]" }, atomQueryIds: ["a", "c"], bondReactionRolesById: { bc: "made" },
      reactionBondIds: ["bc"], atomEnhancedStereoByAtomId: { c: "AND1" }, cdxmlStatedHandMarkedAtomIds: ["c"], futureAtomNotes: { c: "opaque" } } }
  });
  const left = { atomLabelFontSizes: { a: 12 } }, leftUnknown = { atomQueryIds: ["a"], futureAtomNotes: { c: "opaque" } };

  it("deleted, saved, reopened and redrawn: the new atom and bond carry none of them", () => {
    const deleted = applyPatch(drawn(molecule(records())), update(withoutC));
    const redrawn = applyPatch(readDocument(JSON.parse(serializeDocument(deleted))).document, update(withC));
    expect(moleculeOf(redrawn).style).toEqual(left);
    expect(unknownOf(redrawn)).toEqual(leftUnknown);
  });

  it("an opened file that still holds them retires them, and warns for the query, reaction and stereo ones only", () => {
    const file = JSON.parse(serializeDocument(drawn(molecule(records()))));
    Object.assign(file.pages[0].objects[0], withoutC);
    const read = readDocument(file);
    expect(moleculeOf(read.document).style).toEqual(left);
    expect(unknownOf(read.document)).toEqual(leftUnknown);
    const retired = read.warnings.filter(({ code }) => code === "NATIVE_DELETED_PART_RECORDS_RETIRED");
    expect(retired).toHaveLength(1);
    expect(retired[0]!.path).toEqual(["pages", 0, "objects", 0]);
    for (const named of ["a query of atom c (atomQueriesById)", "a query of atom c (atomQueryIds)", "a reaction role of bond bc (bondReactionRolesById)",
      "a reaction role of bond bc (reactionBondIds)", "enhanced stereochemistry of atom c (atomEnhancedStereoByAtomId)"]) {
      expect(retired[0]!.message).toContain(named);
    }
    expect(retired[0]!.message).not.toMatch(/atomLabel|bondStroke|bondLineCaps|Indicator|StatedHand/);
  });

  it("a molecule with nothing to retire comes back as the same object", () => {
    const whole = molecule(records());
    expect(withoutDeletedPartRecords(whole)).toBe(whole);
  });
});

describe("5. a newer version's preserved field survives an opening and a save", () => {
  const file = (dead: Partial<MoleculeObject["superatoms"][number]> = {}) => {
    const source = JSON.parse(JSON.stringify({ ...createEmptyDocument(), formatVersion: "1.3.0", minAppVersion: "1.3.0",
      ignorableFields: ["pages.*.objects.*[type=molecule].superatoms.*.futureNote"] }));
    source.pages[0].objects.push({ ...molecule(), atoms: [atom("a")], bonds: [],
      superatoms: [{ label: "G1", atomIds: ["dead"], attachmentPoints: [], warnings: [], ...dead },
        { label: "G2", atomIds: ["a"], attachmentPoints: [], warnings: [], futureNote: "kept" }] });
    return source;
  };

  it("on a group after a group the reader drops: nothing is reported as edited", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(file());
    const saved = serializeDocumentWithWarnings(read.document);
    expect(saved.warnings).toEqual([]);
    expect(JSON.parse(saved.contents).pages[0].objects[0].superatoms).toEqual([{ label: "G2", atomIds: ["a"], attachmentPoints: [], warnings: [], futureNote: "kept" }]);
    // G1 held no chemistry (only a label), so it goes without a warning.
    expect(read.warnings.map(({ code }) => code)).toEqual(["NATIVE_UNKNOWN_FIELD_PRESERVED"]);
  });

  it("and a dropped group whose stored structure held chemistry is named", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(file({ expandedStructureFormat: "smiles", expandedStructure: "[13CH3]O" }));
    expect(read.warnings).toContainEqual(expect.objectContaining({ code: "NATIVE_DELETED_PART_RECORDS_RETIRED",
      message: expect.stringContaining('the structure stored for group "G1" (an isotope)') }));
    expect(JSON.parse(serializeDocument(read.document)).pages[0].objects[0].superatoms[0].futureNote).toBe("kept");
  });
});

describe("6. the cleaning cost grows with the molecule, not with its square", () => {
  it("30,000 one-atom groups, the first deleted: every later group renumbered, half of a 60,000-entry map retired", () => {
    const count = 30_000;
    const atoms = Array.from({ length: count }, (_, index) => atom(`a${index}`));
    const groups = atoms.map(({ id }) => ({ label: "Me", atomIds: [id], attachmentPoints: [], warnings: [] }));
    const big = molecule({ atoms: atoms.slice(1), bonds: [], superatoms: groups,
      style: { atomLabelColors: Object.fromEntries(atoms.flatMap(({ id }, index) => [[id, "red"], [`gone${index}`, "red"]])) },
      compatibility: { warnings: [], unknown: { cdxmlAbbreviations: groups.map(({ atomIds }, superatomIndex) => ({ atomIds, expanded: false, superatomIndex,
        source: { name: "n", attrs: {}, kids: [], text: "" } })) } } });
    let cleaned = big, fastest = Infinity;
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      cleaned = withoutDeletedPartRecords(big);
      fastest = Math.min(fastest, performance.now() - start);
    }
    expect(cleaned.superatoms).toHaveLength(count - 1);
    expect((cleaned.compatibility!.unknown.cdxmlAbbreviations as { superatomIndex: number }[]).at(-1)!.superatomIndex).toBe(count - 2);
    expect(Object.keys(cleaned.style.atomLabelColors as object)).toHaveLength(count - 1);
    // Linear: well under 100 ms. A slice per record (the review's finding 6) took about 1.8 s at this size, and a search of
    // the kept entries for each retired one about 3 s.
    expect(fastest).toBeLessThan(700);
  });
});

describe("a group that lost its atoms is reported as holding what it still holds", () => {
  const warningsOf = (group: MoleculeObject["superatoms"][number], unknown: Record<string, unknown> = {}) =>
    cdxml(drawnWithout(molecule({ superatoms: [group], compatibility: { warnings: [], unknown } }))).warnings
      .filter(({ code }) => code === "cdxml.superatom_not_collapsed").map(({ message }) => message);
  /** A document holding the molecule exactly as given, as a file of a version that never cleaned it would. */
  const drawnWithout = (object: MoleculeObject) => ({ ...createEmptyDocument(), pages: [{ ...createEmptyDocument().pages[0]!, objects: [object] }] });

  it("a group with no atom list keeps its source data", () => {
    expect(warningsOf({ label: "OMe", expandedStructure: "OC", expandedStructureFormat: "smiles", attachmentPoints: [], warnings: [] }))
      .toEqual([expect.stringMatching(/The label and source data remain in the native document\.$/)]);
  });

  it("a group cleaned after losing an atom keeps only its label", () => {
    const lost = withoutDeletedPartRecords(molecule({ ...withoutC, superatoms: [{ label: "OMe", atomIds: ["b", "c"], expandedStructure: "OC",
      expandedStructureFormat: "smiles", attachmentPoints: [], warnings: [] }] })).superatoms[0]!;
    expect(lost.atomIds).toEqual(["b", "gone"]);
    expect(warningsOf(lost)).toEqual([expect.stringMatching(/The label remains in the native document\.$/)]);
  });

  it("a group naming an atom that is gone, never cleaned, still holds its source data", () => {
    const group = { label: "OMe", atomIds: ["b", "x"], expandedStructure: "OC", expandedStructureFormat: "smiles" as const, attachmentPoints: [], warnings: [] };
    expect(warningsOf(group)).toEqual([expect.stringMatching(/The label and source data remain in the native document\.$/)]);
  });
});
