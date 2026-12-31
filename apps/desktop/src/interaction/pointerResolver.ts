/**
 * The one answer to "what will this tool act on here". Hover lights it, a press acts on it, and after every edit,
 * undo and redo it is asked again at the pointer's resting place, so what is lit and what is acted on cannot differ.
 *
 * It serves the selection tools (Select, Lasso, Direct Edit, Eraser). The other tools still look things up on their own
 * until each family is moved here.
 *
 * It holds no geometry and keeps no state. Molecule parts come from the shared lookups (`hitTest.ts` over
 * layout-engine's atom, bond and label boxes); what text, arrow, shape, mark or catcher is painted on top is the
 * browser's own answer (`surface`, the element the event landed on). The label boxes layout-engine keeps are keyed by
 * the immutable molecule object and filled from its own labels, so a changed drawing is never answered from old ones.
 *
 * The point is in page coordinates: the window converts a client position once (`pagePointFromClientPoint`, the camera's
 * `clientToPage`) and hands the result here.
 */
import type { ChemDraftDocument, DocumentObject, MoleculeObject } from "@chemdraft/chem-core";
import { STORED_MODEL_HIT_SCREEN_PX, moleculeDrawingHidden, storedModelAtPoint } from "@chemdraft/document-workflow-core";
import {
  atomLabelAtPoint, distanceToSegment, inverseTransformPointForObject, nativeAtomLabelPressBoxes, nativeDrawnBondLines,
  nativePointOnDrawnBondInk, nativePointOnDrawnBondLine
} from "@chemdraft/layout-engine";
import {
  nativeAtomHitRadiusPx, nativeBondKeepsBareMiddleAt, nativeBondLineCoveredNearest, nativeLabelPressTarget, nativeMoleculeAsPainted
} from "../documentWorkflow";
import { findDocumentObject, isNativeMoleculeGraph } from "../documentWindow/documentLookup";
import { nativeMoleculeRingSelectionFromPointerTarget } from "../documentWindow/selection/nativeSelectionParts";
import type { NativeMoleculeRingSelectionPart } from "../documentWindow/types/selectionTypes";
import { canonicalCommandId } from "../renamedCommands";
import { bondHitRadiusForScale, hitToleranceForScale, nativeMoleculeCanvasHoverTarget, type InteractionTarget, type Point } from "./hitTest";

export type PointerToolFamily = "select" | "lasso" | "directEdit" | "eraser";

/**
 * What can be under the pointer:
 * - `foreground`: a text, arrow, shape or painted electron mark on top, which owns the pointer.
 * - `atom`: an atom's round target.
 * - `label`: a drawn letter, digit or sign of an atom's label (or the space within the label, where no bond is under
 *   the pointer). Not offered where the bond keeps the point: the middle of a short bond between two labelled atoms
 *   (`nativeBondKeepsBareMiddleAt`: under a box, or on bare paper where the nearest part of the line is not covered),
 *   or the blank of a charge sign's box beside a bond. It is offered inside a label's box within the round target of a
 *   bare corner on the box's bond, which a short bond's painted stub would otherwise leave to the corner.
 * - `sign`: a charge sign or a moved hydrogen beyond its atom's circle, where the label rule does not answer (a rotated
 *   molecule).
 * - `bond`: a bond within the hit radius (on bare paper, where its own line is drawn, or at its kept middle). The painted stub of
 *   a short bond to a large label, which a bare corner's round target covers, is the bond's from the stub's middle up to the
 *   label's box (`stubBesideBareAtom`). A hydrogen bond also has the points of its own drawn line that lie inside an
 *   atom's circle: its line starts at the labels, so the circles would take much of what shows of it.
 * - `ring`: a ring's interior, offered only while the ring inspector is open.
 * - `mark-grab`: the empty part of an electron mark's grab area. Any part nearer than the mark's centre wins over it.
 * - `model`: a stored 3D model.
 */
