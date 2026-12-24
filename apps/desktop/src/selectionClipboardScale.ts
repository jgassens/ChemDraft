import type { DocumentObject } from "@chemdraft/chem-core";
import { orientedJpegSize, readJpegPicture } from "@chemdraft/export-engine";

/** Raster scale for anything with lines or letters in it: the copy's scale before pictures were treated apart. */
export const SELECTION_CLIPBOARD_MAX_SCALE = 4;
/** The least a copied picture gets: one output pixel per page unit, on every computer (never the screen's density). */
export const SELECTION_CLIPBOARD_MIN_SCALE = 1;

/** The longest side the native rasterizer returns; past it the output is shrunk, so the scale is not trusted. */
const MAX_OUTPUT_SIDE_PX = 8192;
/** How far (output pixels) a picture edge may sit from a pixel boundary and still count as on it. */
const WHOLE_PIXEL_TOLERANCE = 0.01;
/** Two pixel densities (pixels per page unit) within this relative difference are the same. */
const SAME_RATIO_TOLERANCE = 1e-6;
const ANGLE_TOLERANCE_DEGREES = 1e-6;

interface CopiedPage {
  width: number;
  height: number;
  objects: readonly DocumentObject[];
}

interface BitmapPicture {
  /** Output pixels needed per page unit along each side so no bitmap pixel is lost. */
  ratioX: number;
  ratioY: number;
  /** The picture's drawn footprint on the page: its frame, or the frame turned a quarter. */
  footprint: { x: number; y: number; width: number; height: number };
  turnedByQuarters: boolean;
}

/** The bitmap behind a picture object, or undefined for anything else (an SVG picture included). */
function bitmapPicture(object: DocumentObject): BitmapPicture | undefined {
  if (object.type !== "graphic" || object.graphicKind !== "image") return undefined;
  const image = object.data.image;
  if (!image) return undefined;
  let pixels: { width: number; height: number };
  if (image.mimeType === "image/png") {
    pixels = { width: image.pixelWidth, height: image.pixelHeight };
  } else {
    const jpeg = readJpegPicture(image);
    if (!jpeg) return undefined;
    pixels = orientedJpegSize(jpeg.width, jpeg.height, jpeg.orientation);
  }
  const { x, y, width, height, rotation } = object;
  if (![pixels.width, pixels.height, x, y, width, height, rotation].every(Number.isFinite)) return undefined;
  if (!(pixels.width > 0 && pixels.height > 0 && width > 0 && height > 0)) return undefined;
  const turns = ((rotation % 360) + 360) % 360 / 90;
  const quarter = Math.round(turns);
  if (Math.abs(turns - quarter) * 90 > ANGLE_TOLERANCE_DEGREES) {
    // Turned by some other angle: the footprint is not a pixel rectangle. The caller doubles the scale.
    return { ratioX: pixels.width / width, ratioY: pixels.height / height, footprint: { x, y, width, height }, turnedByQuarters: false };
  }
  const sideways = quarter % 2 === 1;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const footprint = sideways
    ? { x: cx - height / 2, y: cy - width / 2, width: height, height: width }
    : { x, y, width, height };
  return { ratioX: pixels.width / width, ratioY: pixels.height / height, footprint, turnedByQuarters: true };
}

const sameRatio = (a: number, b: number) => Math.abs(a - b) <= Math.max(a, b) * SAME_RATIO_TOLERANCE;
const isWhole = (value: number) => Math.abs(value - Math.round(value)) <= WHOLE_PIXEL_TOLERANCE;

/**
 * Whether every picture edge falls on an output pixel boundary at `scale`. The native rasterizer
 * rounds the page up to whole page units, then to whole pixels, and draws with the ratio between the
 * two (`target_size` in `export.rs`), so that ratio, not `scale`, positions the frames. `page` is the
 * page `copyAsScopedDocument` made (the 16 unit margin is already in the positions).
 */
function landsOnWholePixels(page: CopiedPage, pictures: readonly BitmapPicture[], scale: number): boolean {
  // The SVG root writes the page size to 6 decimals; the rasterizer reads it as f32 and rounds it up.
  const baseWidth = Math.ceil(Math.fround(Number(page.width.toFixed(6))));
  const baseHeight = Math.ceil(Math.fround(Number(page.height.toFixed(6))));
  const outputWidth = Math.max(1, Math.round(baseWidth * scale));
  const outputHeight = Math.max(1, Math.round(baseHeight * scale));
  if (Math.max(outputWidth, outputHeight) > MAX_OUTPUT_SIDE_PX) return false;
  const scaleX = outputWidth / baseWidth;
  const scaleY = outputHeight / baseHeight;
  return pictures.every(({ footprint: { x, y, width, height } }) =>
    [x * scaleX, width * scaleX, y * scaleY, height * scaleY].every(isWhole));
}

/**
 * The raster scale (output pixels per page unit) for the objects a copy puts on the clipboard.
 *
 * Lines and letters need 4 (`SELECTION_CLIPBOARD_MAX_SCALE`). A bitmap gains nothing from it: 16 times
 * the pixels and no new detail. When every drawn object is a PNG or a kept JPEG, the scale is the most
 * pixels per page unit any picture has, held between `SELECTION_CLIPBOARD_MIN_SCALE` and 4, so an
 * ordinary picture comes out pixel for pixel. Twice that (at most 4) when the picture could not come out
 * pixel for pixel: turned by an angle that is not a quarter turn, stretched, pictures of different
 * ratios, or an edge that would fall inside an output pixel. Everything else, and anything not read
 * with certainty, is 4.
 *
 * `page` is the scoped page of `copyAsScopedDocument`, so positions are the ones the SVG is drawn at.
 */
export function selectionClipboardRasterScale(page: CopiedPage): number {
  const pictures: BitmapPicture[] = [];
  for (const object of page.objects) {
    const picture = bitmapPicture(object);
    if (!picture) return SELECTION_CLIPBOARD_MAX_SCALE;
    pictures.push(picture);
  }
  if (pictures.length === 0 || !Number.isFinite(page.width) || !Number.isFinite(page.height)) return SELECTION_CLIPBOARD_MAX_SCALE;

  const needed = Math.max(...pictures.flatMap(picture => [picture.ratioX, picture.ratioY]));
  const base = Math.min(SELECTION_CLIPBOARD_MAX_SCALE, Math.max(SELECTION_CLIPBOARD_MIN_SCALE, needed));
  if (!Number.isFinite(base)) return SELECTION_CLIPBOARD_MAX_SCALE;
  const doubled = Math.min(SELECTION_CLIPBOARD_MAX_SCALE, base * 2);

  const first = pictures[0]!;
  const plain = pictures.every(picture => picture.turnedByQuarters
    && sameRatio(picture.ratioX, picture.ratioY) && sameRatio(picture.ratioX, first.ratioX));
  return plain && landsOnWholePixels(page, pictures, base) ? base : doubled;
}
