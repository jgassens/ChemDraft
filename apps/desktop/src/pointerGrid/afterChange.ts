/**
 * The after-change phase: the picture changes while the pointer stays still. For each case and tool and point of
 * interest, three stages:
 *
 * - `edit`: a real pointer move to the point (so the app keeps its hover state), then the edit lands through the
 *   window's commit funnel (`commitUserEditForTests`, the path an edit no gesture driver reaches takes), with no
 *   pointer event; then HOVER is read from the DOM, FRESH and PLAN on the new picture, and a press at the same point
 *   is dispatched on what the new plan puts there.
 * - `undo`: a pointer move to the point on the edited picture, then Undo from the keyboard (Cmd+Z), no pointer event;
 *   the same readings against the restored picture.
 * - `redo`: the edit made and undone again, a pointer move to the point on the original picture, then Redo from the
 *   keyboard (Shift+Cmd+Z); the same readings.
 *
 * `hoverBefore` keeps what was lit before the change, so a highlight that stayed put shows as data.
 */
import { act } from "react";
import { isDeepStrictEqual } from "node:util";
import { applyPatches, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelInkBoxes, planMoleculeAtomLabels } from "@chemdraft/layout-engine";
import { applyNativeAtomLabelClearTarget, commitNativeAtomLabelTarget, moveDocumentObjects, refreshNativeSingleBondGraph, selectDocumentObjects } from "../documentWorkflow";
import { commitUserEditForTests } from "../testing/userEditCommit";
import { canonicalCommandId } from "../renamedCommands";
import { judge, type PointRecord } from "./baseline";
import { drawingByName } from "./drawings";
import { MountedWindow } from "./harness";
import { independentCopy, independentPlanModel } from "./independent";
import { outcomeOf } from "./outcomes";
import { labelRunPart, type Point } from "./planParts";
import { bondHitSegments, incidentParts } from "./points";

export interface AfterChangeCase {
  name: string;
  drawing: string;
  label: string;
  edit(document: ChemDraftDocument): ChemDraftDocument;
  /** The camera's zoom while the case runs: 1 (the default), or 2, 3 or 4 for a drawing of molecules only. The pointer then
   * stays still on the page point of each point of interest, the window reports the client point of it, and the bond
   * catchers are `1 / zoom` as wide in page units (harness.ts). */
  zoom?: number;
  /** Points of interest, from the picture before and after the edit. Both pictures are `View`s: independent copies of the
   * documents with ids of their own, so that nothing the point finders ask layout-engine for is kept under an id the
   * mounted window also uses; the case names parts by the drawing's own ids and the view translates. */
  points(before: View, after: View): AfterChangePoint[];
}

/** A picture a point finder reads: an independent copy of a document (independent.ts) and its ids for the drawing's own. */
export interface View {
  document: ChemDraftDocument;
  /** The copy's id for one of the drawing's own object ids. */
  id(originalId: string): string;
}

/** A new copy of `document` with ids no earlier copy had. */
export function freshView(document: ChemDraftDocument): View {
  const copy = independentCopy(document);
  return { document: copy.document, id: copy.id };
}

export interface AfterChangePoint extends Point {
  name: string;
  /** The kind of ink at the point before and after the edit. Checked before anything is measured, so a case whose edit
   * does not change the picture the way its name says fails. */
  ink: [before: InkKind, after: InkKind];
  /** Blank paper on the edited picture: the selection tools (Select and the Eraser) must light and act on nothing there,
   * in the stages that show the edited picture (the edit and its redo). Checked while recording, so that rewriting the
   * baseline cannot bless a part taken where nothing of it shows. */
  takesNothing?: boolean;
}

type InkKind = "label-run" | "digit" | "sign" | "bond" | "atom" | "blank";

/** One tool per way of finding what was pressed: the kept hover (charge, atom label, electron-pushing arrow), the kept
 * template hover (benzene), the page's own lookup (bond) and the pressed object's (select, eraser). */