export type PointerTier = "foreground" | "atom" | "label" | "sign" | "bond" | "ring" | "mark-grab" | "model";

const PART_TOOL: readonly PointerTier[] = ["foreground", "atom", "label", "sign", "bond"];

/** THE table of tool priorities: the first tier of the tool's row that has something at the point is the target; with
 * none, the point is blank. */
export const POINTER_PRIORITIES: Readonly<Record<PointerToolFamily, readonly PointerTier[]>> = {
  select: [...PART_TOOL, "ring", "mark-grab", "model"],
  lasso: [...PART_TOOL, "ring", "mark-grab", "model"],
  directEdit: [...PART_TOOL, "ring", "mark-grab", "model"],
  // The eraser erases atoms, bonds and objects; a ring's interior is nothing to it.
  eraser: [...PART_TOOL, "mark-grab", "model"]
};

const FAMILY_BY_COMMAND_ID: Readonly<Record<string, PointerToolFamily>> = {
  "tool.select": "select",
  "tool.lasso": "lasso",
  "tool.art.directEdit": "directEdit",
  "tool.eraser": "eraser"
};

/** The resolver's family for a tool, or undefined for a tool that still looks things up on its own. */
export function pointerToolFamily(commandId: string): PointerToolFamily | undefined {
  const id = canonicalCommandId(commandId);
  return Object.hasOwn(FAMILY_BY_COMMAND_ID, id) ? FAMILY_BY_COMMAND_ID[id] : undefined;
}

export type PointerTarget =
  | { kind: "part"; tier: "atom" | "label" | "sign" | "bond"; part: InteractionTarget }
  | { kind: "ring"; tier: "ring"; ring: NativeMoleculeRingSelectionPart }
  | { kind: "object"; tier: "foreground" | "mark-grab" | "model"; objectId: string }
  | { kind: "blank" };

export interface PointerResolverInput {
  /** The drawing on screen. */
  document: ChemDraftDocument;
  /** The pointer, in page coordinates. */
  point: Point;
  /** The zoom, which sizes the hit tolerances. */
  scale: number;
  tool: PointerToolFamily;
  /** The element the browser says is painted on top at the point, if it says. */
  surface?: EventTarget | null;
  /** The object a press was handed to, where the surface does not name one (a press the page passed on). */
  objectId?: string;
  /** True while the ring inspector is open: ring interiors are then targets. */
  includeRings?: boolean;
}

/** The part a resolution names, or undefined. */
export function pointerPart(target: PointerTarget): InteractionTarget | undefined {
  return target.kind === "part" ? target.part : undefined;
}

/**
 * Whether a resolved target is a part that can be under a pointer the browser calls blank paper: a label's letters take
 * no pointer events, and a label cuts the catchers of its bonds short. Atoms, charge signs, moved hydrogens and the
 * rest of a bond have catchers over them, so a press that reaches the bare page is not on them.
 */
export function pageCanReachPart(
  document: ChemDraftDocument, target: PointerTarget
): target is Extract<PointerTarget, { kind: "part" }> {
  if (target.kind !== "part") return false;
  if (target.tier === "label") return true;
  const part = target.part;
  if (target.tier !== "bond" || part.kind !== "bond") return false;
  const molecule = findDocumentObject(document, part.objectId);
  if (molecule?.type !== "molecule") return false;
  const bond = molecule.bonds.find((candidate) => candidate.id === part.bondId);
  return bond !== undefined && nativeAtomLabelPressBoxes(nativeMoleculeAsPainted(molecule)).labels
    .some(({ atomId }) => atomId === bond.fromAtomId || atomId === bond.toAtomId);
}

export function resolvePointer(input: PointerResolverInput): PointerTarget {
  const candidates = pointerCandidates(input);
  for (const tier of POINTER_PRIORITIES[input.tool]) {
    const candidate = candidates[tier];
    if (candidate) return candidate;
  }
  return { kind: "blank" };
}

