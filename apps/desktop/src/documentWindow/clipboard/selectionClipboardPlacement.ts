import type { ChemDraftDocument, DocumentObject, DocumentPage } from "@chemdraft/chem-core";
import type { ClipboardWriteTextItem } from "../../clipboard";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, type ChemDraftSelectionClipboardPayload, documentObjectInteractionBounds, type SelectionBounds,
  selectionBounds, selectionClipboardPlainText, serializeSelectionClipboardPayload
} from "../../documentWorkflow";
import { clamp } from "../canvasPrimitives";
import type { ClientPoint } from "../types/canvasTypes";

type SelectionClipboardSourceAction = "copy" | "cut" | "external";

export interface SelectionClipboardPasteState {
  key: string;
  pasteCount: number;
  sourceAction: SelectionClipboardSourceAction;
  /** Page point the last paste was aimed at, when it was aimed at the pointer. */
  anchor?: ClientPoint;
  /** First clamped centre in this run, shared by native and imported clipboard content. */
  origin?: ClientPoint;
  /** Any intervening document edit, selection change or history navigation ends the run. */
  document?: ChemDraftDocument;
}

type PasteRect = Pick<SelectionBounds, "x" | "y" | "width" | "height">;

const SELECTION_CLIPBOARD_PASTE_OFFSET_PX = 24;
/** The usual steps, listed after the usual spot and before the spots beside it. */
const PASTE_EXTRA_STEPS = 12;
/** The spots beside the usual one: right, down, left, up, then the corners. */
const PASTE_SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const;
/** A pasted atom this close to an atom already there lies on it. */
const PASTE_ATOM_CLEARANCE_PX = 6;
/** A pasted frame this close to one of the same size hides it, up to this part of its own width and height. */
const PASTE_FRAME_CLEARANCE_PX = 6;
const PASTE_FRAME_CLEARANCE_RATIO = 1 / 4;
/** A pasted molecule hides an object down to this ratio of their areas (half as wide and half as high). */
const PASTE_SIMILAR_AREA_RATIO = 4;

export function shouldLetSystemClipboardHandleCommand(commandId: string): boolean {
  return (
    commandId === "clipboard.copy" ||
    commandId === "clipboard.cut" ||
    commandId === "clipboard.paste"
  );
}

export function selectionClipboardTextItems(
  payload: ChemDraftSelectionClipboardPayload
): ClipboardWriteTextItem[] {
  const text = serializeSelectionClipboardPayload(payload);
  const items: ClipboardWriteTextItem[] = [
    { type: CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, text }
  ];
  // Publish a human-readable public flavor only when the selection has real text; never leak the
  // selection JSON as text/plain to external apps.
  const plainText = selectionClipboardPlainText(payload);
  if (plainText.length > 0) {
    items.push({ type: "text/plain", text: plainText });
  }
  return items;
}

export function selectionClipboardPayloadKey(payload: ChemDraftSelectionClipboardPayload): string {
  return serializeSelectionClipboardPayload(payload);
}

export function initialSelectionClipboardPasteState(
  payload: ChemDraftSelectionClipboardPayload,
  sourceAction: SelectionClipboardSourceAction
): SelectionClipboardPasteState {
  return {
    key: selectionClipboardPayloadKey(payload),
    pasteCount: 0,
    sourceAction
  };
}

/**
 * One placement sequence for every clipboard format, independent of clipboard identity.
 * The first native copy retains its source-position offset; imports start at their prepared
 * viewport position. Subsequent pastes step from the first clamped centre until placement resets.
 * Keep that origin fixed so a run at a page edge does not bounce between two positions.
 * A spot gives way to what is already there (`clearSelectionClipboardPastePoint`). `inserted` is everything the paste
 * adds, where `payload` alone is its last selected part, and `view` the visible part of the page.
 */
