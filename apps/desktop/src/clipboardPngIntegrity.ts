/**
 * Paste's half of the damaged-PNG check. A drop proves a PNG's image data is intact before it becomes
 * a picture (`prepareDroppedImage`); the clipboard readers gave a webview, which draws damaged data
 * as an invisible or half-black picture, the last word. `withDamagedPngsSkipped` runs the same check
 * on a payload the readers are about to return and moves a damaged PNG into `skippedImageItems` with
 * the drop's reason, so the synchronous inspector refuses it like any other skipped picture.
 *
 * `clipboard.ts` imports this module statically and calls it only for a payload that holds an
 * `image/png` item. The document workflow, needed only to parse a private selection beside a PNG, is
 * still imported lazily.
 */

import type { ClipboardReadPayload } from "@chemdraft/clipboard-adapter";
import { clipboardChemistrySizeRefusal, guardClipboardPayload } from "@chemdraft/clipboard-adapter";
import { MAX_IMAGE_OBJECT_BYTES, imagePixelLimitError, validatePngImage } from "@chemdraft/chem-core";
import { DAMAGED_PNG_IMAGE_DATA, pngImageDataError } from "./imageDrop/pngIntegrity";

/** The same words a drop gives for the same damage. */
export const DAMAGED_PNG_PASTE_REASON = `the PNG could not be decoded: ${DAMAGED_PNG_IMAGE_DATA}`;

/**
 * ChemDraft's private selection flavor (`CHEMDRAFT_SELECTION_CLIPBOARD_TYPE` in `documentWorkflow.ts`,
 * which this module cannot import without loading the whole document workflow up front; a test pins
 * the two together).
 */
export const CHEMDRAFT_PRIVATE_SELECTION_TYPE = "application/x-chemdraft-selection+json";

export type PngIntegrityCheck = (bytes: Uint8Array) => Promise<string | undefined>;

/**
 * True when the payload's private selection flavor is admitted by the size guard and parses as a
 * selection: that selection wins over any picture, so the PNG beside it is never used. A malformed,
 * skipped or absent flavor returns false, so a PNG that could still be pasted is checked.
 */
async function privateSelectionWins(payload: ClipboardReadPayload): Promise<boolean> {
  const privateItems = payload.textItems.filter(item => item.type === CHEMDRAFT_PRIVATE_SELECTION_TYPE && item.text.length > 0);
  if (privateItems.length === 0) return false;
  const guarded = guardClipboardPayload(payload);
  // A size refusal wins over everything; removing PNG bytes must not change it.
  if (clipboardChemistrySizeRefusal(guarded)) return true;
  const admitted = privateItems.filter(item => guarded.textItems.includes(item));
  if (admitted.length === 0) return false;
  const { parseSelectionClipboardPayload } = await import("./documentWorkflow");
  return admitted.some(item => parseSelectionClipboardPayload(item.text) !== undefined);
}

/**
 * Returns `payload` itself unless one of its PNGs has damaged image data; then a copy without those
 * PNGs in `imageItems` and with each appended to `skippedImageItems`. A PNG the inspector refuses on
 * its own (undecodable base64, over 25 MB, bad framing, over the pixel limit) is left alone, so the
 * inspector keeps its more specific message and a huge picture is never inflated first.
 */
export async function withDamagedPngsSkipped(
  payload: ClipboardReadPayload,
  check: PngIntegrityCheck = bytes => pngImageDataError(bytes)
): Promise<ClipboardReadPayload> {
  const images = payload.imageItems;
  if (!images?.some(item => item.type === "image/png")) return payload;
  if (await privateSelectionWins(payload)) return payload;

  const kept: NonNullable<ClipboardReadPayload["imageItems"]> = [];
  const skipped: NonNullable<ClipboardReadPayload["skippedImageItems"]> = [];
  for (const item of images) {
    const damagedLength = item.type === "image/png" ? await damagedPngLength(item, check) : undefined;
    if (damagedLength === undefined) {
      kept.push(item);
      continue;
    }
    skipped.push({ type: item.type, byteLength: damagedLength, reason: DAMAGED_PNG_PASTE_REASON });
  }
  if (skipped.length === 0) return payload;

  const result: ClipboardReadPayload = { ...payload, skippedImageItems: [...payload.skippedImageItems ?? [], ...skipped] };
  if (kept.length > 0) result.imageItems = kept; else delete result.imageItems;
  return result;
}

/** The PNG's decoded length when its image data is damaged; undefined when it is intact or not ours to check. */
async function damagedPngLength(
  item: { bytesBase64: string; pixelWidth?: number; pixelHeight?: number },
  check: PngIntegrityCheck
): Promise<number | undefined> {
  const encoded = item.bytesBase64;
  // The encoded length bounds the decoded one: refuse to allocate a string the inspector will refuse.
  if (Math.floor(encoded.length * 3 / 4) > MAX_IMAGE_OBJECT_BYTES + 2) return undefined;
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return undefined;
  }
  if (binary.length > MAX_IMAGE_OBJECT_BYTES) return undefined;
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  // The inspector's own order. `validatePngImage` also applies the pixel limit to the real IHDR, so
  // forged item metadata cannot send an oversized PNG to the inflater.
  const result = validatePngImage(bytes);
  if (result.error) return undefined;
  const info = result.info!;
  if (imagePixelLimitError(item.pixelWidth ?? info.pixelWidth, item.pixelHeight ?? info.pixelHeight)) return undefined;
  return (await check(bytes)) !== undefined ? bytes.length : undefined;
}
