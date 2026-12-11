// Job rot-pin (AGENTS.md section 7: an operation that cannot preserve chemical meaning must warn or
// fail, never degrade quietly). Probe report mrot-live-check-1.2.5: on a molecule with a stored frame
// rotation, a charge, radical or lone-pair mark linked to an atom but not flagged explicit was
// re-matched against the atom's UNTURNED stored coordinates on every commit, so an unrelated commit,
// a rotate or a flip silently moved or dropped lone pairs and formal charges. Two rules are pinned:
// (1) an atom-linked mark on a molecule with a stored rotation stays on its stored link, explicit or
// not; (2) the commit chemistry guard compares lone-pair counts per atom too.
// Every expected value below is written by hand from the chemistry: methoxide keeps its -1 and its
// lone pair on O; carbon never gains either.
import { describe, expect, it } from "vitest";
import {
  applyPatch, applyPatches, createEmptyDocument, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject,
  type MoleculeAtom, type MoleculeBond, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  createNativeTextObject, nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles, phase4Timestamp
} from "@chemdraft/document-workflow-core";
import * as workflow from "./documentWorkflow";
import { resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";
import {
  CHEMISTRY_EDIT, PRESERVE_CHEMISTRY, commitChemistryRefusals, flipChemistry, policyChemistryRefusals,
  selectionTransformChemistry, type CommitChemistryPolicy
} from "./commitChemistryGuard";
import { electronMarkDrawing } from "../../../packages/document-workflow-core/test/electronMarkContractFixtures";

type Doc = ChemDraftDocument;

const page = (document: Doc) => document.pages[0]!;
function molecule(document: Doc, id: string): MoleculeObject {
  const found = page(document).objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id);
  if (!found) throw new TypeError(`No molecule ${id}`);
  return found;
}
function atom(document: Doc, moleculeId: string, atomId: string): MoleculeAtom {
  const found = molecule(document, moleculeId).atoms.find(candidate => candidate.id === atomId);
  if (!found) throw new TypeError(`No atom ${atomId} in ${moleculeId}`);
  return found;
}
function mark(document: Doc, id: string): ElectronMarkObject {
  const found = page(document).objects.find((object): object is ElectronMarkObject => object.type === "electron-mark" && object.id === id);
  if (!found) throw new TypeError(`No electron mark ${id}`);
  return found;
}
const marks = (document: Doc) =>
  page(document).objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
/** Lone pairs whose stored link is this atom. */
const lonePairs = (document: Doc, moleculeId: string, atomId: string) => marks(document).filter(candidate =>
  candidate.markKind === "lone-pair" && candidate.anchor.kind === "atom" &&
  candidate.anchor.objectId === moleculeId && candidate.anchor.atomId === atomId).length;
const chemistryOf = (document: Doc, moleculeId: string, atomId: string) => {
  const found = atom(document, moleculeId, atomId);
  return { q: found.formalCharge, lp: lonePairs(document, moleculeId, atomId) };
};

/** MainWindow's commit funnel: carry marks with their atoms, normalize, then the chemistry guard. */
function funnel(before: Doc, next: Doc, policy: CommitChemistryPolicy) {
  const after = workflow.normalizeCommittedDocument(workflow.carryElectronMarksWithMovedAtoms(before, next, policy));
  const refusals = policyChemistryRefusals(policy, {
    before, next, after, normalize: workflow.committedNormalForm, markAtoms: workflow.committedElectronMarkAtoms
  });
  return { after, refusals };
}
const select = (document: Doc, ids: readonly string[]) => workflow.selectDocumentObjects(document, page(document).id, [...ids]);