export function nextSelectionClipboardPastePlacement(
  payload: ChemDraftSelectionClipboardPayload,
  previousState: SelectionClipboardPasteState | undefined,
  page: DocumentPage,
  anchor?: ClientPoint,
  initialOffset = 1,
  { inserted = payload.objects, view }: { inserted?: readonly DocumentObject[]; view?: PasteRect } = {}
): { point: ClientPoint; state: SelectionClipboardPasteState } {
  const key = selectionClipboardPayloadKey(payload);
  const sourceAction = previousState?.key === key ? previousState.sourceAction : "external";
  const previousAnchor = previousState?.anchor;
  const pointerStayedPut = anchor && previousAnchor
    ? Math.abs(previousAnchor.x - anchor.x) < 1 && Math.abs(previousAnchor.y - anchor.y) < 1
    : anchor === undefined && previousAnchor === undefined;
  const continues = previousState?.origin !== undefined && previousState.pasteCount > 0 && pointerStayedPut;
  const centre = continues ? previousState.origin! : anchor ?? {
    x: payload.bounds.centerX, y: payload.bounds.centerY
  };
  const bounds: SelectionBounds = {
    ...payload.bounds,
    x: centre.x - payload.bounds.width / 2,
    y: centre.y - payload.bounds.height / 2,
    centerX: centre.x,
    centerY: centre.y
  };
  // A pointer at the copied selection's centre must not hide its first duplicate.
  // Match both IDs and snapshots: a cut, moved source or external import keeps its
  // invocation-point placement. A pointer elsewhere is also an explicit new placement.
  const copiesInPlace = initialOffset > 0 && payload.objects.length > 0 &&
    Math.abs(centre.x - payload.bounds.centerX) < 1 && Math.abs(centre.y - payload.bounds.centerY) < 1 &&
    payload.objects.every(object => {
      const source = page.objects.find(candidate => candidate.id === object.id);
      return source !== undefined && JSON.stringify(source) === JSON.stringify(object);
    });
  const offsetIndex = continues ? previousState.pasteCount
    : sourceAction === "cut" ? 0 : copiesInPlace ? initialOffset : anchor ? 0 : initialOffset;
  const usual = clampSelectionClipboardPastePoint(selectionClipboardPastePoint(bounds, page, offsetIndex), bounds, page);
  // Only the middle of the view must be clear. The pointer, the place of a cut and a step stay unless something hides.
  const keepsUsual = offsetIndex > 0 || anchor !== undefined || sourceAction === "cut";
  const point = clearSelectionClipboardPastePoint({ objects: inserted, bounds: payload.bounds }, page, usual,
    { view, keepsUsual, runBounds: bounds, offsetIndex });
  return {
    point,
    state: { key, sourceAction, pasteCount: continues ? previousState.pasteCount + 1 : 1, anchor,
      origin: continues ? previousState.origin : point }
  };
}

/**
 * Where a paste goes: `usual` when it is clear there (with `keepsUsual`, when it is not `exact` there). Without
 * `keepsUsual`, a free spot in view beside it comes next. Else the best of the fixed list: a clear one in view, one in
 * view that is not `exact`, a clear one out of view, any that is not `exact`; the first tried of equals. With nothing
 * left it is `usual`, so a paste always lands. `runBounds` is the pasted frame at the start of the run and
 * `offsetIndex` its step.
 */