/** What is at the point, by tier, before the tool's priorities are applied. */
function pointerCandidates(
  { document, point, scale, surface, objectId, includeRings = false }: PointerResolverInput
): Partial<Record<PointerTier, PointerTarget>> {
  const page = document.pages[0];
  const element = typeof Element !== "undefined" && surface instanceof Element ? surface : undefined;
  const ownerElement = element?.closest("[data-page-svg-object-visual], [data-object-id]");
  const ownerId = ownerElement?.getAttribute("data-page-svg-object-visual") ??
    ownerElement?.getAttribute("data-object-id") ?? objectId;
  const owner: DocumentObject | undefined = ownerId ? findDocumentObject(document, ownerId) : undefined;
  const grabArea = owner?.type === "electron-mark" &&
    element?.closest("[data-electron-mark-hit-target]")?.getAttribute("data-electron-mark-hit-target") === owner.id;

  if (owner && !grabArea && (owner.type !== "molecule" || !isNativeMoleculeGraph(owner))) {
    return { foreground: { kind: "object", tier: "foreground", objectId: owner.id } };
  }

  const modelSlack = STORED_MODEL_HIT_SCREEN_PX / scale;
  // Atom, charge sign, moved hydrogen or bond, the nearest across molecules; then the letters of a label.
  const geometric = nativeMoleculeCanvasHoverTarget(document, point, element, hitToleranceForScale(scale));
  const onDash = hydrogenBondLineOverAtom(document, point, scale, geometric);
  // A bare corner's round target covers the painted stub of a short bond to a large label: that stub is the bond's, and
  // the label's own box the label's atom's (`stubBesideBareAtom`).
  const stub = onDash ? undefined : stubBesideBareAtom(document, point, scale, geometric);
  const byLabel = onDash ? undefined : stub?.label ?? nativeLabelPressTarget(page, point, geometric, modelSlack,
    nativeBondKeepsBareMiddleAt);
  // The bond-middle rule (accepted exception, 2026-12-30): on blank paper a bond claims a point only within its normal hit
  // distance and only where the nearest part of its line is not under a label box. The exception is a 3 px zone at the
  // bond's middle, which stays the bond's even under a label box: otherwise a bond between two close labels (NH3-BH3)
  // could not be clicked at all. The label keeps everything outside that zone.
  // A bond only near the point is no catcher's: on blank paper (the browser delivers the event to no catcher of a
  // molecule) a bond has the point only where its own drawn line does. Beside a label the catcher is as short as the line
  // that shows, so a bond within the hit radius of the line but off it must not light or take the press. The middle of a
  // bond between two labelled atoms is the bond's even where no ink is, but only as far as the line there is bare:
  // not where a label's box covers it (`nativeBondKeepsBareMiddleAt`), which no selection tool takes.
  const hit = onDash ?? stub?.bond ?? (stub?.label ? undefined : withBlankPaperBondRule(document, point, element, geometric));

  // On a mark's grab area a part counts only when it is nearer than the mark; a label's letters always do.
  const markDistance = grabArea && owner
    ? Math.hypot(point.x - (owner.x + owner.width / 2), point.y - (owner.y + owner.height / 2))
    : Number.POSITIVE_INFINITY;
  const candidates: Partial<Record<PointerTier, PointerTarget>> = {};
  const offer = (tier: "atom" | "label" | "sign" | "bond", part: InteractionTarget) => {
    candidates[tier] = { kind: "part", tier, part };
  };
  if (byLabel?.kind === "atom") offer("label", byLabel);
  if (hit && hit.distanceToPointer < markDistance) {
    offer(hit.kind === "bond" ? "bond" : hit.distanceToPointer <= nativeAtomHitRadiusPx ? "atom" : "sign", hit);
  }
  if (grabArea && owner) candidates["mark-grab"] = { kind: "object", tier: "mark-grab", objectId: owner.id };

  // A model covers the drawings below it: their ring interiors too (their parts are already left out above).
  const model = storedModelAtPoint(page.objects, point, modelSlack);
  const ringCovered = model !== undefined && model.objectId !== owner?.id &&
    page.objects.findIndex((object) => object.id === owner?.id) <= model.layerIndex;
  if (includeRings && !ringCovered && owner?.type === "molecule" && !moleculeDrawingHidden(owner)) {
    const ring = nativeMoleculeRingSelectionFromPointerTarget(owner, element ?? null, point);
    if (ring) candidates.ring = { kind: "ring", tier: "ring", ring };
  }
  if (model) candidates.model = { kind: "object", tier: "model", objectId: model.objectId };
  return candidates;
}

