// The 1.2.7 sign rule end to end: every sign gets its owner once, when a document comes in (opening, paste, plugin and
// assistant inserts), and from then on only an explicit atom anchor on a live atom counts. No edit changes a charge
// because a sign happens to stand near an atom: a sign still waiting for its decision at a commit is recorded
// unresolved, and every atom keeps its saved charge.
import { describe, expect, it } from "vitest";
import {
  admitParsedDocument,
  applyPatch,
  applyPatches,
  createEmptyDocument,
  serializeDocument,
  type ChemDraftDocument,
  type DocumentObject,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { testMoleculeFromSmiles } from "@chemdraft/layout-engine/testing";
import {
  applySignOpeningDecisions,
  nativeSingleBondGraphMetadata,
  nativeSingleBondGraphSmiles,
  phase4Timestamp,
  SIGN_OPENING_REPORT_CODE,
  UNRESOLVED_ELECTRON_MARK_EXPORT_CODE
} from "@chemdraft/document-workflow-core";
import { commitChemistryRefusals, selectionTransformChemistry } from "./commitChemistryGuard";
import * as workflow from "./documentWorkflow";

const NOW = "2026-12-31T00:00:00.000Z";

function atom(id: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom {
  return { id, element: "C", x, y, formalCharge: 0, ...extra };
}

/** A one-atom drawing, as the opening rule's own tests build them. */
function molecule(id: string, atoms: MoleculeAtom[]): MoleculeObject {
  const xs = atoms.map(item => item.x), ys = atoms.map(item => item.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return {
    id, type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y,
    rotation: 0, style: {}, structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: []
  };
}

/** A molecule from SMILES with its atoms laid out from `at`, 22 px apart. */
function smilesMolecule(id: string, smiles: string, at: { x: number; y: number }): MoleculeObject {
  const graph = testMoleculeFromSmiles(smiles);
  const atoms = graph.atoms.map((item, index) => ({ ...item, x: at.x + index * 22, y: at.y }));
  return {
    id, type: "molecule", x: at.x, y: at.y, width: (atoms.length - 1) * 22, height: 0, rotation: 0, style: {}, atoms,
    bonds: graph.bonds, structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, graph.bonds),
    chemistry: nativeSingleBondGraphMetadata(atoms, graph.bonds), superatoms: [], rGroups: []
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
const markOf = (document: ChemDraftDocument, id: string) => marksOf(document).find(mark => mark.id === id)!;
const moleculeOf = (document: ChemDraftDocument, id: string) =>
  objectsOf(document).find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;
const atomOf = (document: ChemDraftDocument, moleculeId: string, atomId: string) =>
  moleculeOf(document, moleculeId).atoms.find(item => item.id === atomId)!;
/** Every atom's saved charge fields, by molecule and atom id. */
const shares = (document: ChemDraftDocument) => objectsOf(document).flatMap(object => object.type !== "molecule" ? [] :
  object.atoms.map(({ id, formalCharge, markCharge, markRadicals, markShareUncovered }) =>
    ({ molecule: object.id, id, formalCharge, markCharge, markRadicals, markShareUncovered })));

/** The two ways a ChemDraft document is saved: the native JSON, and the CDXML envelope that embeds it. */
const FORMATS = [
  ["native JSON .chemdraft", (document: ChemDraftDocument) => serializeDocument(document)],
  ["CDXML with the embedded ChemDraft payload", (document: ChemDraftDocument) => workflow.createNativeSavePayload(document).contents]
] as const;

/** File > Open as the window does it: the shared reader, then the install step MainWindow runs. */
function open(contents: string) {
  const opened = workflow.openNativeDocument(contents);
  if (!opened.document) throw new Error("The file did not open");
  const installed = workflow.normalizeCommittedDocument(admitParsedDocument(opened.document), { preserveElectronMarks: true });
  return { installed, signLines: opened.warnings.filter(warning => warning.code === SIGN_OPENING_REPORT_CODE).map(warning => warning.message) };
}

interface OpeningCase {
  readonly name: string;
  readonly drawing: () => ChemDraftDocument;
  readonly lines: readonly (string | RegExp)[];
  readonly check: (opened: ChemDraftDocument, saved: ChemDraftDocument) => void;
}

const UNRESOLVED_LINE = /^A charge or radical sign belongs to no atom: .+\. It stays where it is and changes no atom's charge\.$/;

const OPENING_CASES: readonly OpeningCase[] = [
  {
    name: "adopted: a loose + beside N, whose saved share covers it, becomes N's",
    drawing: () => documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]), sign("s", 212, 200, { charge: 1 })]),
    lines: [],
    check: opened => {
      expect(markOf(opened, "s")).toMatchObject({ atomAssociation: "explicit", anchor: onAtom("m", "n") });
    }
  },
  {
    name: "unresolved: a loose + beside a neutral C belongs to no atom and stays where it is",
    drawing: () => documentOf([molecule("m", [atom("c", 200, 200)]), sign("s", 212, 200, { charge: 1 })]),
    lines: [UNRESOLVED_LINE],
    check: (opened, saved) => {
      expect(markOf(opened, "s")).toMatchObject({ atomAssociation: "unresolved", anchor: { kind: "point", point: { x: 212, y: 200 } } });
      expect(markOf(opened, "s")).toMatchObject({ x: markOf(saved, "s").x, y: markOf(saved, "s").y });
    }
  },
  {
    name: "drawn charge: N's saved +1 with no sign gets one, N's own",
    drawing: () => documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })])]),
    lines: ["N1: a sign was drawn for its saved charge +1, which had none."],
    check: opened => {
      expect(marksOf(opened)).toEqual([expect.objectContaining({ markKind: "charge", charge: 1, atomAssociation: "explicit", anchor: onAtom("m", "n") })]);
    }
  },
  {
    name: "drawn radical: C's saved unpaired electron with no dot gets one, C's own",
    drawing: () => documentOf([molecule("m", [atom("c", 200, 200, { markRadicals: 1 })])]),
    lines: ["C1: a sign was drawn for its saved 1 unpaired electron, which had none."],
    check: opened => {
      expect(marksOf(opened)).toEqual([expect.objectContaining({ markKind: "radical-dot", atomAssociation: "explicit", anchor: onAtom("m", "c") })]);
    }
  },
  {
    name: "signs exceed the share: two + of N's own on a +1 N keep the saved +1 and draw nothing",
    drawing: () => documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("o1", 200, 185, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" }),
      sign("o2", 200, 215, { charge: 1, anchor: onAtom("m", "n"), association: "explicit" })
    ]),
    lines: ["N1: its signs show more charge than it saves; the saved charge is kept."],
    check: (opened, saved) => { expect(marksOf(opened)).toEqual(marksOf(saved)); }
  },
  {
    name: "convert to own: a saved +10 no sign can show becomes the atom's own charge",
    drawing: () => documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 10, markCharge: 10 })])]),
    lines: ["N1: its saved charge +10 is beyond what a sign can show, so it is shown as the atom's own charge."],
    check: opened => {
      expect(atomOf(opened, "m", "n").formalCharge).toBe(10);
      expect(atomOf(opened, "m", "n")).not.toHaveProperty("markCharge");
      expect(marksOf(opened)).toEqual([]);
    }
  },
  {
    name: "uncovered flag: N's +1 beside a +2 it cannot take is kept without a sign and flagged",
    drawing: () => documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]), sign("s", 212, 200, { charge: 2 })]),
    lines: [UNRESOLVED_LINE, "N1: part of its saved charge +1 has no sign of its own; it is kept without one."],
    check: opened => {
      expect(atomOf(opened, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } });
      expect(markOf(opened, "s").atomAssociation).toBe("unresolved");
    }
  }
];

