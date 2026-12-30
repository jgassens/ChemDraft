import { afterEach, describe, expect, it, vi } from "vitest";
import { exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { cdxElementFromOrderedTree, writeCdx } from "../../cdx-compat/src/cdxBinary";
import { parseCdxml } from "../../cdx-compat/src/cdxmlXml";
import {
  NativeDocumentReadError, applyPatch, applyPatches, createEmptyDocument, moleculeToMolfileV3000, readDocument, serializeDocument,
  serializeDocumentWithWarnings, withoutDeletedPartRecords, type ChemDraftDocument, type DocumentPatch, type MoleculeAtom, type MoleculeObject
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
/**
 * Every id a molecule's records name, anywhere in its style and compatibility bag: the keys of maps and the strings of
 * lists, and those nested in records, each word of each string. (A map keyed by ids is only one place an id is kept.)
 */
const recordIds = ({ style, compatibility }: MoleculeObject) => {
  const found = new Set<string>();
  const visit = (value: unknown) => {
    if (typeof value === "string") for (const word of value.split(/[\s|:,()]+/)) found.add(word);
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { found.add(key); visit(item); }
  };
  visit(style);
  visit(compatibility?.unknown ?? {});
  return [...found];
};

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
  // points). Ac spells the same group. A scheme on the page makes the reader keep the ids the file gave its atoms and bonds.
  const acetyl = `<CDXML><page id="1"><scheme id="90"/><fragment id="2"><n id="3" p="40 70" Element="9"/>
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
    // The map this test compares is really there: the fluorine's and the group's atoms have the ids the file gave them.
    expect(before.compatibility!.unknown.cdxmlAtomIdsByAtomId).toEqual(expect.objectContaining({ [group.id]: "5" }));
    expect(Object.keys(before.compatibility!.unknown.cdxmlAtomIdsByAtomId as object)).toHaveLength(before.atoms.length);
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

  it("and a dead group whose stored structure may hold chemistry stays, and is named", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(file({ expandedStructureFormat: "smiles", expandedStructure: "[13CH3]O" }));
    expect(read.warnings).toContainEqual(expect.objectContaining({ code: "NATIVE_DELETED_PART_RECORDS_RETIRED",
      message: expect.stringContaining('the structure stored for group "G1"') }));
    const saved = JSON.parse(serializeDocument(read.document)).pages[0].objects[0].superatoms;
    expect(saved[0]).toEqual({ label: "G1", atomIds: ["dead"], expandedStructureFormat: "smiles", expandedStructure: "[13CH3]O",
      attachmentPoints: [], warnings: [] });
    expect(saved[1].futureNote).toBe("kept");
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
    const hidden = moleculeToMolfileV3000(molecule(), { kekuleBondOrders: new Map() }).contents;
    const lost = withoutDeletedPartRecords(molecule({ ...withoutC, superatoms: [{ label: "OMe", atomIds: ["b", "c"], expandedStructure: hidden,
      expandedStructureFormat: "molfile-v3000", attachmentPoints: [], warnings: [] }] })).superatoms[0]!;
    expect(lost.atomIds).toEqual(["b", "gone"]);
    expect(warningsOf(lost)).toEqual([expect.stringMatching(/The label remains in the native document\.$/)]);
  });

  it("a group kept because of what its structure may hold still holds its source data", () => {
    const group = { label: "OMe", atomIds: ["b", "c"], expandedStructure: "OC", expandedStructureFormat: "smiles" as const, attachmentPoints: [], warnings: [] };
    const kept = withoutDeletedPartRecords(molecule({ ...withoutC, superatoms: [group] })).superatoms[0]!;
    expect(kept).toEqual(group);
    expect(warningsOf(kept)).toEqual([expect.stringMatching(/The label and source data remain in the native document\.$/)]);
  });

  it("a group naming an atom that is gone, never cleaned, still holds its source data", () => {
    const group = { label: "OMe", atomIds: ["b", "x"], expandedStructure: "OC", expandedStructureFormat: "smiles" as const, attachmentPoints: [], warnings: [] };
    expect(warningsOf(group)).toEqual([expect.stringMatching(/The label and source data remain in the native document\.$/)]);
  });
});

describe("7. a newer file is checked as it was written, before any record of a deleted part is retired", () => {
  const file = (group: Record<string, unknown>, ignorable: string[] = []) => {
    const source = JSON.parse(JSON.stringify({ ...createEmptyDocument(), formatVersion: "1.3.0", minAppVersion: "1.3.0",
      ...(ignorable.length ? { ignorableFields: ignorable } : {}) }));
    source.pages[0].objects.push({ ...molecule(), atoms: [atom("a")], bonds: [], superatoms: [group] });
    return source;
  };
  const dead = { label: "G", atomIds: ["deleted"], attachmentPoints: [], warnings: [], futureIsotope: 13 };
  const alive = { ...dead, atomIds: ["a"] };
  const refusal = (source: unknown) => {
    try { readDocument(source); } catch (error) { return error as NativeDocumentReadError; }
    return undefined;
  };

  it("a group about to be retired holding chemistry this version does not know is refused, as the same group of a living atom is", () => {
    const living = refusal(file(alive)), retiring = refusal(file(dead));
    expect(living).toBeInstanceOf(NativeDocumentReadError);
    expect(living!.code).toBe("NATIVE_UNSUPPORTED_CHEMISTRY");
    expect(retiring).toBeInstanceOf(NativeDocumentReadError);
    expect(retiring!.code).toBe(living!.code);
    expect(retiring!.path).toEqual(living!.path);
    expect(retiring!.originalValue).toBe(13);
  });

  it("declared ignorable, the field is read as for any group; the group goes, and the warning says its field was lost with it, naming the object", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(file(dead, ["pages.*.objects.*[type=molecule].superatoms.*.futureIsotope"]));
    expect(moleculeOf(read.document).superatoms).toEqual([]);
    const lost = read.warnings.find(({ code }) => code === "NATIVE_FIELD_LOST_WITH_RETIRED_RECORD");
    expect(lost).toMatchObject({ path: ["pages", 0, "objects", 0, "superatoms", 0, "futureIsotope"] });
    // Nothing was preserved, so it does not say "Preserved"; it names the field, the object and the reason.
    expect(lost!.message).toBe("The field pages.0.objects.0.superatoms.0.futureIsotope of a newer version in object m was not kept: it belonged to a record naming an atom, bond or group that the molecule no longer has, and that record was retired.");
    expect(read.warnings.map(({ code }) => code)).not.toContain("NATIVE_UNKNOWN_FIELD_PRESERVED");
    expect(serializeDocumentWithWarnings(read.document).warnings).toEqual([]);
  });

  it("an unsupported value in a group about to be retired is warned about as it is without the retirement", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const group = { ...dead, futureIsotope: undefined, expandedStructureFormat: "future-format", expandedStructure: "x" };
    const living = readDocument(file({ ...group, atomIds: ["a"] })).warnings.map(({ code, path }) => [code, path]);
    const retiring = readDocument(file(group)).warnings.filter(({ code }) => code !== "NATIVE_DELETED_PART_RECORDS_RETIRED").map(({ code, path }) => [code, path]);
    expect(living).toEqual([["NATIVE_CHEMISTRY_ENUM_FALLBACK", ["pages", 0, "objects", 0, "superatoms", 0, "expandedStructureFormat"]]]);
    expect(retiring).toEqual(living);
  });
});

describe("8. an edit that retires a record keeps what a newer version's file holds for the elements beside it", () => {
  const labelled = (ends: unknown) => {
    const source = JSON.parse(JSON.stringify({ ...createEmptyDocument(), formatVersion: "1.3.0", minAppVersion: "1.3.0",
      ignorableFields: ["pages.*.objects.*[type=molecule].atoms.*.labelEnds.*.tip", "pages.*.objects.*[type=molecule].superatoms.*.futureNote",
        "pages.*.objects.*[type=molecule].superatoms.*.attachmentPoints.*.futureNote"] }));
    source.pages[0].objects.push({ ...molecule(), atoms: [{ ...atom("x"), element: "CONH", labelEnds: ends }, atom("a"), atom("c")],
      bonds: [bond("xa", "x", "a"), bond("xc", "x", "c")] });
    return source;
  };
  const ends = [{ text: "CO", atomId: "a" }, { text: "NH", atomId: "c", tip: "live" }];
  const saved = (document: ChemDraftDocument) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { contents, warnings } = serializeDocumentWithWarnings(document);
    return { warnings, molecule: JSON.parse(contents).pages[0].objects[0] };
  };
  const withoutA = (read: ChemDraftDocument, extra: Partial<MoleculeObject> = {}) =>
    applyPatch(read, update({ atoms: moleculeOf(read).atoms.filter(({ id }) => id !== "a"), bonds: moleculeOf(read).bonds.filter(({ id }) => id !== "xa"), ...extra }));

  it("1.3.0 file, CONH with label ends naming a and c, a tip on the c end: delete a and its bond, save: the tip is kept, with no warning", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(labelled(ends));
    expect(read.warnings.map(({ code }) => code)).toEqual(["NATIVE_UNKNOWN_FIELD_PRESERVED"]);
    const edited = withoutA(read.document);
    // The end that named a no longer names it; the other end is as it was
    expect(moleculeOf(edited).atoms[0]!.labelEnds).toEqual([{ text: "CO" }, { text: "NH", atomId: "c" }]);
    const { warnings, molecule: written } = saved(edited);
    expect(warnings).toEqual([]);
    expect(written.atoms[0].labelEnds).toEqual([{ text: "CO" }, { text: "NH", atomId: "c", tip: "live" }]);
  });

  it("and the same file reopened after the save reads the same, tip included", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const edited = withoutA(readDocument(labelled(ends)).document);
    const again = readDocument(JSON.parse(serializeDocument(edited)));
    expect(JSON.parse(serializeDocument(again.document)).pages[0].objects[0].atoms[0].labelEnds[1].tip).toBe("live");
  });

  it("a file that already holds the dead id on an end, opened and saved at once: the other end keeps its field too", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(labelled([{ text: "CO", atomId: "deleted" }, { text: "NH", atomId: "c", tip: "live" }]));
    expect(moleculeOf(read.document).atoms[0]!.labelEnds).toEqual([{ text: "CO" }, { text: "NH", atomId: "c" }]);
    const { warnings, molecule: written } = saved(read.document);
    expect(warnings).toEqual([]);
    expect(written.atoms[0].labelEnds).toEqual([{ text: "CO" }, { text: "NH", atomId: "c", tip: "live" }]);
  });

  it("any other edit of the array still drops what is kept for it, with a warning: a label typed over by hand", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = readDocument(labelled(ends)).document, atoms = moleculeOf(read).atoms;
    const edited = applyPatch(read, update({ atoms: atoms.map(item => item.id === "x" ? { ...item, labelEnds: [{ text: "CX", atomId: "a" }, { text: "NH", atomId: "c" }] } : item) }));
    const { warnings, molecule: written } = saved(edited);
    expect(warnings.map(({ code }) => code)).toEqual(["NATIVE_EXTENSION_DATA_DROPPED"]);
    expect(written.atoms[0].labelEnds[1]).toEqual({ text: "NH", atomId: "c" });
  });

  it("the group after a group the edit retires keeps its field of a newer version, though it now stands one place earlier", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const source = labelled(undefined);
    Object.assign(source.pages[0].objects[0], { atoms: [atom("a"), atom("c"), atom("d")], bonds: [],
      superatoms: [{ label: "G1", atomIds: ["a"], attachmentPoints: [], warnings: [] }, { label: "G2", atomIds: ["c"], attachmentPoints: [], warnings: [], futureNote: "kept" },
        { label: "G3", atomIds: ["d"], attachmentPoints: [], warnings: [] }] });
    const read = readDocument(source).document;
    // G1 loses its only atom and goes; G2 and G3 move up
    const edited = applyPatch(read, update({ atoms: moleculeOf(read).atoms.filter(({ id }) => id !== "a") }));
    expect(moleculeOf(edited).superatoms.map(({ label }) => label)).toEqual(["G2", "G3"]);
    const { warnings, molecule: written } = saved(edited);
    expect(warnings).toEqual([]);
    expect(written.superatoms.map(({ label, futureNote }: { label: string; futureNote?: string }) => [label, futureNote])).toEqual([["G2", "kept"], ["G3", undefined]]);
  });

  it("an anchor's field of a newer version stays when another anchor of its group loses a dead bond id", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const source = labelled(undefined);
    Object.assign(source.pages[0].objects[0], { atoms: [atom("a"), atom("b")], bonds: [bond("ab", "a", "b")],
      superatoms: [{ label: "G", atomIds: ["a"], warnings: [], attachmentPoints: [{ kind: "atom", objectId: "m", atomId: "a", bondId: "ab" },
        { kind: "atom", objectId: "m", atomId: "b", futureNote: "kept" }] }] });
    const read = readDocument(source).document;
    const edited = applyPatch(read, update({ bonds: [] }));
    expect(moleculeOf(edited).superatoms[0]!.attachmentPoints).toEqual([{ kind: "atom", objectId: "m", atomId: "a" }, { kind: "atom", objectId: "m", atomId: "b" }]);
    const { warnings, molecule: written } = saved(edited);
    expect(warnings).toEqual([]);
    expect(written.superatoms[0].attachmentPoints[1].futureNote).toBe("kept");
  });
});

describe("9. a batch keeps what it noted by page, then by object: an id may hold any character", () => {
  it("page 'p<NUL>x' with object 'm' and page 'p' with object 'x<NUL>m' are two molecules, not one", () => {
    const base = createEmptyDocument(), page = base.pages[0]!;
    const colours = { atomLabelColors: { c: "red" } };
    const first = molecule({ style: colours }), second = { ...molecule({ style: colours }), id: "x\u0000m" };
    const document = { ...base, pages: [{ ...page, id: "p\u0000x", objects: [first] }, { ...page, id: "p", objects: [second] }] };
    // The first molecule loses c and gets it back, so the old colour of c is retired. The second molecule only changes a bond's
    // colour: c is still its atom, so its colour stays. Were the batch to file both under one key (the page and the object
    // joined with a NUL give "p<NUL>x<NUL>m" for both), the second would be cleaned of c as the first was.
    const after = applyPatches(document, [update(withoutC, "m"), update(withC, "m"), update({ style: { ...colours, bondColors: { ab: "blue" } } }, "x\u0000m")]);
    expect((after.pages[0]!.objects[0] as MoleculeObject).style).toEqual({});
    expect((after.pages[1]!.objects[0] as MoleculeObject).style).toEqual({ ...colours, bondColors: { ab: "blue" } });
  });

  it("a molecule is remembered as it was when the batch first met it, whatever patches follow", () => {
    // Before the batch c is green. The first patch writes c as purple (the batch's own colour), the second removes c and the
    // third gives it out again. Measured from where the batch first met the molecule, the green of c was there before and
    // is retired, and what the batch wrote for c stays. Measured from the molecule as the second patch found it, the purple
    // would be taken for an old record and retired.
    const before = drawn(molecule({ style: { atomLabelColors: { a: "blue", c: "green" } } }));
    const after = applyPatches(before, [update({ style: { atomLabelColors: { a: "blue", c: "purple", b: "red" } } }), update(withoutC), update(withC)]);
    expect(moleculeOf(after).style).toEqual({ atomLabelColors: { a: "blue", b: "red", c: "purple" } });
  });
});

describe("10. the cleaning's work grows with the molecule, counted, not timed", () => {
  const hasOwnCalls = (count: number) => {
    const ids = Array.from({ length: count }, (_, index) => `a${index}`), atoms = ids.map(id => atom(id));
    const flat = { v: 1, atoms: Object.fromEntries(ids.map(id => [id, [0, 0]])), joined: ids.map(id => ({ [id]: [5, 5] })), graph: "g", seen: "s" };
    const before = drawn(molecule({ atoms, bonds: [], compatibility: { warnings: [], unknown: { flatDrawing: flat } } }));
    const spy = vi.spyOn(Object, "hasOwn");
    const after = applyPatches(before, [update({ atoms: atoms.slice(0, 1), bonds: [] }), update({ atoms, bonds: [] })]);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    // every joined position of an atom the batch removed and gave out again was dropped
    expect(unknownOf(after).flatDrawing).toEqual({ ...flat, atoms: { a0: [0, 0] }, joined: [{ a0: [5, 5] }, ...ids.slice(1).map(() => ({}))] });
    return calls;
  };

  it("flat positions: N joined maps and N atoms given out again take N times the work, not N squared", () => {
    const small = hasOwnCalls(1_000), large = hasOwnCalls(4_000);
    // Object.hasOwn is how a map is asked whether it holds an atom: once for each (atom, map) pair, searching every map for
    // each atom, 16 times as often for four times the atoms. Indexing the positions once asks no more than the atoms there are.
    expect(large).toBeLessThanOrEqual(6 * Math.max(small, 1_000));
  });
});