export const AFTER_CHANGE_TOOLS = ["tool.select", "tool.bond", "tool.eraser", "tool.benzene", "tool.plus", "tool.atom", "tool.mechanismArrow"] as const;

/** The tools a zoomed case leaves out: what a press with them adds (an electron mark, an electron-pushing arrow) is not
 * modelled at a zoom (planParts.ts models molecules only there), and the harness fails rather than answer without it. */
const ZOOM_LEFT_OUT_TOOLS: readonly string[] = ["tool.plus", "tool.mechanismArrow"];

const r2 = (value: number) => Math.round(value * 100) / 100;
const at = (name: string, point: Point, before: InkKind, after: InkKind, takesNothing = false): AfterChangePoint =>
  ({ name, x: r2(point.x), y: r2(point.y), ink: [before, after], ...(takesNothing ? { takesNothing } : {}) });

/** The tools whose hover and press must take nothing at a point that `takesNothing`: they act on exactly what lights. */
const TAKES_NOTHING_TOOLS: readonly string[] = ["tool.select", "tool.eraser"];
/** The drawing tools, which take no bond on blank paper beside a part of it a label covers: at a point that `takesNothing` a press
 * acts on no part (it may still make something new there, as on any blank paper). Their hover is not checked here: after an
 * edit with the pointer resting, the window asks again only for the selection tools, so these tools still show what was lit
 * before the edit (MainWindow.pointerLifetime.dom.test.tsx checks their hover after a real pointer move). */
const TAKES_NO_PART_TOOLS: readonly string[] = ["tool.bond", "tool.benzene", "tool.plus", "tool.atom", "tool.mechanismArrow"];

const modelOf = (document: ChemDraftDocument) => independentPlanModel(document);

/** A point whose ink the edit changes from one kind to another, found by scanning the drawing: the middle one in reading
 * order. */
function inkChange(name: string, before: View, after: View, from: InkKind, to: InkKind, takesNothing = false): AfterChangePoint {
  const was = modelOf(before.document), now = modelOf(after.document), found: Point[] = [];
  const object = before.document.pages[0]!.objects[0]!;
  for (let y = Math.floor(object.y) - 20; y <= object.y + object.height + 20; y += 0.5) {
    for (let x = Math.floor(object.x) - 20; x <= object.x + object.width + 20; x += 0.5) {
      const point = { x, y };
      if (was.ink(point).split(" ")[0] === from && now.ink(point).split(" ")[0] === to) found.push(point);
    }
  }
  if (!found.length) throw new Error(`pointer-grid after-change: ${name}: no ink goes from ${from} to ${to}`);
  return at(name, found[Math.floor(found.length / 2)]!, from, to, takesNothing);
}

/** The molecule of a plain document (the edits work on the drawing's own) or of a view (by the drawing's own id). */
function molecule(of: ChemDraftDocument | View, objectId: string): MoleculeObject {
  const [document, id] = "document" in of ? [of.document, of.id(objectId)] : [of, objectId];
  const found = document.pages[0]!.objects.find(object => object.id === id);
  if (found?.type !== "molecule") throw new Error(`pointer-grid after-change: no molecule ${objectId}`);
  return found;
}

/** The centre of the first label run of `atomId` whose part kind is `kind` (label-run, digit or sign). */
function runCentre(document: View, objectId: string, atomId: string, kind: "label-run" | "digit" | "sign"): Point {
  const plan = planMoleculeAtomLabels(molecule(document, objectId)).find(candidate => candidate.atom.id === atomId);
  if (!plan) throw new Error(`pointer-grid after-change: ${objectId}:${atomId} has no label`);
  const boxes = atomLabelInkBoxes(plan);
  const index = plan.layout.runs.findIndex((run, position) =>
    labelRunPart(objectId, atomId, position, run.text, run.script === "superscript" && /[+\-−]/.test(run.text)).startsWith(kind));
  if (index < 0) throw new Error(`pointer-grid after-change: ${objectId}:${atomId} has no ${kind} run (${plan.label})`);
  const box = boxes[index]!;
  return { x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 };
}