export function clearSelectionClipboardPastePoint(
  pasted: PastedObjects,
  page: DocumentPage,
  usual: ClientPoint,
  { view, keepsUsual = false, runBounds = { ...pasted.bounds, centerX: usual.x, centerY: usual.y }, offsetIndex = 0 }: {
    view?: PasteRect; keepsUsual?: boolean; runBounds?: SelectionBounds; offsetIndex?: number;
  } = {}
): ClientPoint {
  if (page.objects.length === 0) return usual;
  const crowdingAt = pasteCrowding(pasted, page);
  const drawing = pastedDrawingFrame(pasted);
  const visible = view ? frameOverlap(view, pageFrame(page)) : pageFrame(page);
  const inView = (point: ClientPoint) =>
    2 * frameArea(frameOverlap(frameAt(drawing, pasted, point), visible)) >= frameArea(drawing);
  const usualCrowding = crowdingAt(usual);
  if (usualCrowding !== "exact" && (keepsUsual || usualCrowding !== "crowded")) return usual;
  const spots = selectionClipboardPasteSpots(runBounds, page, usual, offsetIndex);
  if (!keepsUsual) {
    const beside = spots.slice(1 + PASTE_EXTRA_STEPS).find(spot => inView(spot) && crowdingAt(spot) === "free");
    if (beside) return beside;
  }
  let best = usual;
  let bestRank = Infinity;
  for (const spot of spots) {
    const crowding = crowdingAt(spot);
    if (crowding === "exact") continue;
    const rank = (inView(spot) ? 0 : 2) + (crowding === "crowded" ? 1 : 0);
    if (rank === 0) return spot;
    if (rank < bestRank) [best, bestRank] = [spot, rank];
  }
  return best;
}

/**
 * Where a copied spectrum goes. A spot is free when one rectangle, the frame of the whole copy (its bounds and its
 * drawing frame together), overlaps no frame on the page: those of its objects (a picture only as far as it is on the
 * page) and of its groups. The usual spot (`usual`) when it is free. Else the nearest free spot in view straight above
 * or below: the frames in the copy's column give the stretches of the page they take up, and the gaps between those
 * stretches are the only places to look; in a gap that is tall enough the copy goes as near the usual spot as it can,
 * 24 px from what bounds the gap where that fits, else as far from both sides as fits. Then a free spot in view from the
 * fixed list (`selectionClipboardPasteSpots`); then the same two out of view but on the page. With none free it is the
 * result of `clearSelectionClipboardPastePoint`. A spectrum narrowed to the margins (`margins`) keeps to them: straight
 * above, below or in place it keeps its x, and no spot beside or past it leaves them.
 */
