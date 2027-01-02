// 1.2.7 fault 2: who owns a charge or radical sign. One harness for every path that adds, removes, moves or brings in a
// sign, run from four starting atoms, committed as the window commits (the operation, then the commit step and its
// checks, then one history entry). Each cell writes out the charge and unpaired electrons it expects, commits a second
// time from the same start and expects the same document, checks that atoms the path did not touch are unchanged, that
// Undo and Redo restore exactly, and that Save and reopen keep the result. The sign rule is one function
// (`applyOwnedSignEdit`); commit normalization never changes chemistry; a commit that changes chemistry apart from its
// signs is refused with the atom named (`signOwnershipRefusals`).
import { describe, expect, it } from "vitest";
import {
  admitParsedDocument,
  applyPatch,
  createDocumentHistory,
  createEmptyDocument,
  redo,
  serializeDocument,
  undo,
  type ChemDraftDocument,
  type DocumentObject,
  type DocumentPatch,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeObject
} from "@chemdraft/chem-core";
import { ProposedDocumentPatchSchema } from "@chemdraft/plugin-api";
import { applyOwnedSignEdit, refreshNativeSingleBondGraph, SIGN_OPENING_REPORT_CODE } from "@chemdraft/document-workflow-core";
import {
  CHEMISTRY_EDIT, PLUGIN_WRITE, policyChemistryRefusals, preserveChemistry, selectionTransformChemistry, signOwnershipRefusals,
  structureEditorChemistry, type CommitChemistryPolicy
} from "./commitChemistryGuard";
import * as workflow from "./documentWorkflow";
import { dropElectronMark, resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";
import { deleteCommitChemistry } from "./electronMarkDeleteScope";
import { recordHistoryEntry } from "./documentHistoryBudget";
import { knownTiltMarks } from "./tiltMarks";
import { applyPluginDocumentPatch } from "./plugins/applyPluginDocumentPatch";
import { verifyNormalizedWrite } from "./plugins/requestWrites/normalizedWrite";
import { desktopWriteInspectionContext } from "./plugins/requestWrites/structureIdentity";
import { requestWriteWithSignsDecided } from "./plugins/requestWrites/requestHistory";
import { verifyNormalizedAssistantWrite } from "./assistant/normalizedWrite";
import { signOpeningNoticesOf } from "./assistant/signOpeningNotices";
import { testContext } from "./assistant/tools/testContext";
import { applyAssistantWrite } from "./assistant/writeBuilder";
import { planRequestPageFit } from "./pageEnlargement";

const NOW = "2027-01-01T00:00:00.000Z";

// ---------------------------------------------------------------------------------------------------------------------
// The drawing. `m` holds the atom under test, `a`. `w` is an N+ whose + (`ws`) a drop between atoms moves to `a`. `u` is
// an O- with its own - (`um`) that no path touches. `f` is a free + (a point, owning nothing) for drops onto `a`.

type Start = "plain" | "excessPlus" | "dotAndExcessPlus" | "uncoveredPlus";
const STARTS: readonly Start[] = ["plain", "excessPlus", "dotAndExcessPlus", "uncoveredPlus"];
const A = { x: 200, y: 200 }, W = { x: 320, y: 320 }, U = { x: 440, y: 200 }, F = { x: 520, y: 420 };

const atom = (id: string, at: { x: number; y: number }, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element: "N", x: at.x, y: at.y, formalCharge: 0, ...extra });

/** A molecule as a drawing stores it: its structure and chemistry record derived from its atoms, as every edit derives them. */
function molecule(id: string, atoms: MoleculeAtom[]): MoleculeObject {
  const raw: MoleculeObject = { id, type: "molecule", x: atoms[0]!.x, y: atoms[0]!.y, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms, bonds: [], superatoms: [], rGroups: [] };
  return refreshNativeSingleBondGraph(raw, raw.atoms, raw.bonds);
}

function sign(id: string, at: { x: number; y: number }, charge: number | undefined, anchor?: ElectronMarkObject["anchor"]): ElectronMarkObject {
  return {
    id, type: "electron-mark", markKind: charge === undefined ? "radical-dot" : "charge",
    x: at.x - 4, y: at.y - 4, width: 8, height: 8, rotation: 0, style: {},
    anchor: anchor ?? { kind: "point", point: at },
    ...(charge !== undefined ? { charge } : {}),
    ...(anchor?.kind === "atom" ? { atomAssociation: "explicit" as const } : {})
  };
}
const on = (objectId: string, atomId: string): ElectronMarkObject["anchor"] => ({ kind: "atom", objectId, atomId });

/** File > Open as the window does it: the shared reader, then the install step MainWindow runs. */
function open(contents: string) {
  const opened = workflow.openNativeDocument(contents);
  if (!opened.document) throw new Error("The file did not open");
  return {
    installed: workflow.normalizeCommittedDocument(admitParsedDocument(opened.document), { preserveElectronMarks: true }),
    signLines: opened.warnings.filter(warning => warning.code === SIGN_OPENING_REPORT_CODE).map(warning => warning.message)
  };
}

const EXCESS_N = "N1: its signs show more charge than it saves; the saved charge is kept.";
const EXCESS_C = "C1: its signs show more charge than it saves; the saved charge is kept.";
const FREE_PLUS = "A charge or radical sign belongs to no atom: no atom is near it. It stays where it is and changes no atom's charge.";
// A write's bare sign is decided against the write's own atoms only, so a bare + beside an atom already drawn gets the
// same line as a free one (its wording, "no atom is near it", is a known limit: an atom the write did not bring is near).
const BARE_PLUS = FREE_PLUS;
// A loose sign inserted by a write: no atom of the write saves a share it could show.
const LOOSE_IN_WRITE = "A charge or radical sign belongs to no atom: no atom near it saves a charge or radical it could show. It stays where it is and changes no atom's charge.";

/** The page around `a`: `w` with its +, `u` with its -, and the free + `f` (plus `extra`), as opening leaves it. */
function drawing(own: DocumentObject[], extra: DocumentObject[] = []) {
  const document = createEmptyDocument({ pageId: "p", now: NOW });
  document.pages[0]!.objects = [
    ...own,
    molecule("w", [atom("wn", W, { formalCharge: 1, markCharge: 1 })]), sign("ws", { x: W.x, y: W.y - 15 }, 1, on("w", "wn")),
    molecule("u", [atom("uo", U, { element: "O", formalCharge: -1, markCharge: -1 })]), sign("um", { x: U.x, y: U.y - 15 }, -1, on("u", "uo")),
    sign("f", F, 1), ...extra
  ];
  return open(serializeDocument(document));
}

