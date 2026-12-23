import type { ChemDraftDocument, DocumentObject, DocumentPage } from "@chemdraft/chem-core";
import type { ClipboardWriteTextItem } from "../../clipboard";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, type ChemDraftSelectionClipboardPayload, documentObjectInteractionBounds, type SelectionBounds,
  selectionClipboardPlainText, serializeSelectionClipboardPayload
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

const SELECTION_CLIPBOARD_PASTE_OFFSET_PX = 24;
/** The usual steps tried after the usual spot, before the spots beside it. */
const PASTE_EXTRA_STEPS = 12;
/** The spots beside the usual one: right, down, left, up, then the corners. */
const PASTE_SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const;
/** A pasted atom this close to an atom already there lies on it. */
const PASTE_ATOM_CLEARANCE_PX = 6;
/** Two objects are about the same size up to this ratio of their areas (twice as wide and twice as high). */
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
 * A spot the user did not aim at gives way to what is already there (`clearSelectionClipboardPastePoint`).
 */
export function nextSelectionClipboardPastePlacement(
  payload: ChemDraftSelectionClipboardPayload,
  previousState: SelectionClipboardPasteState | undefined,
  page: DocumentPage,
  anchor?: ClientPoint,
  initialOffset = 1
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
  // The pointer's own spot and the place something was cut from are the user's choice; every other spot is ours.
  const aimed = offsetIndex === 0 && (anchor !== undefined || sourceAction === "cut");
  const point = aimed ? usual : clearSelectionClipboardPastePoint(payload, page, usual, bounds, offsetIndex);
  return {
    point,
    state: { key, sourceAction, pasteCount: continues ? previousState.pasteCount + 1 : 1, anchor,
      origin: continues ? previousState.origin : point }
  };
}

/**
 * Where a paste goes whose spot ChemDraft chose itself: `usual` when nothing there would hide or be hidden, else
 * the first clear spot of the fixed list. With every spot taken it is the last one that is not exactly on another
 * object, so a paste always lands. `runBounds` is the pasted frame at the start of the run and `offsetIndex` its step.
 */
export function clearSelectionClipboardPastePoint(
  pasted: Pick<ChemDraftSelectionClipboardPayload, "objects" | "bounds">,
  page: DocumentPage,
  usual: ClientPoint,
  runBounds: SelectionBounds = { ...pasted.bounds, centerX: usual.x, centerY: usual.y },
  offsetIndex = 0
): ClientPoint {
  if (page.objects.length === 0) return usual;
  const crowdingAt = pasteCrowding(pasted, page);
  let fallback = usual;
  for (const point of selectionClipboardPasteSpots(runBounds, page, usual, offsetIndex)) {
    const crowding = crowdingAt(point);
    if (crowding === "clear") return point;
    if (crowding === "crowded") fallback = point;
  }
  return fallback;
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

/** `exact`: the paste would lie right on an object, atom on atom or frame on frame, so only one of the two shows. */
type PasteCrowding = "clear" | "crowded" | "exact";

/** Reads the page once; the returned check is then cheap for each spot. */
function pasteCrowding(
  pasted: Pick<ChemDraftSelectionClipboardPayload, "objects" | "bounds">, page: DocumentPage
): (point: ClientPoint) => PasteCrowding {
  // A group has no drawing of its own: its members are on the page's list themselves.
  const frames = (objects: readonly DocumentObject[]) => objects.filter(object => object.type !== "group")
    .map(object => pasteFrame(documentObjectInteractionBounds(object, objects)));
  const existingFrames = frames(page.objects);
  const pastedFrames = [...(pasted.objects.length > 1 ? [pasteFrame(pasted.bounds)] : []), ...frames(pasted.objects)];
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
    for (const atoms of pastedMolecules) {
      const isOn = (atom: ClientPoint) => onAtom(atom.x + dx, atom.y + dy);
      if (!atoms.some(isOn)) continue;
      if (atoms.every(isOn)) return "exact";
      crowded = true;
    }
    for (const frame of pastedFrames) {
      const x = frame.x + dx;
      const y = frame.y + dy;
      const area = frame.width * frame.height;
      for (const other of existingFrames) {
        const otherArea = other.width * other.height;
        if (area > otherArea * PASTE_SIMILAR_AREA_RATIO) continue;
        const overlapX = Math.min(x + frame.width, other.x + other.width) - Math.max(x, other.x);
        const overlapY = Math.min(y + frame.height, other.y + other.height) - Math.max(y, other.y);
        if (overlapX <= 0 || overlapY <= 0 || overlapX * overlapY <= otherArea / 2) continue;
        if ([x - other.x, y - other.y, frame.width - other.width, frame.height - other.height]
          .every(difference => Math.abs(difference) < 1)) return "exact";
        crowded = true;
      }
    }
    return crowded ? "crowded" : "clear";
  };
}

/** A frame with some area, so that a flat line can be covered too. */
function pasteFrame({ x, y, width, height }: Pick<SelectionBounds, "x" | "y" | "width" | "height">) {
  return { x, y, width: Math.max(width, 1), height: Math.max(height, 1) };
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
