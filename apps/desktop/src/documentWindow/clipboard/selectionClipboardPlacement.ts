import type { ChemDraftDocument, DocumentPage } from "@chemdraft/chem-core";
import type { ClipboardWriteTextItem } from "../../clipboard";
import {
  CHEMDRAFT_SELECTION_CLIPBOARD_TYPE, type ChemDraftSelectionClipboardPayload, type SelectionBounds, selectionClipboardPlainText,
  serializeSelectionClipboardPayload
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
  const point = clampSelectionClipboardPastePoint(selectionClipboardPastePoint(bounds, page, offsetIndex), bounds, page);
  return {
    point,
    state: { key, sourceAction, pasteCount: continues ? previousState.pasteCount + 1 : 1, anchor,
      origin: continues ? previousState.origin : point }
  };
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
