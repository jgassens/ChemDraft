import type { DocumentObject } from "@chemdraft/chem-core";

export const PICTURE_OUT_OF_PAGE_TURN_STATUS = "Pictures can only be turned in the page.";

/** A picture: a PNG, JPEG or SVG placed on the page (chem-core `image.ts`). */
export function isPictureObject(object: DocumentObject | undefined): boolean {
  return object?.type === "graphic" && object.graphicKind === "image";
}

/** The stored X and Y (out-of-page) tilt, in degrees; 0 for none. */
function storedTilt(object: DocumentObject): [number, number] {
  const degrees = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
  return [degrees(object.style.tiltXDegrees), degrees(object.style.tiltYDegrees)];
}

/** The document keeps a tilt to 0.001°; anything closer than that is the same angle. */
const SAME_DEGREES = 0.0005;

/** `next` lies between 0 and `current`: the same tilt, a smaller one on the same side, or none. */
function towardFlat(current: number, next: number): boolean {
  if (Math.abs(next) < SAME_DEGREES) return true;
  return Math.sign(next) === Math.sign(current) && Math.abs(next) <= Math.abs(current) + SAME_DEGREES;
}

/**
 * Why the out-of-page (X/Y, 3D) drag refuses this object, if it does. A picture is flat: turning it
 * out of the page would only squash its box, so the drag leaves it unchanged and says so. The
 * in-page (Z) turn still turns it.
 */
export function outOfPageTurnRefusal(object: DocumentObject | undefined): string | undefined {
  return isPictureObject(object) ? PICTURE_OUT_OF_PAGE_TURN_STATUS : undefined;
}

/**
 * Why the X/Y entry does not open for this object, if it does not: a flat picture. A picture that
 * an earlier build saved with an X/Y tilt still opens it, so that tilt can be set back to 0.
 */
export function outOfPageEntryRefusal(object: DocumentObject | undefined): string | undefined {
  return isPictureObject(object) && storedTilt(object!).some(degrees => Math.abs(degrees) >= SAME_DEGREES)
    ? undefined
    : outOfPageTurnRefusal(object);
}

/**
 * Why a picture refuses this X/Y tilt, if it does. Each axis may only stay or move toward 0, so a
 * tilt saved by an earlier build can be taken back to flat; any change that adds or increases an
 * out-of-page tilt is refused. Every other object takes any tilt.
 */
export function pictureTiltChangeRefusal(object: DocumentObject | undefined, tiltXDegrees: number, tiltYDegrees: number): string | undefined {
  if (!isPictureObject(object)) return undefined;
  const [currentX, currentY] = storedTilt(object!);
  return towardFlat(currentX, tiltXDegrees) && towardFlat(currentY, tiltYDegrees) ? undefined : PICTURE_OUT_OF_PAGE_TURN_STATUS;
}