export function freeSpectrumPastePoint(
  pasted: PastedObjects,
  page: DocumentPage,
  usual: ClientPoint,
  { view, margins }: { view?: PasteRect; margins?: { left: number; right: number } } = {}
): ClientPoint {
  if (page.objects.length === 0) return usual;
  const { width, height } = pasted.bounds;
  const minX = margins ? margins.left + width / 2 : -Infinity;
  const maxX = margins ? page.width - margins.right - width / 2 : Infinity;
  const betweenMargins = (point: ClientPoint) => point.x >= minX - 1e-6 && point.x <= maxX + 1e-6;

  // The frame of the whole copy, which may reach a little past its drawing, relative to the spot of its centre.
  const drawing = pastedDrawingFrame(pasted);
  const own = frameAt(drawing, pasted, { x: 0, y: 0 });
  const left = Math.min(-width / 2, own.x);
  const top = Math.min(-height / 2, own.y);
  const copy: PasteRect = { x: left, y: top, width: Math.max(width / 2, own.x + own.width) - left,
    height: Math.max(height / 2, own.y + own.height) - top };
  const copyAt = (point: ClientPoint): PasteRect => ({ x: point.x + copy.x, y: point.y + copy.y, width: copy.width, height: copy.height });
  // The page's rectangles, read once.
  const rectangles: PasteRect[] = [...existingPasteFrames(page),
    ...page.objects.filter(object => object.type === "group")
      .map(group => pasteFrame(documentObjectInteractionBounds(group, page.objects)))];
  const free = (point: ClientPoint) => {
    const frame = copyAt(point);
    return !rectangles.some(other => overlapsBoth(frame, other));
  };
  if (free(usual)) return usual;

  const visible = view ? frameOverlap(view, pageFrame(page)) : pageFrame(page);
  const inView = (point: ClientPoint) =>
    2 * frameArea(frameOverlap(frameAt(drawing, pasted, point), visible)) >= frameArea(drawing);

  // Straight above or below: the stretches of the copy's column that are taken, sorted and merged, and the gaps between.
  const column = copyAt(usual);
  const taken = rectangles
    .filter(other => axisOverlap(column.x, column.width, other.x, other.width) > 1e-6)
    .map(other => ({ start: Math.max(0, other.y), end: Math.min(page.height, other.y + other.height) }))
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start);
  const gaps: { start: number; end: number; startBounded: boolean; endBounded: boolean }[] = [];
  let cursor = 0;
  let cursorBounded = false;
  for (const { start, end } of taken) {
    if (start > cursor) gaps.push({ start: cursor, end: start, startBounded: cursorBounded, endBounded: true });
    if (end > cursor) { cursor = end; cursorBounded = true; }
  }
  if (page.height > cursor) gaps.push({ start: cursor, end: page.height, startBounded: cursorBounded, endBounded: false });
  const usualTop = column.y;
  const vertical: ClientPoint[] = [];
  for (const gap of gaps) {
    const slack = gap.end - gap.start - column.height;
    if (slack < -1e-9) continue;
    const before = gap.startBounded ? SELECTION_CLIPBOARD_PASTE_OFFSET_PX : 0;
    const after = gap.endBounded ? SELECTION_CLIPBOARD_PASTE_OFFSET_PX : 0;
    // 24 px from what bounds the gap where that fits, else the same distance from both sides.
    const placedTop = slack >= before + after
      ? clamp(usualTop, gap.start + before, gap.end - column.height - after)
      : gap.start + Math.max(slack, 0) / 2;
    vertical.push({ x: usual.x, y: placedTop - copy.y });
  }
  vertical.sort((a, b) => Math.abs(a.y - usual.y) - Math.abs(b.y - usual.y));
  const listed = selectionClipboardPasteSpots({ ...pasted.bounds, centerX: usual.x, centerY: usual.y }, page, usual)
    .slice(1).filter(betweenMargins);

  // In view first, then on the page; straight above or below before the fixed list.
  const tiers: ClientPoint[][] = [[], [], [], []];
  for (const point of vertical) tiers[inView(point) ? 0 : 2]!.push(point);
  for (const point of listed) tiers[inView(point) ? 1 : 3]!.push(point);
  for (const tier of tiers) {
    const spot = tier.find(free);
    if (spot) return spot;
  }
  const fallback = clearSelectionClipboardPastePoint(pasted, page, usual, { view });
  return margins ? { ...fallback, x: clamp(fallback.x, Math.min(minX, maxX), Math.max(minX, maxX)) } : fallback;
}

/** How far two stretches of one axis lie over each other. */
function axisOverlap(startA: number, lengthA: number, startB: number, lengthB: number): number {
  return Math.min(startA + lengthA, startB + lengthB) - Math.max(startA, startB);
}

/** Two rectangles overlap when they share more than rounding on both axes; touching is not overlapping. */
function overlapsBoth(a: PasteRect, b: PasteRect): boolean {
  return axisOverlap(a.x, a.width, b.x, b.width) > 1e-6 && axisOverlap(a.y, a.height, b.y, b.height) > 1e-6;
}

/** The spots a paste may try, in order, all but `usual` kept on the page. The list never grows with the page's content. */
export function selectionClipboardPasteSpots(
  bounds: SelectionBounds, page: DocumentPage, usual: ClientPoint, offsetIndex = 0
): ClientPoint[] {
  const spots = [usual];
  for (let step = 1; step <= PASTE_EXTRA_STEPS; step += 1) {
    spots.push(selectionClipboardPastePoint(bounds, page, offsetIndex + step));
  }
  for (const distance of [1, 2]) {
    for (const [x, y] of PASTE_SIDES) {
      spots.push({
        x: usual.x + x * distance * (bounds.width + SELECTION_CLIPBOARD_PASTE_OFFSET_PX),
        y: usual.y + y * distance * (bounds.height + SELECTION_CLIPBOARD_PASTE_OFFSET_PX)
      });
    }
  }
  return spots.map((spot, index) => index === 0 ? spot : clampSelectionClipboardPastePoint(spot, bounds, page));
}

/**
 * `free`: no frame of the paste overlaps an object's frame. `clear`: some do, but both objects show well.
 * `exact`: the paste would lie right on an object, atom on atom or frame on frame, so only one of the two shows.
 */