/** An unrelated commit: a text "note" added at (60, 60). */
function addText(document: Doc) {
  const next = applyPatch(document, { op: "addObject", pageId: page(document).id,
    object: createNativeTextObject(document, { x: 60, y: 60 }, "note") }, { now: phase4Timestamp });
  return funnel(document, next, PRESERVE_CHEMISTRY);
}
/** Save to the native envelope, open it again, then commit a text. */
function saveReopenText(document: Doc) {
  const reopened = workflow.openNativeDocument(workflow.createNativeSavePayload(document).contents).document;
  if (!reopened) throw new Error("The saved envelope does not open");
  return addText(reopened);
}
const centerOf = (object: MoleculeObject) => ({ x: object.x + object.width / 2, y: object.y + object.height / 2 });
/** Rotate the selected molecule and its marks by `degrees` about its centre, as the rotate commands commit. */
function rotate(document: Doc, ids: readonly string[], moleculeId: string, degrees: number) {
  const selected = select(document, ids);
  const turned = workflow.rotateDocumentObjectsAroundPoint(selected, ids, centerOf(molecule(selected, moleculeId)), degrees);
  const resolved = resolveElectronMarksInSelectionTransform(selected, turned, { motion: "turn" });
  expect(resolved.refused).toBeFalsy();
  return funnel(selected, resolved.document, selectionTransformChemistry("rotate", resolved.independentlyMovedMarkIds));
}
/** Flip Horizontal of the selected molecule and its marks, as the Flip command commits. */
function flip(document: Doc, ids: readonly string[]) {
  const selected = select(document, ids);
  const flipped = workflow.flipSelectedDocumentObjects(selected, "horizontal");
  const resolved = resolveElectronMarksInSelectionTransform(selected, flipped, { motion: "mirror" });
  expect(resolved.refused).toBeFalsy();
  return funnel(selected, resolved.document, flipChemistry("flip", resolved.independentlyMovedMarkIds));
}
/** Rotate every atom of the molecule as one selected part by `degrees` (a part rotate keeps the stored frame). */
function rotateAtoms(document: Doc, moleculeId: string, degrees: number) {
  const host = molecule(document, moleculeId);
  const turned = workflow.rotateNativeMoleculeParts(document, { objectId: moleculeId, kind: "parts",
    atomIds: host.atoms.map(item => item.id), bondIds: host.bonds.map(item => item.id) }, degrees);
  const resolved = resolveElectronMarksInSelectionTransform(document, turned, { motion: "turn" });
  expect(resolved.refused).toBeFalsy();
  return funnel(document, resolved.document, selectionTransformChemistry("rotate", resolved.independentlyMovedMarkIds));
}
/** A frame turn: the molecule's stored rotation grows by `degrees`; the commit funnel carries its marks. */
function frameTurn(document: Doc, moleculeId: string, degrees: number) {
  const next = applyPatch(document, { op: "updateObject", objectId: moleculeId,
    changes: { rotation: molecule(document, moleculeId).rotation + degrees } }, { now: phase4Timestamp });
  return funnel(document, next, PRESERVE_CHEMISTRY);
}
/** One arrow-key press (ArrowLeft, 1 px) on the selected mark, as the nudge commits it. */
function nudge(document: Doc, ids: readonly string[]) {
  const selected = select(document, ids);
  const moved = workflow.moveCanvasSelectionWithPositions(selected, [], { x: -1, y: 0 }).document;
  const resolved = resolveElectronMarksInSelectionTransform(selected, moved);
  expect(resolved.refused).toBeFalsy();
  return funnel(selected, resolved.document, selectionTransformChemistry("move", resolved.independentlyMovedMarkIds));
}

/** The contract fixture with the charge mark's explicit flag removed, as an older or plugin file has it. */
function nonExplicitCharge(angle: 90 | 180): Doc {
  const document = electronMarkDrawing(angle);
  const { atomAssociation: _flag, ...rest } = mark(document, "m");
  return { ...document, pages: [{ ...page(document), objects: page(document).objects.map(object => object.id === "m" ? rest : object) }] };
}

// F/C=C/CO drawn as a 22 px zigzag (F and the CH2 trans across C=C), its frame turned 37 degrees.
function fluoroallylAlcohol(rotation: number): Doc {
  const atoms: MoleculeAtom[] = [
    { id: "f", element: "F", x: 160, y: 211, formalCharge: 0 },
    { id: "c1", element: "C", x: 179.05, y: 200, formalCharge: 0 },
    { id: "c2", element: "C", x: 198.1, y: 211, formalCharge: 0 },
    { id: "c3", element: "C", x: 217.15, y: 200, formalCharge: 0 },
    { id: "o", element: "O", x: 236.2, y: 211, formalCharge: 0 }
  ];
  const bonds: MoleculeBond[] = [
    { id: "fc", fromAtomId: "f", toAtomId: "c1", order: "single" },
    { id: "cc", fromAtomId: "c1", toAtomId: "c2", order: "double" },
    { id: "c2c3", fromAtomId: "c2", toAtomId: "c3", order: "single" },
    { id: "co", fromAtomId: "c3", toAtomId: "o", order: "single" }
  ];
  const xs = atoms.map(item => item.x), ys = atoms.map(item => item.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  const M: MoleculeObject = {
    id: "M", type: "molecule", x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, rotation, style: {},
    atoms, bonds, structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, bonds),
    chemistry: nativeSingleBondGraphMetadata(atoms, bonds), superatoms: [], rGroups: []
  };
  const document = createEmptyDocument({ pageId: "p", now: new Date("2026-01-01T00:00:00.000Z") });
  page(document).objects = [M as DocumentObject];
  return document;
}

