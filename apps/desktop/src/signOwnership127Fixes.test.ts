// Findings F2-F7, F10 and F11 of the review of the 1.2.7 sign rule, each proved through the path the reviewer named: the
// real clipboard preparation and paste, the real Duplicate command, the incoming-sign step every insert runs, the
// commit the window makes, the structure editor's apply, and the open and restore reports. (F1 and F12 need the mounted
// window: signOwnership127Fixes.dom.test.tsx. F8 is in chem-core, F9 in signOwnership127Exports.test.ts.)
// No edit may change an atom's charge or radical count silently: what the opening rule cannot decide, a commit keeps as
// saved, with the uncovered flag where no sign covers it, and the user is told.
import { describe, expect, it } from "vitest";
import {
  applyPatches,
  createEmptyDocument,
  serializeDocument,
  admitParsedDocument,
  type ChemDraftDocument,
  type DocumentObject,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeBond,
  type MoleculeObject
} from "@chemdraft/chem-core";
import {
  nativeSingleBondGraphMetadata,
  nativeSingleBondGraphSmiles,
  phase4Timestamp,
  SIGN_OPENING_REPORT_CODE,
  UNRESOLVED_ELECTRON_MARK_EXPORT_CODE
} from "@chemdraft/document-workflow-core";
import { commitChemistryRefusals } from "./commitChemistryGuard";
import * as workflow from "./documentWorkflow";
import { restoreSessionWarningReports, type OpenWarningsReport } from "./openWarnings";

const NOW = "2026-12-31T00:00:00.000Z";

function atom(id: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element: "C", x, y, formalCharge: 0, ...extra };
}

