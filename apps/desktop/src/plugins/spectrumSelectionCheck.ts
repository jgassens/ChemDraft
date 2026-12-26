import { NMR_SPECTRUM_GROUP_ID } from "./nmrSpectrumSelection";

/** The most text a copied spectrum's objects may be, and the most objects. A figure of 100 signals is about 250 objects. */
export const MAX_SPECTRUM_SELECTION_CHARACTERS = 4 * 1024 * 1024;
export const MAX_SPECTRUM_SELECTION_OBJECTS = 4000;

/**
 * The text of a copied spectrum's objects as the document window may write it to the clipboard, or undefined. What a
 * detached window sends is untrusted: it must be ChemDraft's selection format, read by the same parser a paste uses,
 * within the limits above, and nothing but the one group of lines, paths and texts a spectrum copy makes, with every
 * object either that group or one of its listed parts. Anything else is refused, and the copy is the picture alone.
 * What is returned is not the text that was sent but the checked payload written again from its known fields: the
 * objects as the parser read them and the group's selection and bounds, without top-level warnings, version headers or
 * other fields a sender may have added. An object that carries unknown fields in its compatibility record is refused.
 */
export async function checkedSpectrumSelection(value: unknown): Promise<string | undefined> {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SPECTRUM_SELECTION_CHARACTERS) return undefined;
  try {
    // The document workflow is large and has no use in the window that sends the copy, so it loads here, on demand.
    const { parseSelectionClipboardPayload } = await import("../documentWorkflow");
    const payload = parseSelectionClipboardPayload(value);
    if (!payload || payload.objects.length > MAX_SPECTRUM_SELECTION_OBJECTS) return undefined;
    const groups = payload.objects.filter((object) => object.type === "group");
    const onlyDrawing = payload.objects.every((object) => object.type === "text" || object.type === "group"
      || (object.type === "graphic" && (object.graphicKind === "line" || object.graphicKind === "path")));
    const group = groups[0];
    if (!onlyDrawing || groups.length !== 1 || group?.type !== "group" || group.id !== NMR_SPECTRUM_GROUP_ID) return undefined;
    if (payload.selectionIds.length !== 1 || payload.selectionIds[0] !== group.id) return undefined;
    // Every other object is a listed part of the group, once, and every listed part is there.
    const parts = payload.objects.filter((object) => object !== group);
    const listed = new Set(group.childObjectIds);
    if (listed.size !== group.childObjectIds.length || new Set(parts.map((object) => object.id)).size !== parts.length) return undefined;
    if (parts.length !== listed.size || !parts.every((object) => listed.has(object.id))) return undefined;
    // A spectrum copy keeps nothing it does not know; whatever a sender tucked into the unknown fields is not passed on.
    if (payload.objects.some((object) => Object.keys(object.compatibility?.unknown ?? {}).length > 0)) return undefined;
    const { x, y, width, height, centerX, centerY } = payload.bounds;
    if (![x, y, width, height, centerX, centerY].every(Number.isFinite)) return undefined;
    const checked = JSON.stringify({
      kind: "chemdraft-selection", version: 1, objects: payload.objects, selectionIds: payload.selectionIds,
      bounds: { x, y, width, height, centerX, centerY }
    });
    return checked.length > MAX_SPECTRUM_SELECTION_CHARACTERS ? undefined : checked;
  } catch {
    return undefined;
  }
}
