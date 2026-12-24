import type { DocumentObject } from "@chemdraft/chem-core";
import { orientedJpegSize, readJpegPicture, readRasterHeaderSize } from "@chemdraft/export-engine";
import { readPngSize } from "./rasterPictureDecode";

/** Raster scale for anything with lines or letters in it: the copy's scale before pictures were treated apart. */
export const SELECTION_CLIPBOARD_MAX_SCALE = 4;
/** The least a copied picture gets: one output pixel per page unit, on every computer (never the screen's density). */
export const SELECTION_CLIPBOARD_MIN_SCALE = 1;

/** The longest side the native rasterizer returns (`maxDimensionPx`); it shrinks an output past it. */
const MAX_OUTPUT_SIDE_PX = 8192;
/** The base64 characters of a PNG's signature and IHDR size: 24 bytes. */
const PNG_SIZE_BASE64_LENGTH = 32;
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

const base64Bytes = (base64: string) => Uint8Array.from(atob(base64), character => character.charCodeAt(0));

/**
 * The upright pixel size of a PNG or a kept JPEG, read from the picture's own header; undefined for any
 * other picture, and when the header cannot be read or says something else than the size stored beside it.
 */
function bitmapPixelSize(image: { mimeType: string; dataBase64: string; pixelWidth: number; pixelHeight: number }) {
  const jpeg = readJpegPicture(image);
  if (!jpeg && image.mimeType !== "image/png") return undefined;
  const stored = jpeg ?? { width: image.pixelWidth, height: image.pixelHeight };
  try {
    // A JPEG's frame header can follow tables and a color profile, so the whole of it is read.
    const real = jpeg ? readRasterHeaderSize("jpeg", base64Bytes(jpeg.jpegBase64))
      : readPngSize(base64Bytes(image.dataBase64.slice(0, PNG_SIZE_BASE64_LENGTH)));
    if (real?.width !== stored.width || real.height !== stored.height) return undefined;
  } catch {
    return undefined;
  }
  return jpeg ? orientedJpegSize(jpeg.width, jpeg.height, jpeg.orientation) : stored;
}

/** The bitmap behind a picture object, or undefined for anything else (an SVG picture included). */
function bitmapPicture(object: DocumentObject): BitmapPicture | undefined {
  if (object.type !== "graphic" || object.graphicKind !== "image") return undefined;
  const pixels = object.data.image && bitmapPixelSize(object.data.image);
  if (!pixels) return undefined;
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
 * The output the native rasterizer makes of a page side at `scale` (`target_size` in `export.rs`), before
 * it shrinks one that is too long. It reads the side as the SVG root writes it (6 decimals, as f32), rounds
 * it to whole page units (`Size::to_int_size`), then to whole pixels, and draws with the ratio of the two:
 * that ratio, not `scale`, places the pictures.
 */
function outputSide(pageSide: number, scale: number): { pixels: number; ratio: number } {
  const base = Math.max(1, Math.round(Math.fround(Number(pageSide.toFixed(6)))));
  const pixels = Math.max(1, Math.round(base * scale));
  return { pixels, ratio: pixels / base };
}

/** Whether every picture edge falls on an output pixel boundary at `scale`. */
function landsOnWholePixels(page: CopiedPage, pictures: readonly BitmapPicture[], scale: number): boolean {
  const { ratio: scaleX } = outputSide(page.width, scale);
  const { ratio: scaleY } = outputSide(page.height, scale);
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
 * ratios, or an edge that would fall inside an output pixel. Everything else, anything not read with
 * certainty, and an output that would be too long for the rasterizer, is 4.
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
  const scale = plain && landsOnWholePixels(page, pictures, base) ? base : doubled;
  const longestSide = Math.max(outputSide(page.width, scale).pixels, outputSide(page.height, scale).pixels);
  return longestSide > MAX_OUTPUT_SIDE_PX ? SELECTION_CLIPBOARD_MAX_SCALE : scale;
}