/**
 * The bond rule of blank paper, which the selection tools apply above and the drawing tools (bond, chain, ring, charge
 * and mark, atom, electron-pushing arrow) apply to what their own lookups find: `target`, except a bond the browser
 * delivers the event at `point` to no catcher of (`surface` is the bare page) whose own drawn line does not hold the
 * point and whose kept middle (`nativeBondKeepsBareMiddleAt`) is not there. Such a bond is under a label's box, or near
 * the point only, and the point takes nothing of it. Every other target is returned as it is.
 *
 * `drawing`: the drawing tools' form of the rule, which drops such a bond only on blank paper (in no label's box: a label's
 * own space is read by their label rule, `nativeLabelPressTarget`) where the part of its line nearest the point is under a
 * label's box (`nativeBondLineCoveredNearest`): blank paper beside a part of the bond a label covers. Where that part is
 * bare (the clearance a line leaves short of a label, the unpainted middle of a short bond to a label), the bond stays the
 * drawing tools', so that a click can still change it.
 */
export function withBlankPaperBondRule<T extends InteractionTarget>(
  document: ChemDraftDocument, point: Point, surface: EventTarget | null | undefined, target: T | undefined,
  { drawing = false }: { drawing?: boolean } = {}
): T | undefined {
  if (target?.kind !== "bond") return target;
  const element = typeof Element !== "undefined" && surface instanceof Element ? surface : undefined;
  const page = document.pages[0];
  return deliveredToBarePage(element) && !onDrawnLine(document, point, target) &&
    !nativeBondKeepsBareMiddleAt(page, target, point) &&
    (!drawing || nativeBondLineCoveredNearest(page, target, point) && !inAnyLabelBox(document, point))
    ? undefined : target;
}

/**
 * The painted stub of a short bond to a large label (`stubBesideBareAtom`), for the tools that draw: the bare corner whose round
 * target covers the stub is not what they take there. `target` as the tool's own lookup found it, except that where it is a
 * bare corner and the point is on that stub (or in the clearance before the label's box), the bond the stub belongs to. Every
 * other target is returned as it is. The label's box keeps the drawing tools' own rule, an atom's circle before the letters
 * over it (`nativeLabelPressTarget`), which the selection tools do not share.
 */
export function withStubBesideBareAtom<T extends InteractionTarget>(
  document: ChemDraftDocument, point: Point, scale: number, target: T | undefined
): InteractionTarget | undefined {
  return stubBesideBareAtom(document, point, scale, target)?.bond ?? target;
}

/** Whether `point` is in the box of a drawn label of any molecule shown on the page. */
function inAnyLabelBox(document: ChemDraftDocument, point: Point): boolean {
  return document.pages[0].objects.some((object) => object.type === "molecule" && !moleculeDrawingHidden(object) &&
    atomLabelAtPoint(nativeAtomLabelPressBoxes(nativeMoleculeAsPainted(object)), inverseTransformPointForObject(object, point)) !== undefined);
}

/** Whether the element the browser names is no catcher of a molecule's: the page itself, where a label's letters (which
 * take no pointer events) and the blank beside a cut-short bond catcher lie. Not so with no element named. */
function deliveredToBarePage(element: Element | undefined): boolean {
  return element !== undefined && element.closest("[data-hit-target], [data-electron-mark-hit-target]") === null;
}

