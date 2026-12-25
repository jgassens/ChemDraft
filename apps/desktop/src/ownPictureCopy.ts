/**
 * The tab's own last copied picture. A browser writes every clipboard picture anew, which drops the density
 * stamp that gives it its size, so the page keeps what it needs to put that back when the very same picture
 * is pasted: a digest of the pixels, never the pixels themselves. The desktop app writes the bytes natively
 * and has no use for this.
 */

import { readPngInfo } from "@chemdraft/chem-core";

/** What the page needs to put a copied picture back as it was. */
export interface OwnPictureCopy {
  pixelsPerInch: number;
  /**
   * The copy as ChemDraft's own selection (its JSON text), for a copy made of objects, such as a spectrum. It is given back
   * with the picture, so the paste is those objects; the clipboard itself holds the picture alone.
   */
  selection?: string;
}

export interface DecodedPicture {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export type PictureDecoder = (png: Uint8Array) => Promise<DecodedPicture>;

let record: { copy: OwnPictureCopy; size: { width: number; height: number } | undefined; digest: Promise<string | undefined> } | undefined;
let copyCount = 0;
const listeners = new Set<() => void>();

/** Records the picture just written to the clipboard, in place of any earlier one. */
export function rememberOwnPictureCopy(png: Uint8Array, copy: OwnPictureCopy, decode: PictureDecoder = decodePngPixels): void {
  record = { copy, size: sizeOfPng(png), digest: pixelDigest(png, decode) };
  listeners.forEach(listener => listener());
}

/**
 * For everything ChemDraft writes to the clipboard, before it is written. The returned check says whether
 * nothing else has been copied since.
 */
export function forgetOwnPictureCopy(): () => boolean {
  record = undefined;
  const turn = ++copyCount;
  return () => turn === copyCount;
}

/** The recorded copy, only when `pastedPng` holds the very same pixels. */
export async function ownPictureCopyFor(
  pastedPng: Uint8Array, decode: PictureDecoder = decodePngPixels
): Promise<OwnPictureCopy | undefined> {
  const remembered = record;
  if (!remembered) return undefined;
  // A picture of another size is another picture, and is never unpacked: a foreign one may be as large as a picture can be.
  const size = sizeOfPng(pastedPng);
  if (!size || size.width !== remembered.size?.width || size.height !== remembered.size.height) return undefined;
  const [own, pasted] = await Promise.all([remembered.digest, pixelDigest(pastedPng, decode)]);
  return own !== undefined && own === pasted ? remembered.copy : undefined;
}

/** `listener` hears of every picture ChemDraft copies. Returns the way to stop listening. */
export function onOwnPictureCopy(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The pixel size a PNG says in its header, without decoding it. */
function sizeOfPng(png: Uint8Array): { width: number; height: number } | undefined {
  const info = readPngInfo(png);
  return info ? { width: info.pixelWidth, height: info.pixelHeight } : undefined;
}

/** Undefined when the picture cannot be decoded, which matches nothing. */
async function pixelDigest(png: Uint8Array, decode: PictureDecoder): Promise<string | undefined> {
  try {
    const { width, height, data } = await decode(png);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data)));
    return `${width}x${height}:${hash.join(",")}`;
  } catch {
    return undefined;
  }
}

/** The stored color values as they are: no profile conversion, no premultiplying. */
async function decodePngPixels(png: Uint8Array): Promise<DecodedPicture> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: "image/png" }),
    { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  try {
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    if (!context) throw new Error("Canvas 2D context unavailable.");
    context.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data };
  } finally {
    bitmap.close();
  }
}