/** The middle of the longest drawn piece of a bond (its catcher segment). */
function bondVisible(view: View, objectId: string, bondId: string): Point {
  const piece = bondHitSegments(view.document).filter(segment => segment.objectId === view.id(objectId) && segment.bondId === bondId)
    .sort((a, b) => Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y) - Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y))[0];
  if (!piece) throw new Error(`pointer-grid after-change: bond ${objectId}:${bondId} is not drawn`);
  return { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 };
}

function atomCentre(document: View, objectId: string, atomId: string): Point {
  const atom = molecule(document, objectId).atoms.find(candidate => candidate.id === atomId);
  if (!atom) throw new Error(`pointer-grid after-change: no atom ${objectId}:${atomId}`);
  return atom;
}

/** A point `distance` px off the middle of a bond, perpendicular to it (where a second line is drawn). */
function besideBond(document: View, objectId: string, bondId: string, distance: number): Point {
  const object = molecule(document, objectId);
  const bond = object.bonds.find(candidate => candidate.id === bondId)!;
  const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => object.atoms.find(atom => atom.id === id)!);
  const length = Math.hypot(b!.x - a!.x, b!.y - a!.y);
  return { x: (a!.x + b!.x) / 2 - ((b!.y - a!.y) / length) * distance, y: (a!.y + b!.y) / 2 + ((b!.x - a!.x) / length) * distance };
}

/** A point `distance` px off the middle of the longest drawn piece of a bond, perpendicular to it. */
function besideBondPiece(view: View, objectId: string, bondId: string, distance: number): Point {
  const piece = bondHitSegments(view.document).filter(segment => segment.objectId === view.id(objectId) && segment.bondId === bondId)
    .sort((a, b) => Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y) - Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y))[0];
  if (!piece) throw new Error(`pointer-grid after-change: bond ${objectId}:${bondId} is not drawn`);
  const length = Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y);
  return { x: (piece.a.x + piece.b.x) / 2 - ((piece.b.y - piece.a.y) / length) * distance,
    y: (piece.a.y + piece.b.y) / 2 + ((piece.b.x - piece.a.x) / length) * distance };
}

/** The painted piece of a bond that is drawn from `corner` outward (the stub a label leaves), as the two ends on the page and
 * the unit direction away from `corner`. */
function stubFrom(view: View, objectId: string, bondId: string, cornerId: string) {
  const corner = atomCentre(view, objectId, cornerId);
  const pieces = bondHitSegments(view.document).filter(segment => segment.objectId === view.id(objectId) && segment.bondId === bondId);
  if (!pieces.length) throw new Error(`pointer-grid after-change: bond ${objectId}:${bondId} is not drawn`);
  const ends = pieces.flatMap(piece => [piece.a, piece.b]);
  const far = ends.sort((a, b) => Math.hypot(b.x - corner.x, b.y - corner.y) - Math.hypot(a.x - corner.x, a.y - corner.y))[0]!;
  const length = Math.hypot(far.x - corner.x, far.y - corner.y);
  return { corner, length, unit: { x: (far.x - corner.x) / length, y: (far.y - corner.y) / length } };
}

/** The point `fraction` of the way along the painted stub from `cornerId`, and `side` px off its line (perpendicular). */
function alongStub(view: View, objectId: string, bondId: string, cornerId: string, fraction: number, side = 0): Point {
  const { corner, length, unit } = stubFrom(view, objectId, bondId, cornerId);
  return { x: corner.x + unit.x * length * fraction - unit.y * side, y: corner.y + unit.y * length * fraction + unit.x * side };
}

/** The molecule's atom label font size, set to `size`. */
function withLabelFontSize(document: ChemDraftDocument, objectId: string, size: number): ChemDraftDocument {
  const object = molecule(document, objectId);
  return selectDocumentObjects(applyPatches(document, [{ op: "updateObject", objectId,
    changes: { style: { ...object.style, atomLabelFontSizePx: size } } }]), document.pages[0]!.id, []);
}