describe.each(FORMATS)("opening a %s", (_format, save) => {
  it.each(OPENING_CASES.map(entry => [entry.name, entry] as const))("%s", (_name, { drawing, lines, check }) => {
    const saved = drawing();
    const { installed, signLines } = open(save(saved));
    expect(signLines).toHaveLength(lines.length);
    lines.forEach((line, index) => typeof line === "string"
      ? expect(signLines[index]).toBe(line) : expect(signLines[index]).toMatch(line));
    // Opening never changes an atom's formal charge (conversion moves a share into it; the total stays).
    expect(shares(installed).map(({ molecule: m, id, formalCharge }) => [m, id, formalCharge]))
      .toEqual(shares(saved).map(({ molecule: m, id, formalCharge }) => [m, id, formalCharge]));
    check(installed, saved);
  });

  it.each(OPENING_CASES.map(entry => [entry.name, entry] as const))("open, save, open changes nothing and reports nothing new: %s", (_name, { drawing }) => {
    const opened = open(save(drawing()));
    const again = open(save(opened.installed));
    // Only signs that still show more than the saved share are reported again, word for word: the rule records nothing
    // in the file for that (the saved charge is kept), so the file still holds the mismatch.
    expect(again.signLines).toEqual(opened.signLines.filter(line => / show more (?:charge|unpaired electrons) than it saves/.test(line)));
    expect(again.installed.pages).toEqual(opened.installed.pages);
  });

  it("saving and reopening keeps an unresolved sign unresolved and an accepted uncovered share flagged", () => {
    const first = open(save(documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]), sign("s", 212, 200, { charge: 2 }),
      molecule("k", [atom("c", 400, 200)]), sign("t", 412, 200, { charge: -1 })
    ]))).installed;
    // A commit in between (a caption added) records nothing new either.
    const edited = workflow.normalizeCommittedDocument(applyPatch(first, { op: "addObject", pageId: "p", object: {
      id: "caption", type: "text", text: "note", spans: [], x: 500, y: 500, width: 40, height: 20, rotation: 0, style: {}
    } }, { now: phase4Timestamp }), { before: first });
    const reopened = open(save(edited));
    expect(reopened.signLines).toEqual([]);
    expect(markOf(reopened.installed, "s")).toEqual(markOf(first, "s"));
    expect(markOf(reopened.installed, "t")).toEqual(markOf(first, "t"));
    expect(markOf(reopened.installed, "s").atomAssociation).toBe("unresolved");
    expect(markOf(reopened.installed, "t").atomAssociation).toBe("unresolved");
    expect(atomOf(reopened.installed, "m", "n").markShareUncovered).toEqual({ charge: true });
    expect(shares(reopened.installed)).toEqual(shares(first));
  });
});