type PasteCrowding = "free" | "clear" | "crowded" | "exact";

/** Everything a paste adds; its spot is the center of `bounds`. */
type PastedObjects = { objects: readonly DocumentObject[]; bounds: SelectionBounds };

/** A group has no drawing of its own: its members are on the page's list themselves. */
function objectFrames(objects: readonly DocumentObject[]): PasteFrame[] {
  return objects.filter(object => object.type !== "group")
    .map(object => ({ ...pasteFrame(documentObjectInteractionBounds(object, objects)), solid: object.type !== "molecule",
      kind: object.type === "text" ? "text" : object.type === "graphic" && object.graphicKind === "image" ? "picture" : undefined }));
}

/** A picture may hang over the page's edge; only its part on the page shows. */
function shownOnPage(frame: PasteFrame, page: DocumentPage): PasteFrame {
  if (frame.kind !== "picture") return frame;
  const onPage = frameOverlap(frame, pageFrame(page));
  return frameArea(onPage) > 0 ? { ...frame, ...onPage } : frame;
}

/** The frames of what is on the page. */
function existingPasteFrames(page: DocumentPage): PasteFrame[] {
  return objectFrames(page.objects).map(frame => shownOnPage(frame, page));
}

/** Reads the page once; the returned check is then cheap for each spot. */
function pasteCrowding(pasted: PastedObjects, page: DocumentPage): (point: ClientPoint) => PasteCrowding {
  const existingFrames = existingPasteFrames(page);
  const shown = (frame: PasteFrame) => shownOnPage(frame, page);
  const pastedFrames = [...(pasted.objects.length > 1 ? [pastedDrawingFrame(pasted)] : []), ...objectFrames(pasted.objects)];
  const pastedMolecules = pasted.objects.flatMap(object => object.type === "molecule" ? [object.atoms] : []);
  // Existing atoms by cell, so that a check looks at an atom's neighbors and not at the whole page.
  const cell = (value: number) => Math.floor(value / PASTE_ATOM_CLEARANCE_PX);
  const atomsByCell = new Map<string, ClientPoint[]>();
  for (const object of page.objects) {
    if (object.type !== "molecule") continue;
    for (const atom of object.atoms) {
      const key = `${cell(atom.x)},${cell(atom.y)}`;
      const atoms = atomsByCell.get(key);
      if (atoms) atoms.push(atom);
      else atomsByCell.set(key, [atom]);
    }
  }
  const onAtom = (x: number, y: number) => [-1, 0, 1].some(column => [-1, 0, 1].some(row =>
    atomsByCell.get(`${cell(x) + column},${cell(y) + row}`)
      ?.some(atom => Math.hypot(atom.x - x, atom.y - y) < PASTE_ATOM_CLEARANCE_PX)));

  return point => {
    const dx = point.x - pasted.bounds.centerX;
    const dy = point.y - pasted.bounds.centerY;
    let crowded = false;
    let free = true;
    for (const atoms of pastedMolecules) {
      const isOn = (atom: ClientPoint) => onAtom(atom.x + dx, atom.y + dy);
      if (!atoms.some(isOn)) continue;
      if (atoms.every(isOn)) return "exact";
      crowded = true;
    }
    for (const pastedFrame of pastedFrames) {
      const frame = shown(frameAt(pastedFrame, pasted, point));
      const area = frameArea(frame);
      for (const other of existingFrames) {
        const otherArea = frameArea(other);
        const overlap = frameArea(frameOverlap(frame, other));
        // Frames that only touch do not overlap; allow for rounding.
        if (overlap > 1e-6) free = false;
        // A small molecule inside a large frame or ring shows, and so does the frame; text and pictures hide anything.
        const covers = overlap > otherArea / 2 && (frame.kind !== undefined || area <= otherArea * PASTE_SIMILAR_AREA_RATIO);
        const liesInText = frame.kind === "text" && other.kind === "text" && overlap > area / 2;
        if (!covers && !liesInText) continue;
        // Near is enough for two solid frames. Molecules have the atom rule above.
        const isOn = (distance: number, size: number) => Math.abs(distance) < 1 || (frame.solid && other.solid &&
          Math.abs(distance) <= Math.min(PASTE_FRAME_CLEARANCE_PX, size * PASTE_FRAME_CLEARANCE_RATIO));
        if (Math.abs(frame.width - other.width) < 1 && Math.abs(frame.height - other.height) < 1 &&
          isOn(frame.x - other.x, frame.width) && isOn(frame.y - other.y, frame.height)) return "exact";
        crowded = true;
      }
    }
    return crowded ? "crowded" : free ? "free" : "clear";
  };
}