describe("rot-pin case 1: ordinary UI route at stored rotation 37", () => {
  it("tool lone pair on O, two arrow nudges, a text commit, then rotate 31: O keeps lp 1 and charge -1", () => {
    let document = workflow.normalizeCommittedDocument(fluoroallylAlcohol(37));
    const target = { kind: "atom" as const, objectId: "M", atomId: "o" };
    document = funnel(document, workflow.applyChargeToolAtNativeAtom(document, -1, target), CHEMISTRY_EDIT).after;
    // The lone-pair tool dragged out to the east of O (page direction 0 rad).
    document = funnel(document, workflow.applyChargeToolAtNativeAtom(document, { kind: "lone-pair" }, target, 0), CHEMISTRY_EDIT).after;
    const pair = marks(document).find(candidate => candidate.markKind === "lone-pair")!;
    const charge = marks(document).find(candidate => candidate.markKind === "charge")!;
    expect(pair.atomAssociation).toBe("explicit");
    expect(chemistryOf(document, "M", "o")).toStrictEqual({ q: -1, lp: 1 });

    for (let press = 0; press < 2; press += 1) {
      const nudged = nudge(document, [pair.id]);
      expect(nudged.refusals).toStrictEqual([]);
      document = nudged.after;
    }
    // The route the report found: the nudge left the pair linked to O without its explicit flag.
    expect(mark(document, pair.id).anchor).toStrictEqual({ kind: "atom", objectId: "M", atomId: "o" });
    expect(mark(document, pair.id).atomAssociation).toBeUndefined();
    expect(chemistryOf(document, "M", "o")).toStrictEqual({ q: -1, lp: 1 });

    const text = addText(document);
    expect(text.refusals).toStrictEqual([]);
    expect(chemistryOf(text.after, "M", "o")).toStrictEqual({ q: -1, lp: 1 });

    const turned = rotateAtoms(select(text.after, ["M", pair.id, charge.id]), "M", 31);
    expect(turned.refusals).toStrictEqual([]);
    expect(molecule(turned.after, "M").rotation).toBe(37);
    expect(chemistryOf(turned.after, "M", "o")).toStrictEqual({ q: -1, lp: 1 });
    expect(mark(turned.after, pair.id).anchor).toStrictEqual({ kind: "atom", objectId: "M", atomId: "o" });
    for (const other of ["f", "c1", "c2", "c3"]) expect(chemistryOf(turned.after, "M", other)).toStrictEqual({ q: 0, lp: 0 });
  });

  it("contract fixture at 37: a 31 degree frame turn keeps the lone pair on O", () => {
    const turned = frameTurn(electronMarkDrawing(37), "A", 31);
    expect(turned.refusals).toStrictEqual([]);
    expect(molecule(turned.after, "A").rotation).toBe(68);
    expect(chemistryOf(turned.after, "A", "o")).toStrictEqual({ q: -1, lp: 1 });
    expect(chemistryOf(turned.after, "A", "c")).toStrictEqual({ q: 0, lp: 0 });
    expect(mark(turned.after, "lp").anchor).toStrictEqual({ kind: "atom", objectId: "A", atomId: "o" });
  });
});

describe.each([90, 180] as const)("rot-pin case 2: contract fixture at stored rotation %i", angle => {
  it("an unrelated text commit keeps the non-explicit lone pair linked to O", () => {
    const text = addText(electronMarkDrawing(angle));
    expect(text.refusals).toStrictEqual([]);
    expect(mark(text.after, "lp").anchor).toStrictEqual({ kind: "atom", objectId: "A", atomId: "o" });
    expect(chemistryOf(text.after, "A", "o")).toStrictEqual({ q: -1, lp: 1 });
    expect(chemistryOf(text.after, "A", "c")).toStrictEqual({ q: 0, lp: 0 });
  });

  it("after save, reopen and a text commit the lone pair is still on O", () => {
    const first = addText(electronMarkDrawing(angle));
    const again = saveReopenText(first.after);
    expect(again.refusals).toStrictEqual([]);
    expect(mark(again.after, "lp").anchor).toStrictEqual({ kind: "atom", objectId: "A", atomId: "o" });
    expect(chemistryOf(again.after, "A", "o")).toStrictEqual({ q: -1, lp: 1 });
    expect(chemistryOf(again.after, "A", "c")).toStrictEqual({ q: 0, lp: 0 });
  });
});