/** A commit as the window makes it (`prepareDocumentCommit`, then the chemistry guard against the installed document). */
function commit(before: ChemDraftDocument, next: ChemDraftDocument) {
  const policy = selectionTransformChemistry("move");
  const carried = workflow.clearElectronMarksOfNewBondsForCommit(before, workflow.carryElectronMarksWithMovedAtoms(before, next, policy), policy);
  const after = workflow.normalizeCommittedDocument(carried, { before });
  const refusals = commitChemistryRefusals({ before, next, after, markAtoms: workflow.committedElectronMarkAtoms, operation: "move" });
  return { after, refusals };
}

describe("no edit changes a charge by where a sign stands", () => {
  it("an unrelated molecule moved next to a loose sign and an unresolved sign leaves every charge and both signs as they were", () => {
    const installed = open(serializeDocument(documentOf([
      smilesMolecule("amine", "CN", { x: 120, y: 120 }),
      molecule("ion", [atom("n", 120, 400, { element: "N", formalCharge: 1, markCharge: 1 })]),
      sign("own", 132, 400, { charge: 1, anchor: onAtom("ion", "n"), association: "explicit" }),
      // Freed on purpose by the chemist: an explicit point.
      sign("free", 500, 300, { charge: 1, association: "explicit" }),
      // Recorded unresolved by an earlier opening.
      sign("recorded", 540, 300, { charge: -1, association: "unresolved" })
    ]))).installed;
    const amine = moleculeOf(installed, "amine");
    expect(marksOf(installed).map(mark => [mark.id, mark.atomAssociation])).toEqual([["own", "explicit"], ["free", "explicit"], ["recorded", "unresolved"]]);
    // The amine's N lands right beside the free + and then beside the unresolved −.
    for (const target of [{ x: 500, y: 300 }, { x: 540, y: 300 }]) {
      const n = amine.atoms[1]!;
      const moved = workflow.moveDocumentObjects(installed, ["amine"], target.x - 10 - n.x, target.y - n.y);
      const { after, refusals } = commit(installed, moved);
      expect(refusals).toEqual([]);
      expect(shares(after)).toEqual(shares(installed));
      expect(markOf(after, "free")).toEqual(markOf(installed, "free"));
      expect(markOf(after, "recorded")).toEqual(markOf(installed, "recorded"));
      expect(workflow.committedElectronMarkAssignments(after.pages[0]!).anchorByMarkId.get("free")).toBeUndefined();
      expect(workflow.committedElectronMarkAssignments(after.pages[0]!).anchorByMarkId.get("recorded")).toBeUndefined();
    }
  });

  it("a sign still waiting for its decision at a commit is recorded unresolved, flagging the share it leaves, and no charge moves", () => {
    const before = documentOf([
      molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })]),
      molecule("k", [atom("c", 300, 200)])
    ]);
    // A sign a producer left with no decision (a bond-free point by the neutral C) arrives with an unrelated edit.
    const next = applyPatches(before, [{ op: "addObject", pageId: "p", object: sign("late", 312, 200, { charge: 1 }) }], { now: phase4Timestamp });
    const { after, refusals } = commit(before, next);
    expect(refusals).toEqual([]);
    expect(markOf(after, "late")).toMatchObject({ atomAssociation: "unresolved", anchor: { kind: "point" } });
    expect(shares(after).map(({ formalCharge, markCharge }) => [formalCharge, markCharge]))
      .toEqual(shares(before).map(({ formalCharge, markCharge }) => [formalCharge, markCharge]));
  });

  it.each([true, false])("NH3+ (its letters show the +1): a loose + is recorded unresolved and the +1 stays, from the installed document %s", withBefore => {
    const before = documentOf([molecule("m", [atom("n", 200, 200, { element: "NH3+", formalCharge: 1, markCharge: 1 })])]);
    const next = applyPatches(before, [{ op: "addObject", pageId: "p", object: sign("s", 212, 200, { charge: 1 }) }], { now: phase4Timestamp });
    const after = workflow.normalizeCommittedDocument(next, withBefore ? { before } : {});
    expect(markOf(after, "s").atomAssociation).toBe("unresolved");
    expect(atomOf(after, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
  });

  it("the chemistry guard compares with the installed document, never a tidied copy of it", () => {
    // Installed as it stands: N's saved +1 shows no sign and no flag. Tidying it from scratch, as the guard once did for
    // its baseline, reads N neutral.
    const installed = documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })])]);
    const tidied = workflow.normalizeCommittedDocument(installed);
    expect(atomOf(tidied, "m", "n").formalCharge).toBe(0);
    const caption = applyPatch(installed, { op: "addObject", pageId: "p", object: {
      id: "caption", type: "text", text: "note", spans: [], x: 500, y: 500, width: 40, height: 20, rotation: 0, style: {}
    } }, { now: phase4Timestamp });
    // The commit from the installed document keeps N's +1, and the guard passes it.
    const { after, refusals } = commit(installed, caption);
    expect(refusals).toEqual([]);
    expect(atomOf(after, "m", "n")).toMatchObject({ formalCharge: 1, markCharge: 1 });
    // A commit that tidied N away is refused against the installed document; the tidied copy as baseline would hide it.
    const tidiedCommit = workflow.normalizeCommittedDocument(caption);
    expect(atomOf(tidiedCommit, "m", "n").formalCharge).toBe(0);
    const judge = (before: ChemDraftDocument) => commitChemistryRefusals({ before, next: caption, after: tidiedCommit,
      markAtoms: workflow.committedElectronMarkAtoms, operation: "move" });
    expect(judge(installed)).toHaveLength(1);
    expect(judge(tidied)).toEqual([]);
  });
});

