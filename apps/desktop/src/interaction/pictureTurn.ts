import type { DocumentObject } from "@chemdraft/chem-core";

export const PICTURE_OUT_OF_PAGE_TURN_STATUS = "Pictures can only be turned in the page.";

/** A picture: a PNG, JPEG or SVG placed on the page (chem-core `image.ts`). */
export function isPictureObject(object: DocumentObject | undefined): boolean {
  return object?.type === "graphic" && object.graphicKind === "image";
}

/**
 * Why the out-of-page (X/Y, 3D) turn refuses this object, if it does. A picture is flat: turning it
 * out of the page would only squash its box, so the turn leaves it unchanged and says so. The
 * in-page (Z) turn still turns it.
 */
export function outOfPageTurnRefusal(object: DocumentObject | undefined): string | undefined {
  return isPictureObject(object) ? PICTURE_OUT_OF_PAGE_TURN_STATUS : undefined;
}