/** Each starting atom `a`, as opening leaves it, with the lines opening reported for it. */
function start(kind: Start): ChemDraftDocument {
  const own: DocumentObject[] =
    kind === "plain" ? [molecule("m", [atom("a", A)])]
    : kind === "excessPlus" ? [molecule("m", [atom("a", A)]), sign("s1", { x: A.x, y: A.y - 15 }, 1, on("m", "a"))]
    : kind === "dotAndExcessPlus" ? [molecule("m", [atom("a", A, { element: "C", markRadicals: 1 })]),
      sign("d1", { x: A.x, y: A.y - 15 }, undefined, on("m", "a")), sign("s1", { x: A.x + 15, y: A.y }, 1, on("m", "a"))]
    : [molecule("m", [atom("a", A, { formalCharge: 1, markCharge: 1, markShareUncovered: { charge: true } })])];
  const opened = drawing(own);
  expect(opened.signLines).toEqual([FREE_PLUS, ...kind === "excessPlus" ? [EXCESS_N] : kind === "dotAndExcessPlus" ? [EXCESS_C] : []]);
  return opened.installed;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the result.

type Chemistry = { charge: number; markCharge: number; radicals: number; uncovered?: { charge?: boolean; radicals?: boolean } };
const moleculesOf = (document: ChemDraftDocument) => document.pages.flatMap(page =>
  page.objects.filter((object): object is MoleculeObject => object.type === "molecule"));
const marksOf = (document: ChemDraftDocument) => document.pages.flatMap(page =>
  page.objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark"));
const chemistryOf = (item: MoleculeAtom): Chemistry => ({
  charge: item.formalCharge, markCharge: item.markCharge ?? 0, radicals: item.markRadicals ?? 0,
  ...(item.markShareUncovered && Object.values(item.markShareUncovered).some(Boolean) ? { uncovered: item.markShareUncovered } : {})
});
function atomChemistry(document: ChemDraftDocument, moleculeId: string, atomId: string): Chemistry {
  const found = moleculesOf(document).find(object => object.id === moleculeId)?.atoms.find(item => item.id === atomId);
  if (!found) throw new Error(`No atom ${moleculeId}/${atomId}`);
  return chemistryOf(found);
}
/** Every atom's chemistry by molecule/atom id: the whole-drawing comparison for untouched atoms and reopen. */
const allChemistry = (document: ChemDraftDocument) => Object.fromEntries(moleculesOf(document).flatMap(object =>
  object.atoms.map(item => [`${object.id}/${item.id}`, chemistryOf(item)] as const)));
const select = (document: ChemDraftDocument, ids: readonly string[]) => workflow.selectDocumentObjects(document, "p", [...ids]);
const TARGET = { kind: "atom" as const, objectId: "m", atomId: "a", distanceToPointer: 0 };
const neutral: Chemistry = { charge: 0, markCharge: 0, radicals: 0 };
const startChemistry: Record<Start, Chemistry> = {
  plain: neutral, excessPlus: neutral, dotAndExcessPlus: { charge: 0, markCharge: 0, radicals: 1 },
  uncoveredPlus: { charge: 1, markCharge: 1, radicals: 0, uncovered: { charge: true } }
};

// ---------------------------------------------------------------------------------------------------------------------
// The commit as the window makes it: `prepareDocumentCommit` (marks carried with moved atoms, cleared of new bonds,
// then normalized) and `commitChemistryRefusal` (the preserving guard, then the sign check for every policy). A refusal
// leaves the document as it was.

function windowCommit(before: ChemDraftDocument, next: ChemDraftDocument, policy: CommitChemistryPolicy, label: string) {
  const marks = workflow.clearElectronMarksOfNewBondsForCommit(before, workflow.carryElectronMarksWithMovedAtoms(before, next, policy), policy);
  const after = workflow.normalizeCommittedDocument(marks, { before });
  if (after === before) return { after, refusals: [] as string[] };
  const operation = `apply "${label}"`;
  const guard = policyChemistryRefusals(policy, { before, next, after, normalize: workflow.committedNormalForm,
    markAtoms: workflow.committedElectronMarkAtoms, marksShown: knownTiltMarks }, operation);
  const refusals = guard.length ? guard : signOwnershipRefusals(policy, before, after, operation);
  return refusals.length ? { after: before, refusals } : { after, refusals: [] as string[] };
}

/** One path: the operation on a document (it may refuse before the commit) and the policy the window commits it under. */
type Step = { next: ChemDraftDocument; policy: CommitChemistryPolicy; label: string; lines?: readonly string[] } | { refused: string };
type Operation = (before: ChemDraftDocument) => Step | Promise<Step>;

type Expected =
  | {
    /** `a` after the commit (the first atom of `m`: a structure-editor save rebuilds its atoms under new ids). */
    a?: Chemistry;
    /** The one atom of the molecule the path inserted (a paste, a Duplicate, a write), when it inserts one. */
    copy?: Chemistry;
    /** Atoms the path changes besides `a`, by molecule/atom id; every other atom must be unchanged. */
    others?: Record<string, Chemistry>;
    /** What the path reported (the opening rule's lines for the signs it brought in). */
    lines?: readonly string[];
  }
  | { refused: string | RegExp };

const firstAtomOf = (document: ChemDraftDocument, moleculeId: string) =>
  moleculesOf(document).find(object => object.id === moleculeId)?.atoms[0];
const insertedMolecules = (before: ChemDraftDocument, after: ChemDraftDocument) => {
  const previous = new Set(moleculesOf(before).map(object => object.id));
  return moleculesOf(after).filter(object => !previous.has(object.id));
};

/**
 * One cell: the operation and its commit, a second run from the same start that must give the same document, the
 * written-out chemistry, untouched atoms unchanged, Undo and Redo exact, Save and reopen the same.
 */
async function runOn(before: ChemDraftDocument, operation: Operation, expected: Expected): Promise<ChemDraftDocument> {
  const run = async () => {
    const result = await operation(before);
    if ("refused" in result) return { refused: result.refused, after: before, lines: [] as readonly string[] };
    const committed = windowCommit(before, result.next, result.policy, result.label);
    return committed.refusals.length ? { refused: committed.refusals.join(" "), after: before, lines: [] as readonly string[] }
      : { refused: undefined, after: committed.after, lines: result.lines ?? [] };
  };
  const first = await run(), second = await run();
  // The same start, the same commit: the rule reads the immutable starting document, never an intermediate one.
  expect(allChemistry(second.after)).toEqual(allChemistry(first.after));
  expect(marksOf(second.after)).toEqual(marksOf(first.after));
  expect(second.lines).toEqual(first.lines);
  // History commits the same result from the same start again (the replay): normalization changes no chemistry.
  expect(allChemistry(workflow.normalizeCommittedDocument(first.after, { before }))).toEqual(allChemistry(first.after));
  if ("refused" in expected) {
    if (typeof expected.refused === "string") expect(first.refused).toBe(expected.refused);
    else expect(first.refused).toMatch(expected.refused);
    expect(first.after).toBe(before);
    return before;
  }
  expect(first.refused).toBeUndefined();
  const after = first.after;
  if (expected.a) expect(chemistryOf(firstAtomOf(after, "m")!)).toEqual(expected.a);
  const inserted = insertedMolecules(before, after);
  if (expected.copy) {
    expect(inserted).toHaveLength(1);
    expect(chemistryOf(inserted[0]!.atoms[0]!)).toEqual(expected.copy);
  }
  // Atoms the path did not touch are unchanged and still there; `m`'s are `a` (above).
  const actual = allChemistry(after);
  for (const [key, value] of Object.entries({ ...allChemistry(before), ...(expected.others ?? {}) })) {
    if (!key.startsWith("m/")) expect(actual[key], key).toEqual(value);
  }
  if (expected.lines) expect(first.lines).toEqual(expected.lines);
  // Undo and Redo restore exactly.
  const history = recordHistoryEntry(createDocumentHistory(before), before, after);
  const undone = undo(history);
  expect(undone.present).toBe(before);
  expect(redo(undone).present).toBe(after);
  // Save and reopen keep the result.
  const reopened = open(serializeDocument(after)).installed;
  expect(allChemistry(reopened)).toEqual(allChemistry(after));
  return after;
}
const runCell = (kind: Start, operation: Operation, expected: Expected) => runOn(start(kind), operation, expected);

// ---------------------------------------------------------------------------------------------------------------------
// The paths.

const chargeTool: Operation = before => ({
  next: workflow.applyChargeToolAtNativeAtom(before, { kind: "charge", charge: 1 }, TARGET), policy: CHEMISTRY_EDIT, label: "Add Charge"
});
const radicalTool: Operation = before => ({
  next: workflow.applyChargeToolAtNativeAtom(before, { kind: "radical-dot" }, TARGET), policy: CHEMISTRY_EDIT, label: "Add Radical"
});
/** `a`'s own + where it has one; otherwise the free + (`a` carries no sign of its own to act on). */
const ownPlus = (document: ChemDraftDocument) => marksOf(document).some(mark => mark.id === "s1") ? "s1" : "f";
const deleteSign: Operation = before => {
  const selected = select(before, [ownPlus(before)]);
  const next = workflow.deleteSelectedDocumentObjects(selected);
  return { next, policy: deleteCommitChemistry("delete", selected, next), label: "Delete" };
};
function drop(markId: string, to: { x: number; y: number }): Operation {
  return before => {
    const mark = marksOf(before).find(item => item.id === markId)!;
    const result = dropElectronMark(before, markId, { x: to.x - mark.width / 2, y: to.y - mark.height / 2 }, to);
    if (result.refused) return { refused: result.status };
    return { next: result.document, label: result.undoLabel,
      policy: { ...CHEMISTRY_EDIT, independentlyMovedMarkIds: result.independentlyMovedMarkIds } as CommitChemistryPolicy };
  };
}
const dropOnto: Operation = drop("f", A);
const dropOff: Operation = before => drop(ownPlus(before), { x: 560, y: 120 })(before);
const dropBetween: Operation = drop("ws", A);
function nudge(ids: (document: ChemDraftDocument) => string[]): Operation {
  return before => {
    const selected = select(before, ids(before));
    const moved = workflow.moveDocumentObjects(selected, selected.selection.objectIds, 1, 0);
    const result = resolveElectronMarksInSelectionTransform(selected, moved);
    return { next: result.document, policy: selectionTransformChemistry("move", result.independentlyMovedMarkIds), label: "Move" };
  };
}
const nudgeMolecule = nudge(() => ["m"]);
const nudgeSign = nudge(document => [ownPlus(document)]);

/** A + the write adds next to `a`: with an explicit anchor on `a` (case 11b), or bare (a point beside it). */
const writtenPlus = (explicit: boolean) => sign("written", { x: A.x - 15, y: A.y }, 1, explicit ? on("m", "a") : undefined);
const addWrittenPlus = (explicit: boolean): DocumentPatch => ({ op: "addObject", pageId: "p", object: writtenPlus(explicit) });
function pluginWrite(explicit: boolean): Operation {
  return before => {
    const applied = applyPluginDocumentPatch(before, ProposedDocumentPatchSchema.parse({ reason: "Add a sign", patch: addWrittenPlus(explicit) }));
    const decided = workflow.withWriteSignsDecided(before, applied.document, applied.insertedObjectIds);
    return { next: decided.document, policy: PLUGIN_WRITE, label: "Plugin write", lines: decided.warnings.map(warning => warning.message) };
  };
}


// ---------------------------------------------------------------------------------------------------------------------

const positive = (radicals = 0): Chemistry => ({ charge: 1, markCharge: 1, radicals });
const afterChargeTool: Record<Start, Chemistry> = {
  plain: positive(), excessPlus: positive(), dotAndExcessPlus: positive(1),
  // The added + covers the saved +1 no sign showed: the charge stays +1, the flag goes.
  uncoveredPlus: positive()
};
const afterRadicalTool: Record<Start, Chemistry> = {
  plain: { ...neutral, radicals: 1 }, excessPlus: { ...neutral, radicals: 1 }, dotAndExcessPlus: { ...neutral, radicals: 2 },
  // A dot covers no charge: the saved +1 stays flagged uncovered.
  uncoveredPlus: { charge: 1, markCharge: 1, radicals: 1, uncovered: { charge: true } }
};

describe("the sign rule, path by path, from four starting atoms", () => {
  it.each(STARTS)("charge tool + on %s", async kind => {
    await runCell(kind, chargeTool, { a: afterChargeTool[kind] });
  });

  it.each(STARTS)("radical tool dot on %s", async kind => {
    await runCell(kind, radicalTool, { a: afterRadicalTool[kind] });
  });

  it.each(STARTS)("delete the + (the atom's own, else the free one) on %s", async kind => {
    // Deleting a + the saved share never counted removes no charge; deleting the free + touches no atom.
    await runCell(kind, deleteSign, { a: startChemistry[kind] });
  });

  it.each(STARTS)("drop the free + onto the atom, %s", async kind => {
    await runCell(kind, dropOnto, { a: afterChargeTool[kind] });
  });

  it.each(STARTS)("drop the + off the atom (the atom's own, else the free one) into empty space, %s", async kind => {
    await runCell(kind, dropOff, { a: startChemistry[kind] });
  });

  it.each(STARTS)("drop w's + from w onto the atom, %s: w loses its +1, the atom gains one", async kind => {
    await runCell(kind, dropBetween, { a: afterChargeTool[kind], others: { "w/wn": neutral } });
  });

  it.each(STARTS)("nudge the molecule with its signs, %s: nothing changes, the signs keep their atom", async kind => {
    const after = await runCell(kind, nudgeMolecule, { a: startChemistry[kind] });
    for (const mark of marksOf(after).filter(item => item.id === "s1" || item.id === "d1")) {
      expect(mark).toMatchObject({ anchor: on("m", "a"), atomAssociation: "explicit" });
    }
  });

  it.each(STARTS)("nudge the + alone (the atom's own, else the free one), %s: it keeps its owner", async kind => {
    const after = await runCell(kind, nudgeSign, { a: startChemistry[kind] });
    const moved = marksOf(after).find(mark => mark.id === ownPlus(after))!;
    expect(moved.anchor.kind === "atom" ? moved.anchor.atomId : "point").toBe(kind === "excessPlus" || kind === "dotAndExcessPlus" ? "a" : "point");
  });

  it.each(STARTS)("plugin write adds a + anchored on the atom already drawn (later write, explicit), %s", async kind => {
    await runCell(kind, pluginWrite(true), { a: afterChargeTool[kind], lines: [] });
  });

  it.each(STARTS)("plugin write adds a bare + beside the atom already drawn (later write, bare), %s", async kind => {
    // A bare sign owns nothing by distance: it is recorded unresolved, the atom keeps its chemistry, and the write says so.
    const after = await runCell(kind, pluginWrite(false), { a: startChemistry[kind], lines: [BARE_PLUS] });
    expect(marksOf(after).find(mark => mark.id === "written")).toMatchObject({ atomAssociation: "unresolved" });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Writes that verify chemistry: an assistant write and a request write. Both refuse a charge change on a molecule the
// write does not declare (its expected SMILES); a declared one commits with the sign rule's numbers. Verification uses
// the desktop's own RDKit inspection (`desktopWriteInspectionContext`), so a declared structure must really match.

const inspection = () => {
  const { context } = testContext();
  return { ...context, chemistry: { ...context.chemistry, inspectStructure: desktopWriteInspectionContext().chemistry.inspectStructure } };
};
const declaredSmiles = (kind: Start) => new Map([["m", kind === "dotAndExcessPlus" ? "[CH2+]" : "[NH4+]"]]);

function assistantWrite(declared: boolean): Operation {
  return async before => {
    try {
      const verified = await verifyNormalizedAssistantWrite(inspection(), before, applyPatch(before, addWrittenPlus(true)),
        new Set(["m", "written"]), declared ? declaredSmiles(kindOf(before)) : new Map());
      return { next: verified, policy: PLUGIN_WRITE, label: "Assistant write",
        lines: signOpeningNoticesOf(verified).map(warning => warning.message) };
    } catch (error) {
      return { refused: (error as Error).message };
    }
  };
}

/** Which start a document is, read from `a` and its signs. */
function kindOf(document: ChemDraftDocument): Start {
  const a = firstAtomOf(document, "m")!;
  if (a.element === "C") return "dotAndExcessPlus";
  if (a.formalCharge === 1) return "uncoveredPlus";
  return marksOf(document).some(mark => mark.id === "s1") ? "excessPlus" : "plain";
}

/** A molecule a write inserts off the page, so the page must grow to fit it. */
const farCarbon = (id = "far"): MoleculeObject => molecule(id, [atom(`${id}-c`, { x: 2400, y: 300 }, { element: "C" })]);

/**
 * A request write as the host lands it: verification (the sign rule from the document at Send), the page fit the user
 * approved (it rebuilds the document, so what verification attached is no longer on it), then the desktop's write step,
 * which decides the signs again from the live document and carries the report (`requestWriteWithSignsDecided`).
 */
function requestWrite(patches: DocumentPatch[], scope: readonly string[], expected: Map<string, string>): Operation {
  return async before => {
    try {
      const verified = await verifyNormalizedWrite(inspection(), before, applyPatch(before, { op: "batch", patches }), new Set(scope), expected);
      // The host's plan and apply (`planRequestPageFit`), as `approvedFit?.apply()` hands the write its candidate.
      const plan = planRequestPageFit(before, verified);
      expect(plan.growth.length).toBeGreaterThan(0);
      const fitted = plan.apply();
      expect(fitted.pages[0]!.layout).not.toEqual(before.pages[0]!.layout);
      const next = requestWriteWithSignsDecided(before, fitted);
      return { next, policy: PLUGIN_WRITE, label: "Request write", lines: signOpeningNoticesOf(next).map(warning => warning.message) };
    } catch (error) {
      return { refused: (error as Error).message };
    }
  };
}

describe("writes that verify chemistry", () => {
  it.each(STARTS)("assistant write adds a + on the atom, declaring the molecule's new structure, %s", async kind => {
    await runCell(kind, assistantWrite(true), { a: afterChargeTool[kind], lines: [] });
  });

  it.each(["plain", "excessPlus", "dotAndExcessPlus"] as const)(
    "assistant write that adds a + without declaring the molecule is refused, %s", async kind => {
      await runCell(kind, assistantWrite(false), {
        refused: "refused: placing m there would change its atom count or charges during desktop normalization; choose another position."
      });
    });

  it("assistant write that adds a + covering a saved +1 no sign showed changes no charge, so it needs no declaration", async () => {
    await runCell("uncoveredPlus", assistantWrite(false), { a: positive(), lines: [] });
  });

  it.each(STARTS)("request write enlarges the page and adds a + on the atom, %s", async kind => {
    await runCell(kind, requestWrite([addWrittenPlus(true), { op: "addObject", pageId: "p", object: farCarbon() }], ["m", "written", "far"],
      new Map([...declaredSmiles(kind), ["far", "C"]])), { a: afterChargeTool[kind], copy: neutral, lines: [] });
  });

  it.each(STARTS)("G8: request write enlarges the page and inserts an N sent with +1 and its own +: it stays +1, nothing reported, %s", async kind => {
    // An incoming atom that saves its share keeps it: the + it is sent with is not counted again.
    const incoming = molecule("k", [atom("k-n", { x: 2400, y: 300 }, { formalCharge: 1, markCharge: 1 })]);
    const after = await runCell(kind, requestWrite([
      { op: "addObject", pageId: "p", object: incoming },
      { op: "addObject", pageId: "p", object: sign("k-plus", { x: 2400, y: 285 }, 1, on("k", "k-n")) }
    ], ["k", "k-plus"], new Map([["k", "[NH4+]"]])), { a: startChemistry[kind], copy: positive(), lines: [] });
    expect(marksOf(after).find(mark => mark.id === "k-plus")).toMatchObject({ anchor: on("k", "k-n"), atomAssociation: "explicit" });
  });

  it.each(STARTS)("G8: request write enlarges the page and inserts an N with a loose +: the N stays neutral, reported once, %s", async kind => {
    const incoming = molecule("k", [atom("k-n", { x: 2400, y: 300 })]);
    const after = await runCell(kind, requestWrite([
      { op: "addObject", pageId: "p", object: incoming },
      { op: "addObject", pageId: "p", object: sign("k-loose", { x: 2400, y: 285 }, 1) }
    ], ["k", "k-loose"], new Map([["k", "N"]])), { a: startChemistry[kind], copy: neutral, lines: [LOOSE_IN_WRITE] });
    expect(marksOf(after).find(mark => mark.id === "k-loose")).toMatchObject({ atomAssociation: "unresolved" });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Chemistry brought in: paste, cut then paste, Duplicate. The incoming atom keeps its own fields; a sign beyond them is
// reported and counts nothing; the original is untouched.

/** `a`'s molecule with its own signs. */
const ownSelection = (document: ChemDraftDocument) =>
  ["m", ...marksOf(document).filter(mark => mark.id === "s1" || mark.id === "d1").map(mark => mark.id)];
const copied: Record<Start, { copy: Chemistry; lines: readonly string[] }> = {
  plain: { copy: neutral, lines: [] },
  excessPlus: { copy: neutral, lines: [EXCESS_N] },
  dotAndExcessPlus: { copy: { ...neutral, radicals: 1 }, lines: [EXCESS_C] },
  uncoveredPlus: { copy: startChemistry.uncoveredPlus, lines: [] }
};

function pasteFrom(source: ChemDraftDocument): Operation {
  return before => {
    const payload = workflow.createSelectionClipboardPayload(select(source, ownSelection(source)))!;
    const pasted = workflow.pasteSelectionClipboardPayload(before, payload, { x: 300, y: 500 });
    // `commitClipboardPaste`: the incoming signs' one decision, then the commit that preserves chemistry.
    const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(before, pasted));
    return { next: decided.document, policy: preserveChemistry("paste"), label: "Paste", lines: decided.warnings.map(warning => warning.message) };
  };
}

const duplicateOwn: Operation = before => {
  const notices: { message: string }[] = [];
  const next = workflow.duplicateSelectedDocumentObjects(select(before, ownSelection(before)), undefined, [], notices as never);
  return { next, policy: preserveChemistry("duplicate"), label: "Duplicate", lines: notices.map(notice => notice.message) };
};

describe("chemistry brought in", () => {
  it.each(STARTS)("paste into the same drawing, %s", async kind => {
    const before = start(kind);
    await runOn(before, pasteFrom(before), { a: startChemistry[kind], ...copied[kind] });
  });

  it.each(STARTS)("paste into another drawing, %s", async kind => {
    const other = createEmptyDocument({ pageId: "p", now: NOW });
    await runOn(other, pasteFrom(start(kind)), copied[kind]);
  });

  it.each(STARTS)("cut then paste, %s: the pasted atom is the atom that was cut", async kind => {
    const before = start(kind);
    const payload = workflow.createSelectionClipboardPayload(select(before, ownSelection(before)))!;
    const cut: Operation = document => {
      const selected = select(document, ownSelection(document));
      const next = workflow.deleteSelectedDocumentObjects(selected);
      return { next, policy: deleteCommitChemistry("cut", selected, next), label: "Cut" };
    };
    const afterCut = await runOn(before, cut, {});
    expect(moleculesOf(afterCut).some(object => object.id === "m")).toBe(false);
    const paste: Operation = document => {
      const pasted = workflow.pasteSelectionClipboardPayload(document, payload, { x: A.x, y: A.y });
      const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(document, pasted));
      return { next: decided.document, policy: preserveChemistry("paste"), label: "Paste", lines: decided.warnings.map(warning => warning.message) };
    };
    await runOn(afterCut, paste, copied[kind]);
  });

  it.each(STARTS)("Duplicate, %s", async kind => {
    await runCell(kind, duplicateOwn, { a: startChemistry[kind], ...copied[kind] });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The structure editor. RAD=2 is one unpaired electron, RAD=3 two; RAD=1 (a singlet, paired) is refused by name. The
// parsed radical is the atom's saved share, and the opening rule draws its dots once. An atom whose saved share no sign
// shows is refused (the editor would drop it; `EDITOR_SAVE_UNSIGNED_SHARE_REFUSAL`).

function editorSave(rad: 1 | 2 | 3, options: { continued?: boolean } = {}): Operation {
  return before => {
    const host = moleculesOf(before).find(object => object.id === "m")!;
    const a = host.atoms[0]!;
    const record = `M  V30 1 ${a.element} ${(a.x / 30).toFixed(4)} ${(-a.y / 30).toFixed(4)} 0.0 0${a.formalCharge ? ` CHG=${a.formalCharge}` : ""}`;
    // A record the editor wraps ends its physical line with '-' and goes on in the next `M  V30` line.
    const atomLines = options.continued ? [`${record} -`, `M  V30 RAD=${rad}`] : [`${record} RAD=${rad}`];
    const structure = ["-INDIGO-", "", "  0  0  0  0  0  0  0  0  0  0  0 V3000", "M  V30 BEGIN CTAB",
      "M  V30 COUNTS 1 0 0 0 0", "M  V30 BEGIN ATOM", ...atomLines,
      "M  V30 END ATOM", "M  V30 BEGIN BOND", "M  V30 END BOND", "M  V30 END CTAB", "M  END"].join("\n");
    const applied = workflow.applyEditorSaveResultWithLabelWarnings(select(before, ["m"]), {
      object: { ...host, structureFormat: "molfile-v3000", structure }, warnings: []
    });
    if (applied.refusal) return { refused: applied.refusal };
    return { next: applied.document, policy: structureEditorChemistry("m"), label: "Edit Structure" };
  };
}
const dotsOn = (document: ChemDraftDocument) => {
  const a = firstAtomOf(document, "m")!;
  return marksOf(document).filter(mark => mark.markKind === "radical-dot" && mark.anchor.kind === "atom" &&
    mark.anchor.objectId === "m" && mark.anchor.atomId === a.id).length;
};

// A molecule with charge or radical signs is not taken by the structure editor at all (an existing rule, left as it is:
// broader editor identity support is a separate slice), so those two starts are refused before any radical is read.
const EDITOR_TAKES_NO_MARKED_MOLECULE =
  "This molecule has charge or radical marks; edit it on the canvas, or remove the marks first, then use the structure editor.";

describe("the structure editor's radicals", () => {
  it.each([[2, 1], [3, 2]] as const)("RAD=%i saves %i unpaired electrons, drawn once", async (rad, radicals) => {
    const after = await runCell("plain", editorSave(rad), { a: { ...neutral, radicals } });
    expect(dotsOn(after)).toBe(radicals);
    for (const kind of ["excessPlus", "dotAndExcessPlus"] as const) {
      await runCell(kind, editorSave(rad), { refused: EDITOR_TAKES_NO_MARKED_MOLECULE });
    }
    await runCell("uncoveredPlus", editorSave(rad), { refused: workflow.EDITOR_SAVE_UNSIGNED_SHARE_REFUSAL });
  });

  it.each(STARTS)("RAD=1 (a singlet) is refused, naming it, %s", async kind => {
    // The save is read first, so the singlet is named whatever else would refuse it.
    await runCell(kind, editorSave(1), { refused: workflow.EDITOR_SAVE_SINGLET_RADICAL_REFUSAL });
  });

  // C1: the editor wraps a long atom record with a trailing '-'; RAD=... then sits on the continuation line.
  it.each([[2, 1], [3, 2]] as const)("C1: a wrapped atom record with RAD=%i on the continuation saves %i unpaired electrons", async (rad, radicals) => {
    const after = await runCell("plain", editorSave(rad, { continued: true }), { a: { ...neutral, radicals } });
    expect(dotsOn(after)).toBe(radicals);
  });

  it("C1: a wrapped atom record with RAD=1 on the continuation is refused as a singlet", async () => {
    await runCell("plain", editorSave(1, { continued: true }), { refused: workflow.EDITOR_SAVE_SINGLET_RADICAL_REFUSAL });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The plugin-insert rule (a plugin or assistant write only; paste, Duplicate and opening a file never take it): an atom the
// write inserts with no saved share of a kind takes that share from the explicit signs anchored to it in the same write, so a
// neutral atom and its + in one write make +1; an atom sent with its share and its own sign stays as it was sent (no double
// count); a loose sign charges nothing and is reported. A sign a later write adds to an atom already drawn is a sign edit of
// that atom. The same three paths carry a minus and a radical dot.

type SignKind = "plus" | "minus" | "dot";
const SIGN_KINDS: readonly SignKind[] = ["plus", "minus", "dot"];
const SIGN_CASES: Record<SignKind, {
  element: string; sent: Partial<MoleculeAtom>; risen: Chemistry;
  make: (id: string, at: { x: number; y: number }, anchor?: ElectronMarkObject["anchor"]) => ElectronMarkObject;
}> = {
  plus: { element: "N", sent: { formalCharge: 1, markCharge: 1 }, risen: positive(), make: (id, at, anchor) => sign(id, at, 1, anchor) },
  minus: { element: "N", sent: { formalCharge: -1, markCharge: -1 }, risen: { charge: -1, markCharge: -1, radicals: 0 },
    make: (id, at, anchor) => sign(id, at, -1, anchor) },
  dot: { element: "C", sent: { markRadicals: 1 }, risen: { ...neutral, radicals: 1 }, make: (id, at, anchor) => sign(id, at, undefined, anchor) }
};
const INSERT_AT = { x: 300, y: 500 };

/** A plugin write of `patches` as one batch: the write's own decisions (`withWriteSignsDecided`), committed as a plugin write. */
const pluginPatches = (patches: DocumentPatch[]): Operation => before => {
  const applied = applyPluginDocumentPatch(before, ProposedDocumentPatchSchema.parse({ reason: "Write", patch: { op: "batch", patches } }));
  const decided = workflow.withWriteSignsDecided(before, applied.document, applied.insertedObjectIds);
  return { next: decided.document, policy: PLUGIN_WRITE, label: "Plugin write", lines: decided.warnings.map(warning => warning.message) };
};
/** Inserts molecule `k` (its atom sent with `sent`) and `signs` made for it, in one write. */
function insertWithSigns(kind: SignKind, options: { sent?: boolean; signs: ("anchored" | "loose")[] }): Operation {
  const { element, sent, make } = SIGN_CASES[kind];
  return pluginPatches([
    { op: "addObject", pageId: "p", object: molecule("k", [atom("k-a", INSERT_AT, { element, ...(options.sent ? sent : {}) })]) },
    ...options.signs.map((how, index) => ({ op: "addObject" as const, pageId: "p",
      object: make(`k-sign${index}`, { x: INSERT_AT.x + 15 * index, y: INSERT_AT.y - 15 }, how === "anchored" ? on("k", "k-a") : undefined) }))
  ]);
}

describe("a plugin inserts an atom and its signs in one write", () => {
  it.each(SIGN_KINDS)("an anchored %s on a neutral atom: the atom rises by it, nothing reported", async kind => {
    const after = await runCell("plain", insertWithSigns(kind, { signs: ["anchored"] }), { a: neutral, copy: SIGN_CASES[kind].risen, lines: [] });
    expect(marksOf(after).find(mark => mark.id === "k-sign0")).toMatchObject({ anchor: on("k", "k-a"), atomAssociation: "explicit" });
  });

  it.each(SIGN_KINDS)("an atom sent with its share and its own %s stays as sent: no double count", async kind => {
    await runCell("plain", insertWithSigns(kind, { sent: true, signs: ["anchored"] }), { a: neutral, copy: SIGN_CASES[kind].risen, lines: [] });
  });

  it.each(SIGN_KINDS)("a loose %s charges nothing and is reported", async kind => {
    const after = await runCell("plain", insertWithSigns(kind, { signs: ["loose"] }), { a: neutral, copy: neutral, lines: [LOOSE_IN_WRITE] });
    expect(marksOf(after).find(mark => mark.id === "k-sign0")).toMatchObject({ atomAssociation: "unresolved" });
  });

  it.each(SIGN_KINDS)("an atom sent with its share, its own %s and a loose one stays as sent; the loose one is reported", async kind => {
    await runCell("plain", insertWithSigns(kind, { sent: true, signs: ["anchored", "loose"] }), { a: neutral, copy: SIGN_CASES[kind].risen, lines: [LOOSE_IN_WRITE] });
  });

  it("two anchored + on a neutral atom: it rises by both", async () => {
    await runCell("plain", insertWithSigns("plus", { signs: ["anchored", "anchored"] }),
      { a: neutral, copy: { charge: 2, markCharge: 2, radicals: 0 }, lines: [] });
  });

  it("an atom sent with +1 and two anchored +: it stays +1 and the second + is reported as beyond its share", async () => {
    await runCell("plain", insertWithSigns("plus", { sent: true, signs: ["anchored", "anchored"] }), { a: neutral, copy: positive(), lines: [EXCESS_N] });
  });
});

describe("a later plugin write adds a sign to an atom already drawn", () => {
  const added = (kind: SignKind, how: "anchored" | "loose") => pluginPatches([{ op: "addObject", pageId: "p",
    object: SIGN_CASES[kind].make("written", { x: A.x - 15, y: A.y }, how === "anchored" ? on("m", "a") : undefined) }]);
  const risenFrom = (kind: SignKind): Chemistry => kind === "dot" ? { ...neutral, radicals: 1 } : SIGN_CASES[kind].risen;

  it.each(SIGN_KINDS)("an anchored %s on a neutral atom: the atom rises by it, nothing reported", async kind => {
    await runCell("plain", added(kind, "anchored"), { a: risenFrom(kind), lines: [] });
  });

  it.each(SIGN_KINDS)("a loose %s charges nothing and is reported", async kind => {
    const after = await runCell("plain", added(kind, "loose"), { a: neutral, lines: [BARE_PLUS] });
    expect(marksOf(after).find(mark => mark.id === "written")).toMatchObject({ atomAssociation: "unresolved" });
  });

  it.each(SIGN_KINDS)("an atom drawn with its share and its own %s, and one more %s written later: one more, no double count", async kind => {
    const { element, sent, make, risen } = SIGN_CASES[kind];
    const drawn = drawing([molecule("m", [atom("a", A, { element, ...sent })]), make("s1", { x: A.x, y: A.y - 15 }, on("m", "a"))]).installed;
    expect(chemistryOf(firstAtomOf(drawn, "m")!)).toEqual(risen);
    const twice: Chemistry = { charge: risen.charge * 2, markCharge: risen.markCharge * 2, radicals: risen.radicals * 2 };
    await runOn(drawn, added(kind, "anchored"), { a: twice, lines: [] });
  });
});

describe("paste, cut then paste and Duplicate never take the plugin-insert rule", () => {
  // N saving +1 with its own + and a second anchored +: the saved +1 is the truth, whatever way the atom comes in.
  const excess = () => drawing([molecule("m", [atom("a", A, { formalCharge: 1, markCharge: 1 })]),
    sign("s1", { x: A.x, y: A.y - 15 }, 1, on("m", "a")), sign("s2", { x: A.x + 15, y: A.y }, 1, on("m", "a"))]);
  const SECOND_EXCESS = "N1: its signs show more charge than it saves; the saved charge is kept.";
  const selected = () => ["m", "s1", "s2"];

  it("the drawing is +1 with two + on it, and the second is reported at opening", () => {
    const opened = excess();
    expect(opened.signLines).toEqual([FREE_PLUS, SECOND_EXCESS]);
    expect(chemistryOf(firstAtomOf(opened.installed, "m")!)).toEqual(positive());
  });

  it("paste keeps the saved +1", async () => {
    const source = excess().installed;
    const paste: Operation = before => {
      const payload = workflow.createSelectionClipboardPayload(select(source, selected()))!;
      const pasted = workflow.pasteSelectionClipboardPayload(before, payload, { x: 300, y: 500 });
      const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(before, pasted));
      return { next: decided.document, policy: preserveChemistry("paste"), label: "Paste", lines: decided.warnings.map(warning => warning.message) };
    };
    await runOn(source, paste, { a: positive(), copy: positive(), lines: [SECOND_EXCESS] });
  });

  it("cut then paste keeps the saved +1", async () => {
    const source = excess().installed;
    const payload = workflow.createSelectionClipboardPayload(select(source, selected()))!;
    const cut: Operation = document => {
      const picked = select(document, selected());
      const next = workflow.deleteSelectedDocumentObjects(picked);
      return { next, policy: deleteCommitChemistry("cut", picked, next), label: "Cut" };
    };
    const afterCut = await runOn(source, cut, {});
    const paste: Operation = document => {
      const pasted = workflow.pasteSelectionClipboardPayload(document, payload, { x: A.x, y: A.y });
      const decided = workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(document, pasted));
      return { next: decided.document, policy: preserveChemistry("paste"), label: "Paste", lines: decided.warnings.map(warning => warning.message) };
    };
    await runOn(afterCut, paste, { copy: positive(), lines: [SECOND_EXCESS] });
  });

  it("Duplicate keeps the saved +1", async () => {
    const source = excess().installed;
    const duplicate: Operation = before => {
      const notices: { message: string }[] = [];
      const next = workflow.duplicateSelectedDocumentObjects(select(before, selected()), undefined, [], notices as never);
      return { next, policy: preserveChemistry("duplicate"), label: "Duplicate", lines: notices.map(notice => notice.message) };
    };
    await runOn(source, duplicate, { a: positive(), copy: positive(), lines: [SECOND_EXCESS] });
  });

  it("the same atom and its + through a plugin write rise, where paste of them stays neutral", async () => {
    const source = start("excessPlus");
    const payload = workflow.createSelectionClipboardPayload(select(source, ownSelection(source)))!;
    const pasted = workflow.pasteSelectionClipboardPayload(createEmptyDocument({ pageId: "p", now: NOW }), payload, { x: 300, y: 500 });
    const pastedAtom = moleculesOf(workflow.withIncomingSignsDecided(pasted, workflow.insertedObjectIds(createEmptyDocument({ pageId: "p", now: NOW }), pasted)).document)[0]!.atoms[0]!;
    expect(chemistryOf(pastedAtom)).toEqual(neutral);
    await runCell("plain", insertWithSigns("plus", { signs: ["anchored"] }), { a: neutral, copy: positive() });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Fail closed: a commit whose signs and chemistry disagree is refused, naming the atom.

describe("the commit refuses a sign change that skipped the sign rule", () => {
  it.each(STARTS)("an explicit + patched onto the atom without the rule, %s", async kind => {
    const raw: Operation = before => ({ next: applyPatch(before, addWrittenPlus(true)), policy: CHEMISTRY_EDIT, label: "Add" });
    const element = kind === "dotAndExcessPlus" ? "C" : "N";
    // The uncovered +1 start: the + would cover the saved +1 with no change of charge, but the flag is a saved field the
    // rule alone clears.
    await runCell(kind, raw, { refused: `Cannot apply "Add": ${element}1's charge or radical signs would change without the matching change to its saved charge and unpaired electrons.` });
  });

  it("a charge changed under a text edit, with no sign edit, is refused", async () => {
    const raw: Operation = before => ({
      next: applyPatch(before, { op: "updateObject", objectId: "m", changes: {
        atoms: [{ ...firstAtomOf(before, "m")!, formalCharge: 1, markCharge: 1 }] } }),
      policy: { kind: "exempt", reason: "text edit" }, label: "Type"
    });
    await runCell("plain", raw, { refused: `Cannot apply "Type": N1's charge or unpaired electrons would change without a sign edit or a chemistry edit.` });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Copy As and the structure list warn for the molecules they export, not for the rest of the page.

describe("the copy scope's sign warning reads only the molecules copied", () => {
  it("a selection without the atom whose + exceeds its share carries no warning; selecting it does", () => {
    const before = start("excessPlus");
    expect(workflow.copyScopeSignExportWarnings(select(before, ["u", "um"]))).toEqual([]);
    expect(workflow.copyScopeSignExportWarnings(select(before, ["m", "s1"]))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Item 9: the sign rule's report reaches the caller in the write's result, not only the warnings list. An assistant
// tool's result carries the lines its write returned (`AssistantToolContext.write` → `signNotices`).

describe("the report reaches the assistant tool's result", () => {
  it("a write that returns sign lines hands them to the tool's warnings", async () => {
    const fixture = testContext();
    const context = { ...fixture.context, write: async () => ({ objectIds: [fixture.text.id], signNotices: [EXCESS_N] }) };
    const result = await applyAssistantWrite(context, { patch: { op: "batch", patches: [
      { op: "updateObject", objectId: fixture.text.id, changes: { x: 410 } }
    ] }, summary: "Moved", warnings: [], keepPageSize: true });
    expect(result.warnings).toEqual([EXCESS_N]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// G2 and the replay, each from the start its finding names, with written-out numbers.

describe("G2: dragging one sign off an atom that has a counted sign and an excess sign", () => {
  it("the counted dot dragged off C (dot counted, + beyond its share): C loses its unpaired electron; its charge stays 0", async () => {
    await runCell("dotAndExcessPlus", drop("d1", { x: 560, y: 120 }), { a: neutral });
  });

  it("the reverse, the counted + dragged off C (+ counted, dot beyond its share): C loses its charge and gains no electron", async () => {
    const opened = drawing([molecule("m", [atom("a", A, { element: "C", formalCharge: 1, markCharge: 1 })]),
      sign("s1", { x: A.x + 15, y: A.y }, 1, on("m", "a")), sign("d1", { x: A.x, y: A.y - 15 }, undefined, on("m", "a"))]);
    expect(opened.signLines).toEqual([FREE_PLUS, "C1: its signs show more unpaired electrons than it saves; the saved count is kept."]);
    expect(chemistryOf(firstAtomOf(opened.installed, "m")!)).toEqual(positive());
    await runOn(opened.installed, drop("s1", { x: 560, y: 120 }), { a: neutral });
  });
});

describe("replay: a sign dropped onto a saved share no sign showed is counted once", () => {
  it("a free + onto N saving +1 with no sign: +1, the flag cleared, and +1 again when history commits it again", async () => {
    await runCell("uncoveredPlus", dropOnto, { a: positive() });
  });

  it("a free dot onto C saving one unpaired electron with no dot: 1, the flag cleared, and 1 again", async () => {
    const opened = drawing([molecule("m", [atom("a", A, { element: "C", markRadicals: 1, markShareUncovered: { radicals: true } })])],
      [sign("fd", { x: F.x, y: F.y + 60 }, undefined)]);
    expect(chemistryOf(firstAtomOf(opened.installed, "m")!)).toEqual({ ...neutral, radicals: 1, uncovered: { radicals: true } });
    await runOn(opened.installed, drop("fd", A), { a: { ...neutral, radicals: 1 } });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// A1 and A2 (the last fix round): one sent-value rule for the atoms a write inserts and the atoms it edits. An atom's sent
// charge is `markCharge` when given, otherwise its `formalCharge` less what its label letters show; what the writer itself
// sets in the same edit is the value its signs are judged against, and a component whose signs did not change keeps it.

describe("A1: an atom sent with a charge and no markCharge, and its own + (written out)", () => {
  const sentN = (patches: DocumentPatch[] = []) => pluginPatches([
    { op: "addObject", pageId: "p", object: molecule("k", [atom("k-a", INSERT_AT, { formalCharge: 1 })]) }, ...patches]);
  const ownPlus = (id: string): DocumentPatch => ({ op: "addObject", pageId: "p",
    object: sign(id, { x: INSERT_AT.x, y: INSERT_AT.y - 15 }, 1, on("k", "k-a")) });

  it("one batch: N sent with formalCharge 1 and its + is +1 with the share recorded, never +2", async () => {
    await runCell("plain", sentN([ownPlus("k-sign0")]), { a: neutral, copy: { charge: 1, markCharge: 1, radicals: 0 }, lines: [] });
  });

  it("two writes: write 1 inserts that N, write 2 adds a + anchored to it: +1, never +2", async () => {
    const drawn = await runCell("plain", sentN(), { a: neutral, copy: { charge: 1, markCharge: 0, radicals: 0 }, lines: [] });
    await runOn(drawn, pluginPatches([ownPlus("later")]), { a: neutral, others: { "k/k-a": { charge: 1, markCharge: 1, radicals: 0 } }, lines: [] });
  });

  it("with markCharge 1 sent the atom stays +1, as before", async () => {
    await runCell("plain", insertWithSigns("plus", { sent: true, signs: ["anchored"] }),
      { a: neutral, copy: { charge: 1, markCharge: 1, radicals: 0 }, lines: [] });
  });
});

describe("A2: a write that sets one component of an atom already drawn and adds a sign of the other", () => {
  const drawnCarbon = () => drawing([molecule("m", [atom("a", A, { element: "C" })])]).installed;
  /** One plugin write: the atom's fields set, and `mark` added. */
  const setAndAdd = (changes: Partial<MoleculeAtom>, mark: ElectronMarkObject): Operation => before =>
    pluginPatches([{ op: "updateObject", objectId: "m", changes: { atoms: [{ ...firstAtomOf(before, "m")!, ...changes }] } },
      { op: "addObject", pageId: "p", object: mark }])(before);

  it("sets markRadicals 1 and adds a + anchored to C: +1 and one unpaired electron (the radical is kept)", async () => {
    await runOn(drawnCarbon(), setAndAdd({ markRadicals: 1 }, sign("written", { x: A.x - 15, y: A.y }, 1, on("m", "a"))),
      { a: { charge: 1, markCharge: 1, radicals: 1 } });
  });

  it("sets formalCharge 1 and markCharge 1 and adds a radical dot anchored to C: +1 and one unpaired electron (the charge is kept)", async () => {
    await runOn(drawnCarbon(), setAndAdd({ formalCharge: 1, markCharge: 1 }, sign("written", { x: A.x - 15, y: A.y }, undefined, on("m", "a"))),
      { a: { charge: 1, markCharge: 1, radicals: 1 } });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// A3: a change counts as declared only where the declared operation made it. A preserving commit declares the molecules it
// names or structurally edits (and the atoms of marks it moved itself), not every sign edit.

describe("A3: the commit judges each surviving atom against the document it started from", () => {
  const raw = (patch: (before: ChemDraftDocument) => DocumentPatch, policy: CommitChemistryPolicy, label: string,
    apply: (before: ChemDraftDocument, edited: ChemDraftDocument) => ChemDraftDocument = (_, edited) => edited): Operation =>
    before => ({ next: apply(before, applyPatch(before, patch(before))), policy, label });
  const withAtom = (before: ChemDraftDocument, changes: Partial<MoleculeAtom>, drop: (keyof MoleculeAtom)[] = []): DocumentPatch => {
    const changed = { ...firstAtomOf(before, "m")!, ...changes };
    for (const key of drop) delete changed[key];
    return { op: "updateObject", objectId: "m", changes: { atoms: [changed] } };
  };

  it("(a) under a preserving policy an atom saving +1 flagged uncovered loses its flag with no sign edit: refused", async () => {
    await runCell("uncoveredPlus", raw(before => withAtom(before, {}, ["markShareUncovered"]), preserveChemistry(), "Move"),
      { refused: `Cannot apply "Move": N1's charge or unpaired electrons would change without a sign edit or a chemistry edit.` });
  });

  it("(b) under a preserving policy an excess + is deleted with no declared sign edit: refused", async () => {
    await runCell("excessPlus", raw(() => ({ op: "removeObject", objectId: "s1" }), preserveChemistry(), "Move"),
      { refused: `Cannot apply "Move": N1's charge or radical signs would be added, removed or moved without a sign edit or a chemistry edit.` });
  });

  it("(b) the same delete made as a delete (the owner molecule declared) is accepted", async () => {
    await runCell("excessPlus", deleteSign, { a: neutral });
  });

  it("(c) a text edit adds one + and sets the atom's formalCharge from 0 to 4, even through the sign rule: refused", async () => {
    await runCell("plain", raw(before => ({ op: "batch", patches: [withAtom(before, { formalCharge: 4 }), addWrittenPlus(true)] }),
      { kind: "exempt", reason: "text edit" }, "Type", (before, edited) => applyOwnedSignEdit(before, edited)),
    { refused: `Cannot apply "Type": N1's charge or radical signs would be added, removed or moved without a sign edit or a chemistry edit.` });
  });
});