describe("inserts decide their own signs, never by the drawing already on the page", () => {
  it("a pasted loose + beside a page atom whose share would cover it is not that atom's", () => {
    // The page: N's saved +1 shows no sign, so a whole-page opening would give a + beside it to N.
    const before = documentOf([molecule("m", [atom("n", 200, 200, { element: "N", formalCharge: 1, markCharge: 1 })])]);
    const pasted = applyPatches(before, [
      { op: "addObject", pageId: "p", object: molecule("k", [atom("c", 400, 200)]) },
      { op: "addObject", pageId: "p", object: sign("loose", 212, 200, { charge: 1 }) }
    ], { now: phase4Timestamp });
    expect(markOf(applySignOpeningDecisions(pasted).document, "loose")).toMatchObject({ atomAssociation: "explicit", anchor: onAtom("m", "n") });
    const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(before, pasted));
    expect(markOf(decided.document, "loose")).toMatchObject({ atomAssociation: "unresolved", anchor: { kind: "point" } });
    expect(decided.warnings.map(warning => warning.message)).toEqual([expect.stringMatching(UNRESOLVED_LINE)]);
    expect(atomOf(decided.document, "m", "n")).toEqual(atomOf(before, "m", "n"));
    const committed = workflow.normalizeCommittedDocument(decided.document, { before });
    expect(shares(committed).map(({ formalCharge, markCharge }) => [formalCharge, markCharge]))
      .toEqual(shares(pasted).map(({ formalCharge, markCharge }) => [formalCharge, markCharge]));
    expect(workflow.committedElectronMarkAssignments(committed.pages[0]!).anchorByMarkId.get("loose")).toBeUndefined();
  });

  it("a pasted molecule's own loose + is adopted by its own atom", () => {
    const before = documentOf([molecule("m", [atom("c", 200, 200)])]);
    const pasted = applyPatches(before, [
      { op: "addObject", pageId: "p", object: molecule("k", [atom("n", 400, 200, { element: "N", formalCharge: 1, markCharge: 1 })]) },
      { op: "addObject", pageId: "p", object: sign("own", 412, 200, { charge: 1 }) }
    ], { now: phase4Timestamp });
    const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(before, pasted));
    expect(markOf(decided.document, "own")).toMatchObject({ atomAssociation: "explicit", anchor: onAtom("k", "n") });
    expect(decided.warnings).toEqual([]);
  });
});