describe("rot-pin case 3: contract fixture with a non-explicit charge mark", () => {
  const edits = {
    "an unrelated text commit": (document: Doc) => addText(document),
    "rotate 31": (document: Doc) => rotate(document, ["A", "m", "lp"], "A", 31),
    "flip horizontal": (document: Doc) => flip(document, ["A", "m", "lp"])
  };
  for (const angle of [90, 180] as const) {
    for (const [name, edit] of Object.entries(edits)) {
      it(`at ${angle}: ${name} keeps the -1 on O and never on C`, () => {
        const start = nonExplicitCharge(angle);
        expect(mark(start, "m").atomAssociation).toBeUndefined();
        const result = edit(start);
        expect(result.refusals).toStrictEqual([]);
        expect(mark(result.after, "m").anchor).toStrictEqual({ kind: "atom", objectId: "A", atomId: "o" });
        expect(atom(result.after, "A", "o")).toMatchObject({ formalCharge: -1, markCharge: -1 });
        expect(atom(result.after, "A", "c").formalCharge).toBe(0);
        expect(atom(result.after, "A", "c").markCharge ?? 0).toBe(0);
      });
    }
  }
});

describe("rot-pin: the chemistry guard compares lone-pair counts", () => {
  const identity = (document: Doc) => document;
  const markAtoms = workflow.committedElectronMarkAtoms;
  const target = { kind: "atom" as const, objectId: "A", atomId: "o" };
  /** A committed CH3-O(-) (unturned) with one explicit lone pair on O. */
  function withPairOnO(): Doc {
    const document = applyPatch(workflow.normalizeCommittedDocument(electronMarkDrawing(0)), { op: "updateObject", objectId: "lp",
      changes: { anchor: { kind: "atom", objectId: "A", atomId: "o" }, atomAssociation: "explicit" } }, { now: phase4Timestamp });
    expect(chemistryOf(document, "A", "o")).toStrictEqual({ q: -1, lp: 1 });
    return document;
  }

  it("refuses a planted commit that moves a lone pair from O to C; the lone-pair tool on O still lands", () => {
    const before = withPairOnO();
    const after = applyPatch(before, { op: "updateObject", objectId: "lp",
      changes: { anchor: { kind: "atom", objectId: "A", atomId: "c" } } }, { now: phase4Timestamp });
    expect(chemistryOf(after, "A", "c")).toStrictEqual({ q: 0, lp: 1 });
    const refusals = commitChemistryRefusals({ before, next: after, after, normalize: identity, markAtoms, operation: "add this text" });
    expect(refusals).toStrictEqual([
      'Cannot add this text without changing the chemistry of molecule "A": its atom "c" would have 1 lone pair instead of 0.',
      'Cannot add this text without changing the chemistry of molecule "A": its atom "o" would have 0 lone pairs instead of 1.'
    ]);

    // The tool targets O: a second lone pair lands, as a chemistry edit and as a scoped edit of A.
    const placed = workflow.applyChargeToolAtNativeAtom(before, { kind: "lone-pair" }, target);
    const added = funnel(before, placed, CHEMISTRY_EDIT);
    expect(added.refusals).toStrictEqual([]);
    expect(chemistryOf(added.after, "A", "o")).toStrictEqual({ q: -1, lp: 2 });
    expect(funnel(before, placed, { kind: "preserve", editedMoleculeIds: ["A"] }).refusals).toStrictEqual([]);
    // An unrelated commit that leaves every lone pair where it was passes.
    expect(addText(before).refusals).toStrictEqual([]);
  });

  it("refuses a planted commit that unlinks a lone pair; deleting the pair still lands", () => {
    const before = withPairOnO();
    const after = applyPatch(before, { op: "updateObject", objectId: "lp",
      changes: { anchor: { kind: "point", point: { x: 217, y: 207 } }, atomAssociation: "explicit" } }, { now: phase4Timestamp });
    expect(chemistryOf(after, "A", "o")).toStrictEqual({ q: -1, lp: 0 });
    expect(commitChemistryRefusals({ before, next: after, after, normalize: identity, markAtoms })).toStrictEqual([
      'Cannot complete this edit without changing the chemistry of molecule "A": its atom "o" would have 0 lone pairs instead of 1.'
    ]);

    const removed = applyPatches(before, [{ op: "removeObject", objectId: "lp" }], { now: phase4Timestamp });
    for (const policy of [CHEMISTRY_EDIT, { kind: "preserve", editedMoleculeIds: ["A"] } as const]) {
      const removal = funnel(before, removed, policy);
      expect(removal.refusals).toStrictEqual([]);
      expect(chemistryOf(removal.after, "A", "o")).toStrictEqual({ q: -1, lp: 0 });
    }
  });
});