/** The molecule's atom labels at font size `size` on a background of `color`. */
function withLargeLabelsOnBackground(document: ChemDraftDocument, objectId: string, size: number, color: string): ChemDraftDocument {
  const object = molecule(document, objectId);
  return selectDocumentObjects(applyPatches(document, [{ op: "updateObject", objectId,
    changes: { style: { ...object.style, atomLabelFontSizePx: size, atomLabelBackgroundColor: color } } }]), document.pages[0]!.id, []);
}

function relabel(document: ChemDraftDocument, objectId: string, atomId: string, label: string): ChemDraftDocument {
  const result = commitNativeAtomLabelTarget(document, { kind: "atom", objectId, atomId, distanceToPointer: 0 }, label);
  if (result.refusal || result.document === document) throw new Error(`pointer-grid after-change: relabel to ${label} did nothing (${result.refusal ?? "no change"})`);
  return selectDocumentObjects(result.document, document.pages[0]!.id, []);
}

/** A labelled carbon drawn bare again, as deleting its label leaves it. */
function withoutLabel(document: ChemDraftDocument, objectId: string, atomId: string): ChemDraftDocument {
  const object = molecule(document, objectId);
  const cleared = applyNativeAtomLabelClearTarget(document, { kind: "atom", objectId, atomId, distanceToPointer: 0 });
  if (planMoleculeAtomLabels(molecule(cleared, objectId)).some(plan => plan.atom.id === atomId)) {
    throw new Error(`pointer-grid after-change: ${objectId}:${atomId} still has a label`);
  }
  if (molecule(cleared, objectId).atoms.length !== object.atoms.length) throw new Error("pointer-grid after-change: removing the label removed an atom");
  return selectDocumentObjects(cleared, document.pages[0]!.id, []);
}

function withBondOrder(document: ChemDraftDocument, objectId: string, bondId: string, order: MoleculeBond["order"]): ChemDraftDocument {
  const object = molecule(document, objectId);
  const bonds = object.bonds.map(bond => bond.id === bondId ? { ...bond, order } : bond);
  const refreshed = refreshNativeSingleBondGraph(object, object.atoms, bonds);
  return applyPatches(document, [{ op: "updateObject", objectId, changes: refreshed }]);
}