describe("exports say when a sign does not match a saved charge", () => {
  const withUnresolved = () => open(serializeDocument(documentOf([
    smilesMolecule("a", "CC", { x: 200, y: 200 }), sign("s", 400, 400, { charge: 1 })
  ]))).installed;

  it("the save payload and the copy scope carry the warning; a clean drawing carries none", () => {
    const document = withUnresolved();
    expect(markOf(document, "s").atomAssociation).toBe("unresolved");
    expect(workflow.createNativeSavePayload(document).warnings.map(warning => warning.code)).toContain(UNRESOLVED_ELECTRON_MARK_EXPORT_CODE);
    expect(workflow.copyScopeSignExportWarnings(document)).toEqual([
      "Some charge or radical signs do not match an atom's saved charge; the exported chemistry uses the saved charges."
    ]);
    const clean = documentOf([smilesMolecule("a", "CC", { x: 200, y: 200 })]);
    expect(workflow.copyScopeSignExportWarnings(clean)).toEqual([]);
    expect(workflow.createNativeSavePayload(clean).warnings.map(warning => warning.code)).not.toContain(UNRESOLVED_ELECTRON_MARK_EXPORT_CODE);
  });
});

describe("every producer that writes a sign records its association", () => {
  const base = () => documentOf([smilesMolecule("a", "CN", { x: 200, y: 200 })]);
  const newMarks = (before: ChemDraftDocument, after: ChemDraftDocument) =>
    marksOf(after).filter(mark => !marksOf(before).some(old => old.id === mark.id));

  it.each([
    ["the charge tool on an atom", (document: ChemDraftDocument) => {
      const n = moleculeOf(document, "a").atoms[1]!;
      return workflow.applyChargeToolAtNativeAtom(document, { kind: "charge", charge: 1 }, { kind: "atom", objectId: "a", atomId: n.id, distanceToPointer: 0 });
    }],
    ["the radical tool on an atom", (document: ChemDraftDocument) => {
      const c = moleculeOf(document, "a").atoms[0]!;
      return workflow.applyChargeToolAtNativeAtom(document, { kind: "radical-dot" }, { kind: "atom", objectId: "a", atomId: c.id, distanceToPointer: 0 });
    }],
    ["the charge tool on empty page", (document: ChemDraftDocument) =>
      workflow.applyChargeToolAtPoint(document, { kind: "charge", charge: -1 }, { x: 600, y: 600 })],
    ["opening a share with no sign", (document: ChemDraftDocument) => open(serializeDocument(applyPatch(document, { op: "updateObject", objectId: "a",
      changes: { atoms: moleculeOf(document, "a").atoms.map((item, index) => index === 1 ? { ...item, formalCharge: 1, markCharge: 1 } : item) } },
    { now: phase4Timestamp }))).installed]
  ] as const)("%s", (_name, produce) => {
    const before = base();
    const after = produce(before);
    const written = newMarks(before, after).filter(mark => mark.markKind === "charge" || mark.markKind === "radical-dot");
    expect(written.length).toBeGreaterThan(0);
    for (const mark of written) expect(mark.atomAssociation, `${mark.id} records its association`).toBeDefined();
  });
});