/** False for a bond `target` names whose own drawn line does not hold `point`; true for every other target. */
function onDrawnLine(document: ChemDraftDocument, point: Point, target: InteractionTarget | undefined): boolean {
  if (target?.kind !== "bond") return true;
  const molecule = findDocumentObject(document, target.objectId);
  return molecule?.type !== "molecule" ||
    nativePointOnDrawnBondInk(nativeMoleculeAsPainted(molecule), target.bondId, inverseTransformPointForObject(molecule, point));
}

/**
 * What a short bond to a labelled atom has beside a bare atom (a corner with no label) of its own, where the corner's round
 * target would take all of it: only a stub of the bond is painted between the corner and the label's box, and the corner's
 * circle reaches over most or all of it. The painted stub is clickable as its bond (the label's box is its labelled
 * atom's, the corner's own part of the circle is the corner's, as before):
 * - `bond`: a point of the corner's circle on the bond's side, at or beyond the middle of the painted stub (the corner keeps
 *   the nearer half, or its whole circle where the stub is longer than the circle is wide), up to the end of the stub and
 *   within the bond's hit radius of the line it draws; and past the stub's end, in the clearance the line leaves short of the
 *   label's box, within that radius of the bond's own line where the nearest part of it is under no label's box (so the
 *   pointer never goes back to the corner on its way out along the bond).
 * - `label`: a point of the corner's circle inside the box of the label at the bond's other end, on the bond's side.
 * Undefined everywhere else: off the corner's circle, on another side, for a labelled corner, and for a hydrogen bond.
 * The painted stub is read from the lines the bond draws (`nativeDrawnBondLines`), the boxes from the label press boxes.
 * A molecule with a stored `rotation` is measured in its own frame, to which the pointer is carried back
 * (`inverseTransformPointForObject`): the turn moves everything rigidly, so every distance is the one on the page.
 */
function stubBesideBareAtom(
  document: ChemDraftDocument, point: Point, scale: number, target: InteractionTarget | undefined
): { bond?: InteractionTarget; label?: InteractionTarget } | undefined {
  if (target?.kind !== "atom" || target.distanceToPointer > nativeAtomHitRadiusPx) return undefined;
  const molecule = findDocumentObject(document, target.objectId);
  if (molecule?.type !== "molecule" || moleculeDrawingHidden(molecule)) return undefined;
  // The molecule's own coordinates are what the atoms, boxes and drawn lines are in.
  const local = inverseTransformPointForObject(molecule, point);
  const corner = molecule.atoms.find((atom) => atom.id === target.atomId);
  const painted = nativeMoleculeAsPainted(molecule);
  const boxes = nativeAtomLabelPressBoxes(painted);
  if (!corner || boxes.labels.some(({ atomId }) => atomId === corner.id)) return undefined;
  const reach = bondHitRadiusForScale(scale);
  const inBox = atomLabelAtPoint(boxes, local);
  let best: { bondId: string; distance: number } | undefined;
  for (const bond of molecule.bonds) {
    const otherId = bond.fromAtomId === corner.id ? bond.toAtomId : bond.toAtomId === corner.id ? bond.fromAtomId : undefined;
    const other = otherId === undefined ? undefined : molecule.atoms.find((atom) => atom.id === otherId);
    if (!other || bond.order === "hydrogen" || !boxes.labels.some(({ atomId }) => atomId === other.id)) continue;
    const [dx, dy] = [other.x - corner.x, other.y - corner.y], length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const along = ((local.x - corner.x) * dx + (local.y - corner.y) * dy) / length;
    if (along <= 0) continue;
    if (inBox?.atomId === other.id) {
      return { label: { kind: "atom", objectId: molecule.id, atomId: other.id, distanceToPointer: Math.hypot(local.x - other.x, local.y - other.y) } };
    }
    if (inBox) continue;
    const lines = nativeDrawnBondLines(painted, bond.id);
    // Where the painted stub ends along the bond, from the corner; the corner keeps the first half of it.
    const end = Math.max(0, ...lines.flatMap(({ from, to }) => [from, to].map((p) => ((p.x - corner.x) * dx + (p.y - corner.y) * dy) / length)));
    if (end === 0 || along < end / 2 || along > length) continue;
    // Past the painted end, the line stops a clearance short of the label's box: that gap is the bond's too, up to the box,
    // measured to the bond's own line where the nearest part of it is not under a label's box.
    const nearest = { x: corner.x + dx * along / length, y: corner.y + dy * along / length };
    if (along > end && atomLabelAtPoint(boxes, nearest)) continue;
    const distance = along > end ? Math.hypot(local.x - nearest.x, local.y - nearest.y)
      : Math.min(...lines.map(({ from, to }) => distanceToSegment(local, from, to)));
    if (distance <= reach && (!best || distance < best.distance)) best = { bondId: bond.id, distance };
  }
  if (!best) return undefined;
  // The bond's own hit, found with the atoms' circles set aside; anything but that bond leaves the point to the corner.
  const under = nativeMoleculeCanvasHoverTarget(document, point, undefined, { ...hitToleranceForScale(scale), atomHitRadius: 0 });
  return under?.kind === "bond" && under.objectId === molecule.id && under.bondId === best.bondId ? { bond: under } : undefined;
}