function molecule(id: string, atoms: MoleculeAtom[], bonds: MoleculeBond[] = []): MoleculeObject {
  const xs = atoms.map(item => item.x), ys = atoms.map(item => item.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {
    id, type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y,
    rotation: 0, style: {}, structureFormat: "unknown", structure: "", atoms, bonds, superatoms: [], rGroups: []
  };
}

type SignOptions = { charge?: number; anchor?: ElectronMarkObject["anchor"]; association?: "explicit" | "unresolved" };

function sign(id: string, cx: number, cy: number, options: SignOptions = {}): ElectronMarkObject {
  return {
    id, type: "electron-mark", markKind: options.charge === undefined ? "radical-dot" : "charge",
    x: cx - 4, y: cy - 4, width: 8, height: 8, rotation: 0, style: {},
    anchor: options.anchor ?? { kind: "point", point: { x: cx, y: cy } },
    ...(options.charge !== undefined ? { charge: options.charge } : {}),
    ...(options.association ? { atomAssociation: options.association } : {})
  };
}

const onAtom = (objectId: string, atomId: string): ElectronMarkObject["anchor"] => ({ kind: "atom", objectId, atomId });

function documentOf(objects: DocumentObject[]): ChemDraftDocument {
  const document = createEmptyDocument({ pageId: "p", now: NOW });
  document.pages[0]!.objects = objects;
  return document;
}

const objectsOf = (document: ChemDraftDocument) => document.pages[0]!.objects;
const marksOf = (document: ChemDraftDocument) =>
  objectsOf(document).filter((object): object is ElectronMarkObject => object.type === "electron-mark");
const moleculesOf = (document: ChemDraftDocument) =>
  objectsOf(document).filter((object): object is MoleculeObject => object.type === "molecule");
const moleculeOf = (document: ChemDraftDocument, id: string) => moleculesOf(document).find(object => object.id === id)!;
const atomOf = (document: ChemDraftDocument, moleculeId: string, atomId: string) =>
  moleculeOf(document, moleculeId).atoms.find(item => item.id === atomId)!;
const select = (document: ChemDraftDocument, ids: readonly string[]) => workflow.selectDocumentObjects(document, "p", [...ids]);
const caption = (id = "caption"): DocumentObject => ({
  id, type: "text", text: "note", spans: [], x: 500, y: 500, width: 40, height: 20, rotation: 0, style: {}
});
const addObjects = (document: ChemDraftDocument, ...objects: DocumentObject[]) =>
  applyPatches(document, objects.map(object => ({ op: "addObject" as const, pageId: "p", object })), { now: phase4Timestamp });

/** File > Open as the window does it: the shared reader, then the install step MainWindow runs. */
function open(contents: string) {
  const opened = workflow.openNativeDocument(contents);
  if (!opened.document) throw new Error("The file did not open");
  const installed = workflow.normalizeCommittedDocument(admitParsedDocument(opened.document), { preserveElectronMarks: true });
  return { installed, signLines: opened.warnings.filter(warning => warning.code === SIGN_OPENING_REPORT_CODE).map(warning => warning.message) };
}

const EXCEED_LINE = "N1: its signs show more charge than it saves; the saved charge is kept.";
const EXCEED_RADICALS_LINE = "C1: its signs show more unpaired electrons than it saves; the saved count is kept.";

/** An N that saves +1 and shows two explicit + signs, as opening leaves it (the saved charge is kept). */
function excessChargeDrawing(): ChemDraftDocument {
  const drawing = open(serializeDocument(documentOf([
    molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
    sign("o1", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" }),
    sign("o2", 200, 215, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
  ])));
  expect(drawing.signLines).toEqual([EXCEED_LINE]);
  expect(atomOf(drawing.installed, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  return drawing.installed;
}

/** A C that saves one unpaired electron and shows two explicit dots, as opening leaves it. */
function excessRadicalDrawing(): ChemDraftDocument {
  const drawing = open(serializeDocument(documentOf([
    molecule("m", [atom("c", 200, 200, { markRadicals: 1 })]),
    sign("d1", 200, 185, { anchor: onAtom("m", "c"), association: "explicit" }),
    sign("d2", 200, 215, { anchor: onAtom("m", "c"), association: "explicit" })
  ])));
  expect(drawing.signLines).toEqual([EXCEED_RADICALS_LINE]);
  expect(atomOf(drawing.installed, "m", "c")).toMatchObject({ formalCharge: 0, markRadicals: 1 });
  return drawing.installed;
}

/** The fields an atom saves, by molecule and atom id. */
const shares = (document: ChemDraftDocument) => moleculesOf(document).flatMap(object =>
  object.atoms.map(({ id, formalCharge, markCharge, markRadicals, markShareUncovered }) =>
    ({ molecule: object.id, id, formalCharge, markCharge, markRadicals, markShareUncovered })));

/** A paste as the window makes it: the real clipboard payload, the real paste, the incoming-sign step, then the commit. */
function paste(before: ChemDraftDocument, ids: readonly string[], point = { x: 420, y: 360 }) {
  const payload = workflow.createSelectionClipboardPayload(select(before, ids))!;
  const pasted = workflow.pasteSelectionClipboardPayload(before, payload, point);
  const inserted = workflow.insertedObjectIds(before, pasted);
  const decided = workflow.withIncomingSignsDecided(pasted, inserted);
  const after = workflow.normalizeCommittedDocument(decided.document, { before });
  const refusals = commitChemistryRefusals({ before, next: decided.document, after, markAtoms: workflow.committedElectronMarkAtoms, operation: "paste" });
  const added = <T extends DocumentObject>(document: ChemDraftDocument, type: T["type"]) =>
    objectsOf(document).filter((object): object is T => object.type === type && inserted.includes(object.id));
  return { pasted, decided, after, refusals, inserted, addedMarks: added<ElectronMarkObject>(after, "electron-mark"),
    addedMolecules: added<MoleculeObject>(after, "molecule") };
}

/** Duplicate as the command runs it, then the commit from the installed document. */
function duplicate(before: ChemDraftDocument, ids: readonly string[]) {
  const warnings: string[] = [];
  const signNotices: { message: string }[] = [];
  const result = workflow.duplicateSelectedDocumentObjects(select(before, ids), undefined, warnings, signNotices as never);
  const inserted = workflow.insertedObjectIds(before, result);
  const after = workflow.normalizeCommittedDocument(result, { before });
  const refusals = commitChemistryRefusals({ before, next: result, after, markAtoms: workflow.committedElectronMarkAtoms, operation: "duplicate" });
  return { result, after, warnings, notices: signNotices.map(notice => notice.message), refusals, inserted,
    addedMarks: marksOf(after).filter(mark => inserted.includes(mark.id)),
    addedMolecules: moleculesOf(after).filter(object => inserted.includes(object.id)) };
}

describe("F2: an atom a paste or Duplicate brings in keeps the share it was saved with", () => {
  it("paste of the +1 N with two explicit + keeps +1 on the copy and the original, and says the saved charge was kept", () => {
    const before = excessChargeDrawing();
    const { after, decided, refusals, addedMolecules, addedMarks } = paste(before, ["m", "o1", "o2"]);
    expect(decided.warnings.map(warning => warning.message)).toEqual([EXCEED_LINE]);
    expect(addedMolecules).toHaveLength(1);
    expect(addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 1, markCharge: 1 });
    expect(addedMarks).toHaveLength(2);
    expect(atomOf(after, "m", "n")).toEqual(atomOf(before, "m", "n"));
    expect(refusals).toEqual([]);
  });

  it("paste of the C that saves one unpaired electron and shows two explicit dots keeps one on the copy", () => {
    const before = excessRadicalDrawing();
    const { after, decided, addedMolecules } = paste(before, ["m", "d1", "d2"]);
    expect(decided.warnings.map(warning => warning.message)).toEqual([EXCEED_RADICALS_LINE]);
    expect(addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 0, markRadicals: 1 });
    expect(atomOf(after, "m", "c")).toMatchObject({ markRadicals: 1 });
  });

  it("Duplicate of the +1 N with two explicit + keeps +1 on the copy and the original, and warns", () => {
    const before = excessChargeDrawing();
    const { after, notices, warnings, refusals, addedMolecules } = duplicate(before, ["m"]);
    expect(notices).toEqual([EXCEED_LINE]);
    expect(warnings).toEqual([]);
    expect(addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 1, markCharge: 1 });
    expect(atomOf(after, "m", "n")).toEqual(atomOf(before, "m", "n"));
    expect(refusals).toEqual([]);
  });

  it("Duplicate of the C with two dots over one saved electron keeps one on the copy", () => {
    const before = excessRadicalDrawing();
    const { after, notices, addedMolecules } = duplicate(before, ["m"]);
    expect(notices).toEqual([EXCEED_RADICALS_LINE]);
    expect(addedMolecules[0]!.atoms[0]).toMatchObject({ markRadicals: 1 });
    expect(atomOf(after, "m", "c")).toMatchObject({ markRadicals: 1 });
  });

  it("Duplicate compares the copy with the original as installed, so a copy that rebuilt its charge would be refused", () => {
    // Were the copy rebuilt from its signs (+2), the comparison that once normalized the original to the same +2 passed it.
    const before = excessChargeDrawing();
    const { addedMolecules } = duplicate(before, ["m"]);
    expect(addedMolecules[0]!.atoms[0]!.formalCharge).toBe(atomOf(before, "m", "n").formalCharge);
  });
});

describe("F4: a copied sign keeps its ownership record until the opening rule decides it", () => {
  it("an unresolved point copied alone, by paste and by Duplicate, stays unresolved and keeps its export warning", () => {
    const before = open(serializeDocument(documentOf([
      molecule("k", [atom("c", 400, 200)]), sign("t", 412, 200, { charge: 1 })
    ]))).installed;
    expect(marksOf(before)[0]).toMatchObject({ id: "t", atomAssociation: "unresolved" });
    const pasted = paste(before, ["t"]);
    expect(pasted.addedMarks).toEqual([expect.objectContaining({ atomAssociation: "unresolved", anchor: expect.objectContaining({ kind: "point" }) })]);
    expect(workflow.createNativeSavePayload(pasted.after).warnings.map(warning => warning.code)).toContain(UNRESOLVED_ELECTRON_MARK_EXPORT_CODE);
    const duplicated = duplicate(before, ["t"]);
    expect(duplicated.addedMarks).toEqual([expect.objectContaining({ atomAssociation: "unresolved" })]);
    // The copy's own report: unresolved is a final record, so the rule adds nothing and charges no atom.
    expect(shares(duplicated.after)).toEqual(shares(before));
  });

  it("a legacy loose + copied beside its own +1 atom is adopted by the copy's atom, and no second + is drawn", () => {
    // Not opened: the + has no recorded owner. Copied with its atom (both selected), the copy is decided as an insert is.
    const before = documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]), sign("s", 212, 200, { charge: 1 })
    ]);
    const { decided, addedMarks, addedMolecules, after } = paste(before, ["m", "s"]);
    expect(decided.warnings).toEqual([]);
    expect(addedMarks).toEqual([expect.objectContaining({ markKind: "charge", atomAssociation: "explicit",
      anchor: onAtom(addedMolecules[0]!.id, "n") })]);
    expect(atomOf(after, addedMolecules[0]!.id, "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    const duplicated = duplicate(before, ["m", "s"]);
    expect(duplicated.addedMarks).toHaveLength(1);
    expect(duplicated.addedMarks[0]).toMatchObject({ atomAssociation: "explicit", anchor: onAtom(duplicated.addedMolecules[0]!.id, "n") });
    expect(atomOf(duplicated.after, duplicated.addedMolecules[0]!.id, "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });

  it("an unresolved atom-linked sign copied with its molecule stays unresolved and charges no atom of the copy", () => {
    const before = documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } })]),
      sign("u", 212, 200, { charge: 1, anchor: onAtom("m", "n"), association: "unresolved" })
    ]);
    for (const copy of [paste(before, ["m", "u"]), duplicate(before, ["m", "u"])]) {
      expect(copy.addedMarks).toEqual([expect.objectContaining({ atomAssociation: "unresolved" })]);
      const copied = copy.addedMolecules[0]!;
      expect(atomOf(copy.after, copied.id, "n")).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
      expect(workflow.committedElectronMarkAssignments(copy.after.pages[0]!).anchorByMarkId.get(copy.addedMarks[0]!.id)).toBeUndefined();
      expect(atomOf(copy.after, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    }
  });

  it("an explicit sign copied with its molecule stays explicit on the copy's atom", () => {
    const before = documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("e", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
    ]);
    const { addedMarks, addedMolecules, after } = paste(before, ["m", "e"]);
    expect(addedMarks).toEqual([expect.objectContaining({ atomAssociation: "explicit", anchor: onAtom(addedMolecules[0]!.id, "n") })]);
    expect(atomOf(after, addedMolecules[0]!.id, "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });
});

describe("F5: an incoming sign with no record is decided by the rule, never made explicit for an atom already on the page", () => {
  it("a legacy + anchored to an existing neutral N is recorded unresolved and reported; the N stays neutral", () => {
    const before = documentOf([molecule("m", [atom("n", 200, 200, { element: "N" })])]);
    const next = addObjects(before, sign("p", 212, 200, { charge: 1, anchor: onAtom("m", "n") }));
    const decided = workflow.withIncomingSignsDecided(next, workflow.insertedObjectIds(before, next));
    expect(marksOf(decided.document)[0]).toMatchObject({ id: "p", atomAssociation: "unresolved" });
    expect(decided.warnings.map(warning => warning.code)).toEqual([SIGN_OPENING_REPORT_CODE]);
    expect(decided.warnings[0]!.message).toMatch(/^A charge or radical sign belongs to no atom: /);
    const after = workflow.normalizeCommittedDocument(decided.document, { before });
    expect(atomOf(after, "m", "n")).toEqual(atomOf(before, "m", "n"));
    expect(workflow.committedElectronMarkAssignments(after.pages[0]!).anchorByMarkId.get("p")).toBeUndefined();
  });

  it("a legacy + anchored to an incoming atom is its atom's only when the atom's saved share says so", () => {
    const before = documentOf([molecule("m", [atom("c", 200, 200)])]);
    const next = addObjects(before,
      molecule("k", [atom("n", 400, 200, { element: "N", formalCharge: 1, markCharge: 1 }), atom("c", 500, 200)]),
      sign("matching", 412, 200, { charge: 1, anchor: onAtom("k", "n") }),
      sign("unmatched", 512, 200, { charge: 1, anchor: onAtom("k", "c") }));
    const decided = workflow.withIncomingSignsDecided(next, workflow.insertedObjectIds(before, next));
    const byId = new Map(marksOf(decided.document).map(mark => [mark.id, mark]));
    expect(byId.get("matching")).toMatchObject({ atomAssociation: "explicit", anchor: onAtom("k", "n") });
    expect(byId.get("unmatched")).toMatchObject({ atomAssociation: "unresolved" });
    const after = workflow.normalizeCommittedDocument(decided.document, { before });
    expect(atomOf(after, "k", "c").formalCharge).toBe(0);
    expect(atomOf(after, "k", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });
});

// 1.2.7 redesign: commit normalization never changes chemistry or the share flags, so a fallback commit keeps a new atom's
// fields exactly as they came, flags included (before the redesign it also flagged the uncovered share).
describe("F6: a new atom keeps the share it was saved with through the fallback commit", () => {
  it("a new +1 atom with an undecided + is kept +1, the sign recorded unresolved, and its fields untouched", () => {
    const before = documentOf([molecule("m", [atom("c", 200, 200)])]);
    const next = addObjects(before,
      molecule("k", [atom("n", 400, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("late", 412, 200, { charge: 1 }));
    // The fallback commit: no incoming-sign step ran, the write goes straight to commit normalization.
    const after = workflow.normalizeCommittedDocument(next, { before });
    expect(marksOf(after)[0]).toMatchObject({ id: "late", atomAssociation: "unresolved" });
    expect(atomOf(after, "k", "n")).toEqual(atomOf(next, "k", "n"));
    expect(atomOf(after, "k", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    expect(atomOf(after, "m", "c").formalCharge).toBe(0);
    expect(commitChemistryRefusals({ before, next, after, markAtoms: workflow.committedElectronMarkAtoms, operation: "add" })).toEqual([]);
  });

  it("a new atom with an unpaired electron and an undecided dot keeps the electron, its fields untouched", () => {
    const before = documentOf([molecule("m", [atom("c", 200, 200)])]);
    const next = addObjects(before, molecule("k", [atom("r", 400, 200, { markRadicals: 1 })]), sign("dot", 412, 200));
    const after = workflow.normalizeCommittedDocument(next, { before });
    expect(marksOf(after)[0]).toMatchObject({ id: "dot", atomAssociation: "unresolved" });
    expect(atomOf(after, "k", "r")).toEqual(atomOf(next, "k", "r"));
    expect(atomOf(after, "k", "r")).toMatchObject({ markRadicals: 1 });
  });

  it("a new +1 atom with no sign at all is kept +1 rather than neutralized", () => {
    const before = documentOf([molecule("m", [atom("c", 200, 200)])]);
    const next = addObjects(before, molecule("k", [atom("n", 400, 200, { element: "N", formalCharge: 1, markCharge: 1 })]));
    const after = workflow.normalizeCommittedDocument(next, { before });
    expect(atomOf(after, "k", "n")).toEqual(atomOf(next, "k", "n"));
    expect(atomOf(after, "k", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });
});

describe("F7: taking away a sign an atom never counted gives no charge back", () => {
  const withNeutralExcess = (extra: DocumentObject[]) => open(serializeDocument(documentOf([
    molecule("m", [atom("n", 200, 200, { element: "N" })]),
    sign("excess", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" }),
    ...extra
  ]))).installed;
  // Deleting a sign as Delete does (`deleteSelectedDocumentObjects`, a sign edit through `applyOwnedSignEdit`): since the
  // 1.2.7 redesign commit normalization no longer takes a deleted sign's charge from its atom.
  const without = (document: ChemDraftDocument, id: string) => workflow.deleteSelectedDocumentObjects(document, [id]);

  it.each([
    ["with another, unrelated free mark on the page", [sign("free", 500, 300, { charge: 1, association: "explicit" })]],
    ["with no other mark on the page", []]
  ] as const)("deleting the excess explicit + from an opened neutral N leaves it neutral and unflagged, %s", (_name, extra) => {
    const before = withNeutralExcess([...extra]);
    expect(atomOf(before, "m", "n")).toMatchObject({ formalCharge: 0 });
    const next = without(before, "excess");
    const after = workflow.normalizeCommittedDocument(next, { before });
    expect(atomOf(after, "m", "n")).toEqual(atomOf(before, "m", "n"));
    expect(atomOf(after, "m", "n")).not.toHaveProperty("markShareUncovered");
    expect(commitChemistryRefusals({ before, next, after, markAtoms: workflow.committedElectronMarkAtoms, operation: "delete" })).toEqual([]);
  });

  it("deleting one of the two + of a +1 N that saves +1 keeps +1; deleting both gives the counted +1 back", () => {
    const before = excessChargeDrawing();
    const one = workflow.normalizeCommittedDocument(without(before, "o1"), { before });
    expect(atomOf(one, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    const both = workflow.normalizeCommittedDocument(without(without(before, "o1"), "o2"), { before });
    expect(atomOf(both, "m", "n").formalCharge).toBe(0);
  });

  it("a sign a chemist adds to a neutral atom still charges it, and deleting it again discharges it", () => {
    const before = documentOf([molecule("m", [atom("n", 200, 200, { element: "N" })])]);
    const added = workflow.normalizeCommittedDocument(
      workflow.applyChargeToolAtNativeAtom(before, { kind: "charge", charge: 1 }, { kind: "atom", objectId: "m", atomId: "n", distanceToPointer: 0 }), { before });
    expect(atomOf(added, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    const removed = workflow.normalizeCommittedDocument(without(added, marksOf(added)[0]!.id), { before: added });
    expect(atomOf(removed, "m", "n").formalCharge).toBe(0);
  });
});

describe("F3: the structure editor never drops a saved share no sign shows", () => {
  const order: Record<string, string> = { single: "1", double: "2" };
  /** The molecule as the structure editor saves it, y up; `fields` are extra atom fields such as `RAD=2` or `CHG=1`. */
  function editorV3000(atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[], fields: Record<string, string> = {}): string {
    return ["-INDIGO-", "", "  0  0  0  0  0  0  0  0  0  0  0 V3000", "M  V30 BEGIN CTAB",
      `M  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0`, "M  V30 BEGIN ATOM",
      ...atoms.map((item, index) => `M  V30 ${index + 1} ${item.element} ${(item.x / 30).toFixed(4)} ${(-item.y / 30).toFixed(4)} 0.0 0` +
        `${fields[item.id] ? ` ${fields[item.id]}` : ""}`),
      "M  V30 END ATOM", "M  V30 BEGIN BOND",
      ...bonds.map((bond, index) => `M  V30 ${index + 1} ${order[bond.order] ?? "1"} ` +
        `${atoms.findIndex(item => item.id === bond.fromAtomId) + 1} ${atoms.findIndex(item => item.id === bond.toAtomId) + 1}`),
      "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");
  }
  function save(before: ChemDraftDocument, fields: Record<string, string>) {
    const host = moleculeOf(before, "m");
    const applied = workflow.applyEditorSaveResultWithLabelWarnings(before, {
      object: { ...host, structureFormat: "molfile-v3000", structure: editorV3000(host.atoms, host.bonds, fields) }, warnings: []
    });
    return { applied };
  }

  it("a carbon whose one unpaired electron is saved without a dot is refused, its radical and flag kept", () => {
    const before = select(documentOf([molecule("m", [atom("c", 200, 200, { markRadicals: 1, markShareUncovered: { radicals: true } })])]), ["m"]);
    const { applied } = save(before, { c: "RAD=2" });
    expect(applied.refusal).toBe(workflow.EDITOR_SAVE_UNSIGNED_SHARE_REFUSAL);
    expect(applied.document).toBe(before);
    expect(atomOf(applied.document, "m", "c")).toMatchObject({ markRadicals: 1, markShareUncovered: { radicals: true } });
  });

  it("a nitrogen whose +1 is saved without a sign is refused, its markCharge and flag kept", () => {
    const before = select(documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } })])]), ["m"]);
    const { applied } = save(before, { n: "CHG=1" });
    expect(applied.refusal).toBe(workflow.EDITOR_SAVE_UNSIGNED_SHARE_REFUSAL);
    expect(applied.document).toBe(before);
    expect(atomOf(applied.document, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
  });

  it("a share the label's letters show, or a sign shows, is not an unsaved share", () => {
    const signed = documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("own", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
    ]);
    expect(workflow.moleculeHoldsUnsignedShare(signed.pages[0]!, moleculeOf(signed, "m"))).toBe(false);
    const letters = documentOf([molecule("m", [atom("h", 200, 200, { element: "NH3+", formalCharge: 1, markCharge: 1 })])]);
    expect(workflow.moleculeHoldsUnsignedShare(letters.pages[0]!, moleculeOf(letters, "m"))).toBe(false);
  });
});

describe("F10: a sign recorded unresolved belongs to no atom for every reader", () => {
  const unresolvedDot = () => documentOf([
    molecule("m", [atom("c", 200, 200, { markRadicals: 1, markShareUncovered: { radicals: true } })]),
    sign("u", 212, 190, { anchor: onAtom("m", "c"), association: "unresolved" })
  ]);

  it("the structure editor does not treat a molecule with only an unresolved atom-linked dot as marked", () => {
    const document = unresolvedDot();
    expect(workflow.moleculeHasElectronMarks(document.pages[0]!, moleculeOf(document, "m"))).toBe(false);
    const explicit = documentOf([moleculeOf(document, "m"), { ...sign("u", 212, 190, { anchor: onAtom("m", "c"), association: "explicit" }) }]);
    expect(workflow.moleculeHasElectronMarks(explicit.pages[0]!, moleculeOf(explicit, "m"))).toBe(true);
  });
});

describe("F11: what opening decided is reported once, for the drawing the user installed only", () => {
  const signLine = (message: string) => ({ code: SIGN_OPENING_REPORT_CODE, message });

  it("a restore that has only a saved report keeps the sign lines its own read reported", () => {
    const save: OpenWarningsReport = { operation: "save", displayName: "d", sourceLabel: "ChemDraft document", warnings: [{ code: "export.x", message: "x" }] };
    const reread: OpenWarningsReport = { operation: "open", displayName: "d", sourceLabel: "ChemDraft document",
      warnings: [signLine(EXCEED_LINE), { code: "some.other", message: "not a read-only warning" }] };
    const restored = restoreSessionWarningReports({ saveWarnings: save }, reread);
    expect(restored.saveWarnings).toBe(save);
    expect(restored.warnings?.warnings).toEqual([signLine(EXCEED_LINE)]);
  });

  it("Restore Embedded / Import Visible report the sign lines of the installed candidate only", () => {
    const embedded = documentOf([]), visible = documentOf([]);
    const embeddedLine = signLine("Embedded ChemDraft document: N1: its signs show more charge than it saves; the saved charge is kept.");
    const visibleLine = signLine("Edited visible CDXML subset: N1: part of its saved charge +1 has no sign of its own; it is kept without one.");
    const result = { warnings: [embeddedLine, visibleLine],
      conflict: { embeddedDocument: embedded, visibleDocument: visible } } as unknown as Parameters<typeof workflow.openedDocumentWarnings>[0];
    expect(workflow.openedDocumentWarnings(result, visible)).toEqual([visibleLine]);
    expect(workflow.openedDocumentWarnings(result, embedded)).toEqual([embeddedLine]);
  });
});


import { dropElectronMark } from "./electronMarkDrop";

describe("G1: paste and duplicate preserve an intentional saved zero share", () => {
  const neutralExcess = () => open(serializeDocument(documentOf([
    molecule("m", [atom("n", 200, 200, { element: "N" })]),
    sign("excess", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
  ]))).installed;
  const radicalExcess = () => open(serializeDocument(documentOf([
    molecule("m", [atom("c", 200, 200)]),
    sign("dot", 200, 185, { anchor: onAtom("m", "c"), association: "explicit" })
  ]))).installed;

  it("keeps the neutral atom neutral through the real paste path", () => {
    const result = paste(neutralExcess(), ["m", "excess"]);

    expect(result.addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 0 });
    expect(result.addedMolecules[0]!.atoms[0]).not.toHaveProperty('markCharge');
    expect(result.refusals).toEqual([]);
  });

  it("keeps zero radicals through the real paste path", () => {
    const result = paste(radicalExcess(), ["m", "dot"]);
    expect(result.addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 0 });
    expect(result.addedMolecules[0]!.atoms[0]).not.toHaveProperty('markRadicals');
  });

  it("keeps the saved zero through Duplicate without refusal", () => {
    const result = duplicate(neutralExcess(), ["m"]);

    expect(result.addedMolecules[0]!.atoms[0]).toMatchObject({ formalCharge: 0 });
    expect(result.addedMolecules[0]!.atoms[0]).not.toHaveProperty('markCharge');
    expect(result.refusals).toEqual([]);
  });
});

describe("G2: drop and history reconcile charge and radicals independently and idempotently", () => {
  function withBoth(savedRadicals = 0) {
    const carbon = atom("c", 200, 200, savedRadicals ? { markRadicals: savedRadicals } : {});
    return open(serializeDocument(documentOf([
      molecule("m", [carbon]),
      sign("plus", 200, 185, { charge: 1, anchor: onAtom("m", "c"), association: "explicit" }),
      sign("dot", 200, 215, { anchor: onAtom("m", "c"), association: "explicit" })
    ]))).installed;
  }

  it("removing only the counted dot leaves the excess charge and saved zero shares alone", () => {
    const before = withBoth();
    const dot = marksOf(before).find(mark => mark.id === "dot")!;
    const result = dropElectronMark(before, dot.id, { x: 500, y: 500 }, { x: 504, y: 504 });
    expect(result.refused).not.toBe(true);
    expect(atomOf(result.document, "m", "c")).toMatchObject({ formalCharge: 0 });
    const twice = workflow.normalizeCommittedDocument(result.document, { before });
    const thrice = workflow.normalizeCommittedDocument(twice, { before });
    expect(atomOf(twice, "m", "c")).toMatchObject({ formalCharge: 0 });
    expect(atomOf(twice, "m", "c")).not.toHaveProperty("markCharge");
    expect(atomOf(twice, "m", "c")).not.toHaveProperty("markRadicals");
    expect(atomOf(thrice, "m", "c")).toEqual(atomOf(twice, "m", "c"));
  });

  it("removing only the excess charge leaves the counted dot and saved zero charge alone", () => {
    const before = withBoth(1);
    const plus = marksOf(before).find(mark => mark.id === "plus")!;
    const result = dropElectronMark(before, plus.id, { x: 500, y: 500 }, { x: 504, y: 504 });
    expect(result.refused).not.toBe(true);
    expect(atomOf(result.document, "m", "c")).toMatchObject({ formalCharge: 0, markRadicals: 1 });
    const twice = workflow.normalizeCommittedDocument(result.document, { before });
    expect(atomOf(twice, "m", "c")).toMatchObject({ formalCharge: 0, markRadicals: 1 });
  });
});

describe("G3: editor saves preserve anchored atom identity without forbidding safe topology edits", () => {
  const order: Record<string, string> = { single: "1", double: "2" };
  function editorV3000(atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[]): string {
    return ["-INDIGO-", "", "  0  0  0  0  0  0  0  0  0  0  0 V3000", "M  V30 BEGIN CTAB",
      `M  V30 COUNTS ${atoms.length} ${bonds.length} 0 0 0`, "M  V30 BEGIN ATOM",
      ...atoms.map((item, index) => `M  V30 ${index + 1} ${item.element} ${(item.x / 30).toFixed(4)} ${(-item.y / 30).toFixed(4)} 0.0 0 CHG=${item.formalCharge}`),
      "M  V30 END ATOM", "M  V30 BEGIN BOND",
      ...bonds.map((bond, index) => `M  V30 ${index + 1} ${order[bond.order] ?? "1"} ` +
        `${atoms.findIndex(item => item.id === bond.fromAtomId) + 1} ${atoms.findIndex(item => item.id === bond.toAtomId) + 1}`),
      "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");
  }
  function save(before: ChemDraftDocument, atoms: readonly MoleculeAtom[], bonds: readonly MoleculeBond[]) {
    const host = moleculeOf(before, "m");
    return workflow.applyEditorSaveResultWithLabelWarnings(before, {
      object: { ...host, structureFormat: "molfile-v3000", structure: editorV3000(atoms, bonds) }, warnings: []
    });
  }
  const central = atom("center", 200, 200);
  const left = atom("left", 178, 200, { formalCharge: 0 });
  const right = atom("right", 222, 200, { formalCharge: 1 });
  const pair = (id: string, objectId: string, atomId: string): ElectronMarkObject => ({
    id, type: "electron-mark", markKind: "lone-pair", x: 174, y: 181, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "atom", objectId, atomId }
  });
  const bonds = [
    { id: "b-left", fromAtomId: "center", toAtomId: "left", order: "single" },
    { id: "b-right", fromAtomId: "center", toAtomId: "right", order: "double" }
  ] satisfies MoleculeBond[];

  it("refuses a same-element terminal permutation that would move the lone pair", () => {
    const before = select(documentOf([
      molecule("m", [central, left, right], bonds), pair("pair", "m", "left")
    ]), ["m"]);
    const swapped = [central, { ...right, id: "left" }, { ...left, id: "right" }];
    const swappedBonds = bonds.map(bond => ({ ...bond, order: bond.id === "b-left" ? "double" : "single" })) as MoleculeBond[];
    const result = save(before, swapped, swappedBonds);
    expect(result.refusal).toBe(workflow.EDITOR_SAVE_LONE_PAIR_SHIFT_REFUSAL);
    expect(result.document).toBe(before);
  });

  it("C2: refuses a save that swaps which of two look-alike oxygens is double bonded, the lone pair being on the single one", () => {
    // C=O_a (double) and C-O_b (single), a lone pair on O_b. The editor returns the same atoms in the same places, but now
    // O_a is the singly bonded oxygen and O_b the carbonyl one: the pair would sit on the carbonyl oxygen.
    const oxygenA = atom("left", 178, 200, { element: "O" }), oxygenB = atom("right", 222, 200, { element: "O" });
    const drawn = [{ id: "b-a", fromAtomId: "center", toAtomId: "left", order: "double" },
      { id: "b-b", fromAtomId: "center", toAtomId: "right", order: "single" }] satisfies MoleculeBond[];
    const before = select(documentOf([molecule("m", [central, oxygenA, oxygenB], drawn), pair("pair", "m", "right")]), ["m"]);
    const swapped = save(before, [central, oxygenA, oxygenB],
      drawn.map(bond => ({ ...bond, order: bond.order === "double" ? "single" : "double" })) as MoleculeBond[]);
    expect(swapped.refusal).toBe(workflow.EDITOR_SAVE_LONE_PAIR_SHIFT_REFUSAL);
    expect(swapped.document).toBe(before);
    // The same save with the bonds as drawn changes no anchored atom and goes through.
    const unchanged = save(before, [central, oxygenA, oxygenB], drawn);
    expect(unchanged.refusal).toBeUndefined();
    expect(moleculeOf(unchanged.document, "m").bonds.map(bond => bond.order)).toEqual(["double", "single"]);
  });

  it("allows an in-place topology edit when every anchored atom is unchanged", () => {
    const before = select(documentOf([
      molecule("m", [central, left, right], bonds), pair("pair", "m", "left")
    ]), ["m"]);
    const result = save(before, [central, left, right], [...bonds, { id: "b-new", fromAtomId: "left", toAtomId: "right", order: "single" }]);
    expect(result.refusal).toBeUndefined();
    expect(moleculeOf(result.document, "m").bonds).toHaveLength(3);
  });
});

describe("G4: editor V3000 RAD survives the newly admitted unresolved-dot save", () => {
  it("keeps the radical on save", () => {
    const before = select(documentOf([
      molecule("m", [atom("c", 200, 200)]),
      sign("old", 212, 190, { anchor: onAtom("m", "c"), association: "unresolved" })
    ]), ["m"]);
    const host = moleculeOf(before, "m");
    const result = workflow.applyEditorSaveResultWithLabelWarnings(before, {
      object: { ...host, structureFormat: "molfile-v3000", structure: [
        "-INDIGO-", "", "  0  0  0  0  0  0  0  0  0  0  0 V3000", "M  V30 BEGIN CTAB",
        "M  V30 COUNTS 1 0 0 0 0", "M  V30 BEGIN ATOM",
        "M  V30 1 C 6.6667 -6.6667 0.0 0 RAD=2",
        "M  V30 END ATOM", "M  V30 BEGIN BOND", "M  V30 END BOND", "M  V30 END CTAB", "M  END"
      ].join("\n") }, warnings: []
    });
    expect(atomOf(result.document, "m", "c")).toMatchObject({ markRadicals: 1 });
  });
});

describe("G5: copied live bond, object and text anchors reach opening unchanged", () => {
  function withObjectSign() {
    return documentOf([
      molecule("a", [atom("a", 200, 200)]),
      molecule("b", [atom("b", 240, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("legacy", 244, 200, { charge: 1, anchor: { kind: "object", objectId: "a" } })
    ]);
  }
  function withBondSign() {
    return documentOf([
      molecule("a", [atom("a0", 200, 200), atom("a1", 222, 200)], [{ id: "ab", fromAtomId: "a0", toAtomId: "a1", order: "single" }]),
      molecule("b", [atom("b", 240, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("legacy", 244, 200, { charge: 1, anchor: { kind: "bond", objectId: "a", bondId: "ab" } })
    ]);
  }
  function withTextSign() {
    return documentOf([
      caption("note"),
      molecule("b", [atom("b", 240, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("legacy", 244, 200, { charge: 1, anchor: { kind: "object", objectId: "note" } })
    ]);
  }
  for (const [name, make, ids] of [
    ["object", withObjectSign, ["a", "b", "legacy"]],
    ["bond", withBondSign, ["a", "b", "legacy"]],
    ["text", withTextSign, ["note", "b", "legacy"]]
  ] satisfies ReadonlyArray<readonly [string, () => ChemDraftDocument, readonly string[]]>) {
    it(`${name} anchors stay live and unresolved through paste and Duplicate`, () => {
      const before = make();
      for (const result of [paste(before, ids), duplicate(before, ids)]) {
        const copied = objectsOf("pasted" in result ? result.pasted : result.result)
          .find((object): object is ElectronMarkObject => object.type === "electron-mark" && result.inserted.includes(object.id))!;
        expect(result.addedMarks.find(mark => mark.id === copied.id)).toMatchObject({ atomAssociation: "unresolved" });
        expect(result.addedMolecules.flatMap(object => object.atoms).map(atom => atom.formalCharge)).toEqual(
          moleculesOf(before).filter(object => ids.includes(object.id)).flatMap(object => object.atoms).map(atom => atom.formalCharge));
      }
    });
  }
});

describe("G7: a bare sign anchored outside the insert cannot become loose", () => {
  it("records the sign unresolved with its warning instead of adopting the incoming atom", () => {
    const before = documentOf([molecule("existing", [atom("old", 200, 200)])]);
    const next = addObjects(before,
      molecule("incoming", [atom("new", 400, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("bare", 412, 200, { charge: 1, anchor: onAtom("existing", "old") }));
    const decided = workflow.withIncomingSignsDecided(next, workflow.insertedObjectIds(before, next));
    expect(marksOf(decided.document).find(mark => mark.id === "bare")).toMatchObject({ atomAssociation: "unresolved" });
    expect(decided.warnings.filter(warning => warning.sourceObjectId === "bare")).toHaveLength(1);
    expect(atomOf(decided.document, "incoming", "new")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });
});

describe("G9: restore merge keeps distinct sign reasons on one atom", () => {
  it("retains both excess-charge and excess-radical warnings", () => {
    const saved: OpenWarningsReport = { operation: "open", displayName: "d", sourceLabel: "ChemDraft document", warnings: [] };
    const reread: OpenWarningsReport = { operation: "open", displayName: "d", sourceLabel: "ChemDraft document", warnings: [
      { code: SIGN_OPENING_REPORT_CODE, message: EXCEED_LINE, sourceObjectId: "m", atomIds: ["n"] },
      { code: SIGN_OPENING_REPORT_CODE, message: EXCEED_RADICALS_LINE, sourceObjectId: "m", atomIds: ["n"] }
    ] };
    const restored = restoreSessionWarningReports({ openWarnings: saved }, reread);
    expect(restored.warnings?.warnings).toHaveLength(2);
  });
});
