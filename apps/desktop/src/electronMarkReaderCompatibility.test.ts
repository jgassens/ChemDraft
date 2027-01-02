// @vitest-environment node
import { describe, expect, it } from "vitest";
import { applyPatch, applyPatches, createEmptyDocument, type ChemDraftDocument, type ElectronMarkObject, type MoleculeAtom,
  type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { isEditableNativeMoleculeGraph, phase4Timestamp } from "@chemdraft/document-workflow-core";
import { alignSelectedDocumentObjects, applyChargeToolAtNativeAtom, createSelectionClipboardPayload, electronMarkChemistryChanges,
  normalizeCommittedDocument, selectDocumentObjects } from "./documentWorkflow";
import { chargeAssociationUndoLabel } from "./electronMarkUndoLabel";
import { resolveElectronMarksInSelectionTransform } from "./electronMarkDrop";
import { dropMark, electronMarkDropFixture } from "./testSupport/electronMarkDropFixture";
import { nearBenzeneAtom, staleAnchorDrawing } from "./testSupport/staleAnchorDrawing";

/**
 * Compatibility pins for the desktop electron-mark readers that keep their own rule in stage 2 of the
 * mark-ownership plan. Each case states today's answer. A later change to one of these readers is a
 * decision, and it changes the case on purpose; none of them is a defect report.
 *
 * Kept as it is on purpose (the stage that decides it):
 * - the charge tool's first literal match in page order, then the nearest object-anchored charge of the
 *   molecule within the raw radius (row E; stage 5);
 * - `chargeAssociationUndoLabel`'s literal ends for atom links and none for points: commit owners would add
 *   "Attach Charge", "Remove Charge" or "Transfer Charge" to unchanged edits and drop it from a literal
 *   rewrite (row U; stage 4);
 * - `electronMarkChemistryChanges` (row H; stage 4);
 * - `selectionLayoutUnits` (row J; stage 5);
 * - the raw warning or refusal check in `applyLayoutItemMoves`, whose commit form could remove a warning or
 *   a refusal (row J; stage 5);
 * - `atomOwnedMarksByMoleculeId` and the copies, literal for explicit links because the commit rule skips
 *   graphs it cannot normalize (row K; stage 4);
 * - `resolveElectronMarksInSelectionTransform`, raw: where a point mark shares its id with an earlier far,
 *   unproven bond mark of a turned molecule, the commit pass can clear the entry the raw pass gives that id
 *   and the explicit patch would change (row N; stage 4);
 * - `clearScaledElectronMarksOfLabels` (stage 5), drop capture and stickiness radii (1.3), and the retained
 *   drag preview, which is paint only (stage 3).
 */

const pageOf = (document: ChemDraftDocument) => document.pages[0];
const marksOf = (document: ChemDraftDocument) => pageOf(document).objects.filter((object): object is ElectronMarkObject => object.type === "electron-mark");
const markById = (document: ChemDraftDocument, id: string) => marksOf(document).find(mark => mark.id === id)!;
const moleculeById = (document: ChemDraftDocument, id: string) =>
  pageOf(document).objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;
const centered = (mark: ElectronMarkObject, x: number, y: number) => ({ x: x - mark.width / 2, y: y - mark.height / 2 });
const edit = (document: ChemDraftDocument, objectId: string, changes: Record<string, unknown>) =>
  applyPatch(document, { op: "updateObject", objectId, changes } as never, { now: phase4Timestamp });
const atomFields = (atoms: readonly MoleculeAtom[]) =>
  atoms.map(atom => ({ id: atom.id, formalCharge: atom.formalCharge, markCharge: atom.markCharge, markRadicals: atom.markRadicals }));

describe("charge tool (row E)", () => {
  // Was: "bumps the first literal match in page order and leaves a later explicit mark alone" — 1.2.7 stage 5 decision:
  // a press bumps only the sign the atom owns (explicit), never a literal or nearby match.
  it("bumps the sign the atom owns and leaves an unowned literal match alone", () => {
    const { document: base, nitrogen } = electronMarkDropFixture();
    const source = dropMark(base);
    // The tool now records its sign explicitly; drop that record so the far sign is a literal, unowned match.
    const far = edit(base, source.id, { ...centered(source, 600, 100), atomAssociation: undefined });
    const farMark = markById(far, source.id);
    const strong: ElectronMarkObject = { ...farMark, id: "strong", charge: 2, atomAssociation: "explicit",
      ...centered(farMark, nitrogen.x, nitrogen.y - 22) };
    const document = applyPatch(far, { op: "addObject", pageId: pageOf(far).id, object: strong }, { now: phase4Timestamp });
    expect(marksOf(document).map(mark => mark.id)).toEqual([source.id, "strong"]);
    expect(farMark.anchor).toEqual({ kind: "atom", objectId: "boc_glycine", atomId: nitrogen.id });
    expect(farMark.atomAssociation).toBeUndefined();

    const result = applyChargeToolAtNativeAtom(document, 1,
      { kind: "atom", objectId: "boc_glycine", atomId: nitrogen.id, distanceToPointer: 0 });
    expect(markById(result, source.id).charge).toBe(1);
    expect(markById(result, "strong").charge).toBe(3);
    expect(result.selection.objectIds).toEqual(["strong"]);
  });
});

describe("Undo label (row U)", () => {
  // Was: "names a literal rewrite whose commit owner stays put as a transfer" — stage 4 decision: the label reads commit
  // owners only, and a sign with no recorded association has none before or after a literal rewrite.
  it("keeps the plain label for a literal rewrite of a sign that has no owner", () => {
    const drawing = staleAnchorDrawing({ kind: "charge", charge: 1 }, nearBenzeneAtom, undefined, { consistent: true });
    const benzene = moleculeById(drawing.document, drawing.benzeneId);
    expect(drawing.owner).toBeUndefined();
    const before = drawing.document;
    const after = edit(before, drawing.markId,
      { anchor: { kind: "atom", objectId: benzene.id, atomId: benzene.atoms[0].id } });
    expect(chargeAssociationUndoLabel(before, after, "Move")).toBe("Move");
    const owned = edit(before, drawing.markId,
      { anchor: { kind: "atom", objectId: benzene.id, atomId: benzene.atoms[0].id }, atomAssociation: "explicit" });
    expect(chargeAssociationUndoLabel(before, owned, "Move")).toBe("Move and Attach Charge");
  });

  it("keeps the plain label for a move between point anchors", () => {
    const { document: base, nitrogen } = electronMarkDropFixture();
    const mark = dropMark(base);
    const below = centered(mark, nitrogen.x, nitrogen.y + 10);
    const before = edit(base, mark.id, { ...below, anchor: { kind: "point" } });
    const after = edit(before, mark.id, { ...centered(mark, 600, 100), anchor: { kind: "point" } });
    expect(markById(before, mark.id).anchor).toEqual({ kind: "point" });
    expect(markById(after, mark.id).anchor).toEqual({ kind: "point" });
    expect(chargeAssociationUndoLabel(before, after, "Move")).toBe("Move");
  });
});

describe("copies (row K)", () => {
  it("whole copy of a graph the commit cannot read keeps the explicit mark and the atom fields", () => {
    const drawing = staleAnchorDrawing({ kind: "charge", charge: 1 }, nearBenzeneAtom, undefined, { consistent: true });
    const source = moleculeById(drawing.document, drawing.moleculeId);
    const nitrogenId = (markById(drawing.document, drawing.markId).anchor as { atomId: string }).atomId;
    const bond = source.bonds[0];
    const bonds: MoleculeBond[] = source.bonds.map(candidate => candidate.id === bond.id ? { ...candidate, toAtomId: candidate.fromAtomId } : candidate);
    let document = edit(drawing.document, source.id, { bonds });
    document = edit(document, drawing.markId, { atomAssociation: "explicit" });
    const broken = moleculeById(document, source.id);
    expect(isEditableNativeMoleculeGraph(broken)).toBe(false);

    const payload = createSelectionClipboardPayload(selectDocumentObjects(document, pageOf(document).id, [source.id]))!;
    const copiedMark = payload.objects.find(object => object.id === drawing.markId) as ElectronMarkObject;
    expect(copiedMark.anchor).toEqual({ kind: "atom", objectId: "boc_glycine", atomId: nitrogenId });
    expect(copiedMark.atomAssociation).toBe("explicit");
    const copiedMolecule = payload.objects.find(object => object.id === source.id) as MoleculeObject;
    expect(atomFields(copiedMolecule.atoms)).toEqual(atomFields(broken.atoms));
  });

  it("fragment copy takes the explicit mark by its literal atom and leaves the stale one", () => {
    const drawing = staleAnchorDrawing({ kind: "charge", charge: 1 }, nearBenzeneAtom, undefined, { consistent: true });
    const source = moleculeById(drawing.document, drawing.moleculeId);
    const stale = markById(drawing.document, drawing.markId);
    // Was: the stale mark's owner was benzene by distance — it has none now, and is still not copied with the fragment.
    expect(drawing.owner).toBeUndefined();
    const nitrogenId = (stale.anchor as { atomId: string }).atomId;
    const fragmentMark: ElectronMarkObject = { ...stale, id: "fragmentMark", atomAssociation: "explicit", ...centered(stale, 600, 100) };
    const document = applyPatch(drawing.document, { op: "addObject", pageId: pageOf(drawing.document).id, object: fragmentMark },
      { now: phase4Timestamp });
    const neighbors = source.bonds.flatMap(bond => bond.fromAtomId === nitrogenId ? [bond.toAtomId] : bond.toAtomId === nitrogenId ? [bond.fromAtomId] : []);
    expect(neighbors.length).toBeGreaterThan(0);
    const atomIds = [nitrogenId, ...neighbors];

    const payload = createSelectionClipboardPayload(selectDocumentObjects(document, pageOf(document).id, []),
      [{ objectId: source.id, atomIds, bondIds: [] }])!;
    const copied = payload.objects.find(object => object.id === "fragmentMark") as ElectronMarkObject;
    expect(copied.anchor).toEqual({ kind: "atom", objectId: "boc_glycine", atomId: nitrogenId });
    expect(copied.atomAssociation).toBe("explicit");
    expect(payload.objects.some(object => object.id === drawing.markId)).toBe(false);
    const fragment = payload.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
    const sourceFields = new Map(atomFields(source.atoms).map(fields => [fields.id, fields]));
    expect(fragment.atoms.length).toBeGreaterThan(0);
    for (const fields of atomFields(fragment.atoms)) expect(fields).toEqual(sourceFields.get(fields.id));
  });
});

describe("chemistry-change report (row H)", () => {
  it("reports a change only for an end atom the mark names", () => {
    const { document: base, nitrogen } = electronMarkDropFixture();
    const source = dropMark(base);
    expect(moleculeById(base, "boc_glycine").atoms.find(atom => atom.id === nitrogen.id)!.formalCharge).toBe(1);
    const below = centered(source, nitrogen.x, nitrogen.y + 12);
    const placed = (anchor: ElectronMarkObject["anchor"]) => edit(base, source.id, { ...below, anchor });
    const neutralized = (document: ChemDraftDocument) => edit(document, "boc_glycine", {
      atoms: moleculeById(document, "boc_glycine").atoms.map(atom => atom.id === nitrogen.id ? { ...atom, formalCharge: 0, markCharge: 0 } : atom)
    });

    const point = placed({ kind: "point", point: { x: nitrogen.x, y: nitrogen.y + 12 } });
    expect(electronMarkChemistryChanges(point, neutralized(point))).toEqual([]);

    const link = placed({ kind: "atom", objectId: "boc_glycine", atomId: nitrogen.id });
    expect(electronMarkChemistryChanges(link, neutralized(link))).toEqual([{
      markId: source.id, objectIdBefore: "boc_glycine", atomIdBefore: nitrogen.id,
      objectIdAfter: "boc_glycine", atomIdAfter: nitrogen.id, chargeDelta: -1, radicalDelta: 0
    }]);

    const moved = edit(link, source.id, { x: markById(link, source.id).x + 5 });
    expect(electronMarkChemistryChanges(link, moved)).toEqual([]);
  });
});

/** Methanol `A` at the given rotation, plus (for the layout case) ethane `E`, higher and farther left. */
function layoutDocument(rotation: number, extras: "layout" | "none") {
  const blank = createEmptyDocument();
  const pageId = pageOf(blank).id;
  const atoms: MoleculeAtom[] = [
    { id: "c", element: "C", x: 160, y: 200, formalCharge: 0 },
    { id: "o", element: "O", x: 240, y: 200, formalCharge: 0 }
  ];
  const bonds: MoleculeBond[] = [{ id: "co", fromAtomId: "c", toAtomId: "o", order: "single" } as MoleculeBond];
  const molecule = (id: string, structure: string, moleculeAtoms: MoleculeAtom[], moleculeBonds: MoleculeBond[],
    frame: { x: number; y: number; width: number; height: number }, turn: number): MoleculeObject => ({
    id, type: "molecule", ...frame, rotation: turn, style: {}, structure, structureFormat: "smiles",
    atoms: moleculeAtoms, bonds: moleculeBonds, superatoms: [], rGroups: []
  }) as MoleculeObject;
  const objects: MoleculeObject[] = [molecule("A", "CO", atoms, bonds, { x: 160, y: 200, width: 80, height: 0 }, rotation)];
  if (extras === "layout") {
    objects.push(molecule("E", "CC", [
      { id: "e1", element: "C", x: 40, y: 60, formalCharge: 0 }, { id: "e2", element: "C", x: 62, y: 60, formalCharge: 0 }
    ], [{ id: "ee", fromAtomId: "e1", toAtomId: "e2", order: "single" } as MoleculeBond], { x: 40, y: 60, width: 22, height: 0 }, 0));
  }
  return { blank, pageId, objects };
}

const markLiteral = (id: string, anchor: ElectronMarkObject["anchor"], cx: number, cy: number): ElectronMarkObject => ({
  id, type: "electron-mark", markKind: "charge", charge: -1, anchor, x: cx - 6, y: cy - 6, width: 12, height: 12, rotation: 0, style: {}
}) as ElectronMarkObject;

describe("layout grouping and the layout-move check (row J)", () => {
  const build = () => {
    const { blank, pageId, objects } = layoutDocument(90, "layout");
    const mark = markLiteral("m", { kind: "bond", objectId: "A", bondId: "co" }, 240, 190);
    const document = applyPatches(blank, [...objects, mark].map(object => ({ op: "addObject" as const, pageId, object })), { now: phase4Timestamp });
    return { document, pageId };
  };
  const origin = (document: ChemDraftDocument, id: string) => {
    const object = pageOf(document).objects.find(candidate => candidate.id === id)!;
    return { x: object.x, y: object.y };
  };

  // Was: "moves the host and its raw-owned mark together" — the legacy bond mark has no owner now, so it is its own unit.
  it("aligns a selected legacy bond mark as its own unit, not with the host it has no ownership of", () => {
    const { document, pageId } = build();
    const selected = selectDocumentObjects(document, pageId, ["A", "m", "E"]);
    const aligned = alignSelectedDocumentObjects(selected, "top");
    const delta = (id: string) => ({ dx: origin(aligned, id).x - origin(selected, id).x, dy: origin(aligned, id).y - origin(selected, id).y });
    expect(delta("A").dy).not.toBe(0);
    expect(delta("A").dx).toBe(0);
    expect(delta("m")).not.toEqual(delta("A"));
    expect(delta("E")).toEqual({ dx: 0, dy: 0 });
  });

  // Was: the bond mark's raw owner O was lost and warned about — a legacy bond mark has no owner now, so nothing is lost.
  it("moves the host away from an unselected legacy bond mark with no warning: the mark has no owner to lose", () => {
    const { document, pageId } = build();
    const selectedHost = selectDocumentObjects(document, pageId, ["A", "E"]);
    const warnings: string[] = [];
    const aligned = alignSelectedDocumentObjects(selectedHost, "left", warnings);
    expect(origin(aligned, "A").x).toBeLessThan(origin(selectedHost, "m").x - 100);
    expect(origin(aligned, "m")).toEqual(origin(selectedHost, "m"));
    expect(warnings).toEqual([]);
    expect(() => alignSelectedDocumentObjects(selectedHost, "left")).not.toThrow();
  });
});

describe("selection-transform resolver (row N)", () => {
  // Was: "turns a moved plain point mark into an explicit point" — moving decides nothing now; the mark keeps waiting for
  // its decision and the commit records it unresolved where it ends.
  it("leaves a moved plain point mark undecided, and the commit records it unresolved at its final center", () => {
    const { blank, pageId, objects } = layoutDocument(0, "none");
    const mark = markLiteral("q", { kind: "point" }, 240, 240);
    const document = applyPatches(blank, [...objects, mark].map(object => ({ op: "addObject" as const, pageId, object })), { now: phase4Timestamp });
    const selected = selectDocumentObjects(document, pageId, ["q"]);
    const moved = applyPatch(selected, { op: "updateObject", objectId: "q", changes: { x: 234, y: 214 } }, { now: phase4Timestamp });

    const result = resolveElectronMarksInSelectionTransform(selected, moved);
    expect(result.refused).not.toBe(true);
    const resolved = markById(result.document, "q");
    expect(resolved.atomAssociation).toBeUndefined();
    expect({ x: resolved.x, y: resolved.y }).toEqual({ x: 234, y: 214 });
    const committed = markById(normalizeCommittedDocument(result.document, { before: selected }), "q");
    expect(committed).toMatchObject({ atomAssociation: "unresolved", anchor: { kind: "point", point: { x: 240, y: 220 } } });
    expect(result.independentlyMovedMarkIds).toEqual(new Set(["q"]));
  });
});
