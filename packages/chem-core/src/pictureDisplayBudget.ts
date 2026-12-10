/**
 * The display memory limit: how many of a document's pictures the canvas shows.
 *
 * Every picture the canvas shows costs the window a decoded surface of about width × height × 4 bytes
 * (RGBA), whatever the size of its file: a 1-bit or palette PNG of 8192 × 8192 pixels is a few
 * kilobytes on disk and 256 MiB on screen. The per-picture limits (`MAX_IMAGE_SIDE`,
 * `MAX_IMAGE_DECODED_BYTES`) bound each picture; this limit bounds their total in one document.
 *
 * Pictures are admitted in document order (page order, then drawing order on the page), each one if
 * its cost fits in what is left of `PICTURE_DISPLAY_MEMORY_LIMIT_BYTES`, so the same document always
 * shows the same pictures. A picture that does not fit is drawn as a placeholder box at its own frame,
 * and the canvas says how many pictures are not shown because of the limit.
 *
 * Display only. The document is not changed: the pictures, their data, selection, hit testing,
 * undo, saving and every export (which writes every picture, as before) never consult this.
 *
 * The cost is the picture's stored pixel size (`pixelWidth` × `pixelHeight`, the size the per-picture
 * limit checks) × 4. SVG pictures are charged the same way: the canvas draws every picture through an
 * SVG `<image>`, and the webview rasterises an SVG picture for display, at about its stored size at
 * 100% zoom; a JPEG, which ChemDraft keeps as an SVG holding the JPEG at its own pixel size, decodes
 * the JPEG at exactly that size. So no picture is left out of the total.
 */
import type { DocumentObject, ImageObjectData } from "./schemas";
import { MAX_IMAGE_DECODED_BYTES } from "./imageInfo";

/** The most decoded picture surface one document shows on the canvas: 1.5 GiB. Ordinary figures stay far below it. */
export const PICTURE_DISPLAY_MEMORY_LIMIT_BYTES = 1.5 * 1024 * 1024 * 1024;

/** Bytes per displayed pixel: one decoded RGBA surface. */
const DISPLAY_BYTES_PER_PIXEL = 4;

export interface PictureDisplayCandidate {
  id: string;
  mimeType: ImageObjectData["mimeType"];
  pixelWidth: number;
  pixelHeight: number;
}

export interface PictureDisplayPlan {
  /** Ids of the pictures the canvas shows. */
  shownIds: ReadonlySet<string>;
  /** Ids of the pictures drawn as placeholder boxes because of the limit, in document order. */
  skippedIds: readonly string[];
  /** How many pictures are not shown because of the limit (`skippedIds.length`). */
  skippedCount: number;
  /** Decoded bytes the shown pictures take together. */
  shownBytes: number;
}

/**
 * The decoded surface one picture takes on the canvas: stored pixel width × height × 4 bytes. A size
 * that is not a positive finite number (a document the schema did not check) is charged the most one
 * picture may take, so it can never slip through uncounted.
 */
export function pictureDisplayCostBytes(picture: Pick<PictureDisplayCandidate, "pixelWidth" | "pixelHeight">): number {
  const { pixelWidth, pixelHeight } = picture;
  if (!Number.isFinite(pixelWidth) || !Number.isFinite(pixelHeight) || pixelWidth <= 0 || pixelHeight <= 0) {
    return MAX_IMAGE_DECODED_BYTES;
  }
  return pixelWidth * pixelHeight * DISPLAY_BYTES_PER_PIXEL;
}

/** The pictures on `pages`, in page order and then drawing order (each page's object order). */
export function pictureDisplayCandidates(pages: ReadonlyArray<{ objects: readonly DocumentObject[] }>): PictureDisplayCandidate[] {
  const candidates: PictureDisplayCandidate[] = [];
  for (const page of pages) {
    for (const object of page.objects) {
      if (object.type !== "graphic" || object.graphicKind !== "image" || !object.data.image) continue;
      const { mimeType, pixelWidth, pixelHeight } = object.data.image;
      candidates.push({ id: object.id, mimeType, pixelWidth, pixelHeight });
    }
  }
  return candidates;
}

/**
 * Which pictures to show: each picture in the order given is shown when its cost fits in what is left
 * of `limitBytes`, and drawn as a placeholder box otherwise (a later, smaller picture may still fit).
 * A total exactly at the limit fits. Pure: the same list always gives the same answer.
 */
export function planPictureDisplay(
  pictures: readonly PictureDisplayCandidate[],
  limitBytes: number = PICTURE_DISPLAY_MEMORY_LIMIT_BYTES
): PictureDisplayPlan {
  const shownIds = new Set<string>();
  const skippedIds: string[] = [];
  let shownBytes = 0;
  for (const picture of pictures) {
    const cost = pictureDisplayCostBytes(picture);
    if (shownBytes + cost <= limitBytes) {
      shownIds.add(picture.id);
      shownBytes += cost;
    } else {
      skippedIds.push(picture.id);
    }
  }
  return { shownIds, skippedIds, skippedCount: skippedIds.length, shownBytes };
}

/** `planPictureDisplay` for the pictures on `pages`, in document order. */
export function planDocumentPictureDisplay(
  pages: ReadonlyArray<{ objects: readonly DocumentObject[] }>,
  limitBytes: number = PICTURE_DISPLAY_MEMORY_LIMIT_BYTES
): PictureDisplayPlan {
  return planPictureDisplay(pictureDisplayCandidates(pages), limitBytes);
}

/** The canvas notice: how many pictures are not shown because of the display memory limit. */
export function pictureDisplayLimitNotice(skippedCount: number): string | undefined {
  if (skippedCount <= 0) return undefined;
  const pictures = skippedCount === 1 ? "1 picture is" : `${skippedCount} pictures are`;
  return `${pictures} not shown because of the display memory limit (1.5 GiB of pictures per document). `
    + "They stay in the document and are saved and exported as usual.";
}