export const AFTER_CHANGE_CASES: readonly AfterChangeCase[] = [
  {
    name: "relabel NH2 to NH3+",
    drawing: "subscript-labels",
    label: "Edit Label",
    edit: document => relabel(document, "m1", "a4", "NH3+"),
    points: (before, after) => [
      at("old digit", runCentre(before, "m1", "a4", "digit"), "digit", "label-run"),
      at("new digit", runCentre(after, "m1", "a4", "digit"), "blank", "digit"),
      at("new sign", runCentre(after, "m1", "a4", "sign"), "blank", "sign"),
      at("bond b3 visible before", bondVisible(before, "m1", "b3"), "bond", "bond"),
      at("bond b3 visible after", bondVisible(after, "m1", "b3"), "bond", "bond"),
      inkChange("bond piece the label uncovers or draws anew", before, after, "blank", "bond")
    ]
  },
  {
    name: "lengthen label to cover a bond",
    drawing: "exposed-bond",
    label: "Edit Label",
    edit: document => relabel(document, "m1", "a1", "CH3"),
    points: (before, after) => [
      at("bond b1 visible before", bondVisible(before, "m1", "b1"), "bond", "label-run"),
      at("bond b1 visible after", bondVisible(after, "m1", "b1"), "blank", "bond"),
      at("new label run", runCentre(after, "m1", "a1", "label-run"), "bond", "label-run"),
      at("new digit", runCentre(after, "m1", "a1", "digit"), "blank", "digit"),
      // The relabel puts the new label over most of the bond. The middle one of the points that lost the bond's ink is on
      // blank paper beside what shows of it (no ink, no catcher): Select and the Eraser take nothing there, however near the
      // bond's own line it lies. (MainWindow.pointerLifetime.dom.test.tsx asks the same of the window.)
      inkChange("covered bond, now blank", before, after, "bond", "blank", true)
    ]
  },
  {
    // CH3 back to a bare carbon: the bond it covered is drawn to the atom again, and the letters leave blank paper.
    name: "remove label to expose a bond",
    drawing: "subscript-labels",
    label: "Delete Label",
    edit: document => withoutLabel(document, "m1", "a1"),
    points: (before, after) => [
      at("old digit, now blank", runCentre(before, "m1", "a1", "digit"), "digit", "blank"),
      inkChange("old letters, now blank", before, after, "label-run", "blank"),
      inkChange("old letters, now bond", before, after, "label-run", "bond"),
      inkChange("exposed bond, blank before", before, after, "blank", "bond"),
      at("bond b1 visible before", bondVisible(before, "m1", "b1"), "bond", "bond"),
      at("bond b1 visible after", bondVisible(after, "m1", "b1"), "label-run", "bond")
    ]
  },
  {
    // A large label leaves a short bond only a stub between a bare corner and the label's box; the corner's round target
    // covers it. Shrinking the label draws more of the bond and the label's box leaves it.
    name: "shrink a large label on a short bond",
    drawing: "large-label-stub",
    label: "Label Size",
    edit: document => withLabelFontSize(document, "m1", 12),
    points: (before, after) => [
      at("stub middle", bondVisible(before, "m1", "b2"), "bond", "bond"),
      at("stub middle after", bondVisible(after, "m1", "b2"), "bond", "bond"),
      inkChange("old label letters, now bond", before, after, "label-run", "bond"),
      at("blank off the stub", besideBondPiece(before, "m1", "b2", 12), "blank", "blank", true)
    ]
  },
  // The zoomed cases: the same stub of a short bond to a label, with the camera at 300 %. A bare corner's round target is
  // 8 page units at every zoom while a bond's reach is 8 screen pixels, so the stub is the bond's from its middle on and the
  // corner keeps the nearer half; the label's box is the label's atom's; blank paper off the stroke takes nothing.
  {
    name: "relabel a short bond's end to OH at 300%",
    drawing: "short-label-bond",
    label: "Edit Label",
    zoom: 3,
    edit: document => relabel(document, "m1", "a3", "OH"),
    points: (_before, after) => [
      at("stub near the corner", alongStub(after, "m1", "b2", "a2", 0.2), "bond", "bond"),
      at("stub past the middle", alongStub(after, "m1", "b2", "a2", 0.8), "bond", "bond"),
      at("label letters", runCentre(after, "m1", "a3", "label-run"), "bond", "label-run"),
      at("blank off the stub", alongStub(after, "m1", "b2", "a2", 0.8, 9), "blank", "blank", true)
    ]
  },
  {
    // The same bond to an OH at label font size 20 on a background: the painted stub ends a clearance short of the OH's box,
    // inside the corner's round target. That clearance is the bond's, as the stub is: never the corner's again.
    name: "relabel a short bond's end to a large OH on a background at 300%",
    drawing: "short-label-bond",
    label: "Edit Label",
    zoom: 3,
    edit: document => withLargeLabelsOnBackground(relabel(document, "m1", "a3", "OH"), "m1", 20, "#ffff00"),
    points: (_before, after) => [
      at("stub past the middle", alongStub(after, "m1", "b2", "a2", 0.8), "bond", "bond"),
      at("past the stub's end, before the label's box", alongStub(after, "m1", "b2", "a2", 1.1), "bond", "blank")
    ]
  },
  {
    name: "shrink a large label on a short bond at 300%",
    drawing: "large-label-stub",
    label: "Label Size",
    zoom: 3,
    edit: document => withLabelFontSize(document, "m1", 12),
    points: (before, after) => [
      at("stub middle", bondVisible(before, "m1", "b2"), "bond", "bond"),
      at("stub middle after", bondVisible(after, "m1", "b2"), "bond", "bond"),
      inkChange("old label letters, now bond", before, after, "label-run", "bond"),
      at("blank off the stub", besideBondPiece(before, "m1", "b2", 12), "blank", "blank", true)
    ]
  },
  {
    name: "move one molecule",
    drawing: "close-molecules",
    label: "Move",
    edit: document => selectDocumentObjects(moveDocumentObjects(document, ["m2"], 40, 30), document.pages[0]!.id, []),
    points: (before, after) => [
      at("m2 a2 before (ink before)", atomCentre(before, "m2", "a2"), "atom", "blank"),
      at("m2 a2 after", atomCentre(after, "m2", "a2"), "blank", "atom"),
      at("m2 b2 visible before", bondVisible(before, "m2", "b2"), "bond", "blank"),
      at("m2 a3 label before", runCentre(before, "m2", "a3", "label-run"), "label-run", "blank")
    ]
  },
  {
    name: "single to double bond",
    drawing: "benzene-chain",
    label: "Bond Order",
    edit: document => withBondOrder(document, "m1", "b8", "double"),
    points: before => [
      at("bond b8 mid", bondVisible(before, "m1", "b8"), "bond", "bond"),
      at("second line side +4", besideBond(before, "m1", "b8", 4), "blank", "bond"),
      at("other side -4", besideBond(before, "m1", "b8", -4), "blank", "blank"),
      at("catcher edge +9", besideBond(before, "m1", "b8", 9), "blank", "blank")
    ]
  },
  {
    name: "triple to single bond",
    drawing: "stereo-bonds",
    label: "Bond Order",
    edit: document => withBondOrder(document, "m1", "b4", "single"),
    points: before => [
      at("outer line +4 (ink before)", besideBond(before, "m1", "b4", 4), "bond", "blank"),
      at("outer line -4 (ink before)", besideBond(before, "m1", "b4", -4), "bond", "blank"),
      at("bond b4 mid", besideBond(before, "m1", "b4", 0), "bond", "bond")
    ]
  }
];