/** `solid`: the frame of one object that is not a molecule. */
type PasteFrame = PasteRect & { kind?: "text" | "picture"; solid?: boolean };

/** A frame with some area, so that a flat line can be covered too. */
function pasteFrame({ x, y, width, height }: PasteRect): PasteFrame {
  return { x, y, width: Math.max(width, 1), height: Math.max(height, 1) };
}

/** The frame around everything a paste adds. */
function pastedDrawingFrame({ objects, bounds }: PastedObjects): PasteFrame {
  return pasteFrame(selectionBounds(objects, objects.map(object => object.id)) ?? bounds);
}

/** A pasted frame moved to where it is with the paste at `point`. */
function frameAt(frame: PasteFrame, { bounds }: PastedObjects, point: ClientPoint): PasteFrame {
  return { ...frame, x: frame.x + point.x - bounds.centerX, y: frame.y + point.y - bounds.centerY };
}

function frameOverlap(a: PasteRect, b: PasteRect): PasteRect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

function frameArea({ width, height }: PasteRect): number {
  return width * height;
}

function pageFrame({ width, height }: DocumentPage): PasteRect {
  return { x: 0, y: 0, width, height };
}

export function selectionClipboardPastePoint(
  bounds: SelectionBounds,
  page: DocumentPage,
  offsetIndex: number
): ClientPoint {
  if (offsetIndex <= 0) {
    return { x: bounds.centerX, y: bounds.centerY };
  }

  const offset = SELECTION_CLIPBOARD_PASTE_OFFSET_PX * offsetIndex;
  const candidates: ClientPoint[] = [
    { x: bounds.centerX + offset, y: bounds.centerY + offset },
    { x: bounds.centerX - offset, y: bounds.centerY - offset },
    { x: bounds.centerX + offset, y: bounds.centerY - offset },
    { x: bounds.centerX - offset, y: bounds.centerY + offset }
  ];
  const fittingCandidate = candidates.find((point) =>
    selectionClipboardPasteBoundsFitPage(bounds, point, page)
  );
  if (fittingCandidate) {
    return fittingCandidate;
  }

  return clampSelectionClipboardPastePoint(candidates[0], bounds, page);
}

function selectionClipboardPasteBoundsFitPage(
  bounds: SelectionBounds,
  point: ClientPoint,
  page: DocumentPage
): boolean {
  const halfWidth = bounds.width / 2;
  const halfHeight = bounds.height / 2;
  return (
    point.x - halfWidth >= 0 &&
    point.y - halfHeight >= 0 &&
    point.x + halfWidth <= page.width &&
    point.y + halfHeight <= page.height
  );
}

function clampSelectionClipboardPastePoint(
  point: ClientPoint,
  bounds: SelectionBounds,
  page: DocumentPage
): ClientPoint {
  const halfWidth = bounds.width / 2;
  const halfHeight = bounds.height / 2;
  const minX = Math.min(halfWidth, page.width / 2);
  const maxX = Math.max(page.width - halfWidth, page.width / 2);
  const minY = Math.min(halfHeight, page.height / 2);
  const maxY = Math.max(page.height - halfHeight, page.height / 2);

  return {
    x: clamp(point.x, minX, maxX),
    y: clamp(point.y, minY, maxY)
  };
}