// The label and bond-line checks below measure the molecule as painted (`nativeMoleculeAsPainted`: a handwriting label font that has
// not loaded is drawn in its sans fallback), as the label press lookup does.
const hydrogenBondMolecules = new WeakMap<MoleculeObject, boolean>();

/** Whether the molecule draws a hydrogen bond (kept per molecule object, which is immutable). */
function hasHydrogenBond(molecule: MoleculeObject): boolean {
  let has = hydrogenBondMolecules.get(molecule);
  if (has === undefined) {
    has = molecule.bonds.some((bond) => bond.order === "hydrogen");
    hydrogenBondMolecules.set(molecule, has);
  }
  return has;
}

/**
 * The hydrogen bond whose drawn line holds `point` where an atom's circle would take it. A letter drawn there keeps the
 * point for its atom. Undefined everywhere else.
 */
function hydrogenBondLineOverAtom(
  document: ChemDraftDocument, point: Point, scale: number, target: InteractionTarget | undefined
): InteractionTarget | undefined {
  if (target?.kind !== "atom" || target.distanceToPointer > nativeAtomHitRadiusPx) return undefined;
  // Almost no drawing has one: the second lookup, over the whole page, is for the atom's own molecule if it draws one.
  const owner = findDocumentObject(document, target.objectId);
  if (owner?.type !== "molecule" || !hasHydrogenBond(owner)) return undefined;
  // The same lookup with the atom circles set aside names the bond under them.
  const under = nativeMoleculeCanvasHoverTarget(document, point, undefined, { ...hitToleranceForScale(scale), atomHitRadius: 0 });
  if (under?.kind !== "bond" || under.objectId !== target.objectId) return undefined;
  const objects = document.pages[0]!.objects;
  const molecule = objects.find((object) => object.id === under.objectId);
  // A stored `rotation`, which only very old files have, is left to the atom, as labels leave it.
  if (molecule?.type !== "molecule" || molecule.rotation !== 0 ||
    molecule.bonds.find((bond) => bond.id === under.bondId)?.order !== "hydrogen" ||
    !nativePointOnDrawnBondLine(nativeMoleculeAsPainted(molecule), under.bondId, point)) return undefined;
  const onLetter = objects.some((object) => object.type === "molecule" && object.rotation === 0 &&
    !moleculeDrawingHidden(object) && atomLabelAtPoint(nativeAtomLabelPressBoxes(nativeMoleculeAsPainted(object)), point)?.drawn);
  return onLetter ? undefined : under;
}