type Stage = "edit" | "undo" | "redo";

async function commitEdit(edited: ChemDraftDocument, label: string) {
  let committed = false;
  await act(async () => { committed = commitUserEditForTests(edited, label); });
  if (!committed) throw new Error(`pointer-grid after-change: the commit funnel refused "${label}"`);
}

/** Puts the window's pages back to `pages` (undoing a press), with nothing selected and the tool in hand. */
async function restoreTo(window: MountedWindow, pages: ChemDraftDocument["pages"], tool: string): Promise<boolean> {
  await window.key("Escape");
  for (let attempt = 0; attempt < 2 && !isDeepStrictEqual(window.document().pages, pages); attempt++) await window.command("edit.undo");
  const snapshot = window.snapshot();
  if (snapshot.selection.objectIds.length > 0 || snapshot.selectedNativeMoleculePart !== undefined) await window.clearSelection();
  if (window.snapshot().activeToolCommandId !== canonicalCommandId(tool)) await window.useTool(tool);
  return isDeepStrictEqual(window.document().pages, pages);
}

async function historyKey(window: MountedWindow, redo: boolean) {
  await window.key("z", { metaKey: true, shiftKey: redo });
}

export async function recordAfterChange(testCase: AfterChangeCase, tools: readonly string[] = AFTER_CHANGE_TOOLS): Promise<PointRecord[]> {
  const drawing = drawingByName(testCase.drawing);
  const original = drawing.build();
  const edited = testCase.edit(original);
  // The points are found on copies of both pictures with ids of their own (see `View`), never on the mounted document.
  const points = testCase.points(freshView(original), freshView(edited));
  const was = modelOf(original), now = modelOf(edited);
  for (const point of points) {
    const ink = [was.ink(point).split(" ")[0], now.ink(point).split(" ")[0]];
    if (!isDeepStrictEqual(ink, point.ink)) {
      throw new Error(`pointer-grid after-change: ${testCase.name}: ink at ${point.name} goes ${ink.join(" -> ")}, not ${point.ink.join(" -> ")}`);
    }
  }
  const records: PointRecord[] = [];
  const window = new MountedWindow();
  // Setting up is inside the `try`: a window that fails to mount part way is still unmounted.
  try {
    const zoom = testCase.zoom ?? 1;
    // A zoom about the middle of the points of interest keeps them on the canvas.
    const zoomAbout = { x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length };
    await window.mount(original, "tool.select", { zoom, zoomAbout });
    for (const tool of tools.filter(candidate => zoom === 1 || !ZOOM_LEFT_OUT_TOOLS.includes(candidate))) {
      for (const point of points) {
        for (const stage of ["edit", "undo", "redo"] as Stage[]) {
          const remounted = window.remounts;
          await window.useTool(tool);
          if (!isDeepStrictEqual(window.document().pages, original.pages) || window.snapshot().activeToolCommandId !== canonicalCommandId(tool)) {
            await window.remount();
            await window.useTool(tool);
          }
          // Set the stage up so that the change to measure is one step away.
          if (stage === "undo") await commitEdit(testCase.edit(window.document()), testCase.label);
          if (stage === "redo") {
            await commitEdit(testCase.edit(window.document()), testCase.label);
            await window.command("edit.undo");
          }
          await window.hover(point);
          const hoverBefore = window.readHover();
          if (stage === "edit") await commitEdit(testCase.edit(window.document()), testCase.label);
          else await historyKey(window, stage === "redo");
          const changedTo = window.document();
          const expected = stage === "undo" ? original : edited;
          if (!isDeepStrictEqual(changedTo.pages[0]!.objects, expected.pages[0]!.objects)) {
            throw new Error(`pointer-grid after-change: ${testCase.name} ${stage} did not reach the expected picture`);
          }
          const hover = window.readHover();
          const model = window.planModel();
          const plan = model.plan(point);
          const target = window.element(plan.target);
          const fresh = window.fresh(point, target);
          const front = window.front(target);
          const visible = model.ink(point);
          const inside = window.ringsAround(point);
          const pressed = await window.pressNoRestore(point);
          const refusal = window.refusal();
          const record = judge({
            section: "after-change", drawing: testCase.drawing, tool, point: `${testCase.name} | ${stage} | ${point.name}`,
            x: point.x, y: point.y, catcher: plan.part, surface: plan.surface, visible, front, incident: incidentParts(changedTo, visible), inside,
            hoverBefore, hover, fresh, press: pressed, outcome: outcomeOf(pressed, front), disagree: []
          });
          if (point.takesNothing && stage !== "undo" && TAKES_NOTHING_TOOLS.includes(tool) && (record.hover !== "none" || record.outcome !== "none")) {
            throw new Error(`pointer-grid after-change: ${testCase.name} ${stage} ${tool}: blank paper at ${point.name} (${point.x}, ${point.y}) lights ${record.hover} and the press gives ${record.outcome} (${record.press}); it must take nothing`);
          }
          if (point.takesNothing && stage !== "undo" && TAKES_NO_PART_TOOLS.includes(tool) &&
            (record.outcome === "target" || record.outcome === "unresolved")) {
            throw new Error(`pointer-grid after-change: ${testCase.name} ${stage} ${tool}: blank paper at ${point.name} (${point.x}, ${point.y}): the press gives ${record.outcome} (${record.press}); it must act on no part`);
          }
          if (refusal && (record.outcome === "new" || record.outcome === "none")) record.refusal = refusal;
          records.push(record);
          if (!await restoreTo(window, changedTo.pages, tool)) record.restoreFailed = true;
          const pictureUnmodelled = window.takeUnnamedAdded();
          if (pictureUnmodelled) record.pictureUnmodelled = pictureUnmodelled;
          // Back to the original picture for the next stage.
          if (!await restoreTo(window, original.pages, tool)) {
            record.restoreFailed = true;
            await window.remount();
            await window.useTool(tool);
          }
          if (window.remounts > remounted) record.remounts = window.remounts - remounted;
        }
      }
    }
  } finally {
    await window.unmount();
  }
  const counted = records.reduce((sum, record) => sum + (record.remounts ?? 0), 0);
  if (counted !== window.remounts) throw new Error(`pointer-grid after-change: ${window.remounts} remounts, ${counted} recorded`);
  return records;
}
